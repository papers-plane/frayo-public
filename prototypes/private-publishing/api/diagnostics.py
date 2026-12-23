"""Hosted symptom summaries. Never extract client archives or store their raw bytes."""
import base64
import io
import json
import re
from datetime import date, datetime, timezone
from uuid import UUID
from zipfile import BadZipFile, ZIP_STORED, ZipFile

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from psycopg.types.json import Jsonb
from starlette.concurrency import run_in_threadpool

from api.admin_auth import check_browser
from api.db import connect
from api.deployment import require_hosted
from api.devices import identity
from api.platform_admin import PREFIX, operator, record

router = APIRouter(dependencies=[Depends(require_hosted)])
TERMS = set("无法登录 无法连接 上传失败 上传中断 无法续传 一直等待 反复重试 限流 超时 无法发布 未显示 页面空白 启动失败 闪退 卡顿 重启后 偶尔 每次 其他问题".split())


def validate(body):
    raw = base64.b64decode(json.loads(body)["archive"], validate=True)
    if len(raw) > 65536:
        raise ValueError
    with ZipFile(io.BytesIO(raw)) as archive:
        entry, = archive.infolist()
        if (entry.filename != "report.json" or entry.compress_type != ZIP_STORED
                or entry.file_size != entry.compress_size or entry.file_size > 60000):
            raise ValueError
        report = json.loads(archive.read(entry))
    if not isinstance(report, dict):
        raise ValueError
    v2 = report.get("schema") == 2
    extra = {"schema", "system", "serverVersion", "partial"} if v2 else set()
    today = datetime.now(timezone.utc).date()
    if (set(report) != {"id", "kind", "description", "version", "events"} | extra
            or str(UUID(report["id"])) != report["id"]
            or report["kind"] not in {"connection", "upload", "gallery", "other"}
            or not re.fullmatch(r"[0-9]{1,3}(\.[0-9]{1,3}){2}", report["version"])
            or len(report["description"]) > 128
            or not set(report["description"].split("，")) <= TERMS
            or not isinstance(report["events"], list) or len(report["events"]) > (120 if v2 else 40)):
        raise ValueError
    if v2:
        validate_timeline(report)
        return report
    for event in report["events"]:
        if (set(event) != {"day", "kind", "count"}
                or event["kind"] not in {"start", "upload", "failed", "paused", "submitted"}
                or type(event["count"]) is not int or not 1 <= event["count"] <= 100000
                or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", event["day"])
                or not 0 <= (today - date.fromisoformat(event["day"])).days <= 7):
            raise ValueError
    return report


def validate_timeline(report):
    system = report["system"]
    version = report["serverVersion"]
    if (type(report["schema"]) is not int or type(report["partial"]) is not bool
            or set(system) != {"os", "arch"} or system["os"] not in {"windows", "linux", "macos"}
            or system["arch"] not in {"x86_64", "x86", "aarch64"}
            or version is not None and not re.fullmatch(r"[0-9]{1,3}(\.[0-9]{1,3}){2}", version)):
        raise ValueError
    actions = {
        "Application": {"session"}, "Workflow": {"scan", "save"}, "AI Worker": {"start"},
        "Upload": {"start", "submit", "retry"}, "Gallery": {"view"},
        "Server Interaction": {"capabilities", "part", "complete", "create", "object", "release", "binding", "request"},
    }
    now = int(datetime.now(timezone.utc).timestamp() * 1000)
    seen = set()
    for row in report["events"]:
        if (set(row) != {"timestamp", "eventId", "traceId", "module", "action", "status",
                         "errorCode", "httpStatus", "retryCount", "uploadTaskId", "relatedResourceId", "durationMs"}
                or row["action"] not in actions[row["module"]]
                or row["status"] not in {"ok", "error", "paused", "waiting"}
                or row["errorCode"] not in {None, "TIMEOUT", "NETWORK", "UNAVAILABLE", "RATE_LIMIT", "HTTP", "UPLOAD"}
                or row["eventId"] in seen):
            raise ValueError
        seen.add(row["eventId"])
        for key in ("eventId", "traceId", "uploadTaskId", "relatedResourceId"):
            if row[key] is None and key in ("uploadTaskId", "relatedResourceId"):
                continue
            if str(UUID(row[key], version=4)) != row[key]:
                raise ValueError
        for key, low, high in (("timestamp", now-8*86400000, now+300000),
                               ("retryCount", 0, 100000), ("durationMs", 0, 604800000),
                               ("httpStatus", 100, 599)):
            if key == "httpStatus" and row[key] is None:
                continue
            if type(row[key]) is not int or not low <= row[key] <= high:
                raise ValueError


def submit(auth, body):
    with connect() as db:
        owner = identity(db, auth)["account_id"]
        try:
            report = validate(body)
        except (BadZipFile, ValueError, TypeError, KeyError, RuntimeError, AttributeError, EOFError, IndexError):
            raise HTTPException(422, "Invalid diagnostic archive") from None
        key = UUID(report["id"])
        db.execute("SELECT 1 FROM hosted_user WHERE account_id=%s FOR UPDATE", (owner,))
        existing = db.execute("SELECT report FROM diagnostic_ticket WHERE account_id=%s AND id=%s",
                              (owner, key)).fetchone()
        if existing and existing["report"] == report:
            return {"id": key}
        if db.execute("""SELECT count(*) AS n FROM diagnostic_ticket WHERE account_id=%s
                      AND created_at>now()-interval '1 day'""", (owner,)).fetchone()["n"] >= 10:
            raise HTTPException(429, "Daily ticket limit")
        if not db.execute("""INSERT INTO diagnostic_ticket(id,account_id,report)
                          VALUES (%s,%s,%s) ON CONFLICT DO NOTHING""", (key, owner, Jsonb(report))).rowcount:
            raise HTTPException(409, "Ticket conflict")
        return {"id": key}


@router.post("/api/v1/desktop/diagnostics")
async def receive(request: Request):
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 96 * 1024:
            raise HTTPException(413, "Diagnostic too large")
        body.extend(chunk)
    return await run_in_threadpool(submit, request.headers.get("authorization", ""), body)


@router.get(PREFIX + "/diagnostics", dependencies=[Depends(check_browser)])
def tickets(actor=Depends(operator)):
    with connect() as db:
        return db.execute("""SELECT t.id,t.created_at,w.login,t.report->>'kind' AS kind,
                          t.report->>'description' AS description,t.report->>'version' AS version
                          FROM diagnostic_ticket t JOIN web_account w USING(account_id)
                          ORDER BY t.created_at DESC LIMIT 200""").fetchall()


@router.get(PREFIX + "/diagnostics/{key}/download", dependencies=[Depends(check_browser)])
def download(key: UUID, actor=Depends(operator)):
    with connect() as db:
        row = db.execute("SELECT report FROM diagnostic_ticket WHERE id=%s", (key,)).fetchone()
        if not row:
            raise HTTPException(404)
        record(db, actor, "diagnostic_download", key)
        buf = io.BytesIO()
        with ZipFile(buf, "w") as archive:
            archive.writestr("report.json", json.dumps(row["report"], ensure_ascii=False).encode())
        return Response(buf.getvalue(), media_type="application/zip", headers={
            "Content-Disposition": f'attachment; filename="{key}.zip"', "Cache-Control": "no-store"})
