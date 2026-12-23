"""Serialize reservations per account across galleries, sites and web drafts."""
from fastapi import HTTPException
from api.deployment import mode


def enforce(db, account, manifest=None):
    if mode() != "hosted":
        return
    user = db.execute("""SELECT limits,paused,enabled,
          registered_at + (limits->>'days')::int * interval '1 day' <= now() AS expired
          FROM hosted_user h JOIN web_account w USING(account_id)
          WHERE h.account_id=%s FOR UPDATE OF h""", (account,)).fetchone()
    if not user or not user["enabled"] or user["paused"] or user["expired"]:
        raise HTTPException(403, "上传未授权、已暂停或已到期")
    if manifest is None:
        return
    cap = user["limits"]
    parts = {p.sha256:p.bytes for p in manifest.parts}
    for item in manifest.items:
        if max(parts[d] for d in item.renditions.digests()) > cap["fileMiB"]*1048576:
            raise HTTPException(413, "单个展示副本超限")
    totals = db.execute("""WITH existing AS (
        SELECT site_id,gallery_id,id AS release_id,reserved_bytes,created_at FROM release
        WHERE author_id=%s AND state IN ('uploading','pending_review','approved','rejected')
    ) SELECT (SELECT coalesce(sum(reserved_bytes),0) FROM existing) AS used,
        count(*) FILTER (WHERE (created_at AT TIME ZONE 'UTC')::date =
                               (now() AT TIME ZONE 'UTC')::date) AS today,
        count(DISTINCT display_sha256) FILTER (WHERE NOT display_sha256=ANY(%s)) AS others
        FROM existing JOIN release_item USING(site_id,gallery_id,release_id)""",
        (account,list({i.renditions.display for i in manifest.items}))).fetchone()
    if totals["used"]+sum(parts.values()) > cap["storageMiB"]*1048576:
        raise HTTPException(409, "用户存储额度不足")
    if totals["others"]+len({i.renditions.display for i in manifest.items}) > cap["photos"]:
        raise HTTPException(409, "照片额度不足")
    if totals["today"]+len(manifest.items) > cap["daily"]:
        raise HTTPException(429, "当日上传额度不足")
    db.execute("UPDATE hosted_user SET last_active=now() WHERE account_id=%s", (account,))


def count_failure(status):
    from api.db import connect
    with connect() as db:
        db.execute("INSERT INTO hosted_failure(status) VALUES (%s)", (status,))
