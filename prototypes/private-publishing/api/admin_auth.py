"""Browser-only authentication for the same-origin management console."""
import os
from hashlib import sha256
from hmac import compare_digest
from secrets import token_urlsafe
from urllib.parse import urlsplit
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, SecretStr

from api.db import connect
from api.devices import derive, enroll

COOKIE = "frayo_admin"
PREFIX = "/api/v1/admin"
COOKIE_PATH = "/api/v1"
EDITOR_ROLES = ("owner", "reviewer", "publisher")
SESSION_SECONDS = 8 * 60 * 60


def require_same_origin(request: Request, header):
    if request.method in {"GET", "HEAD"}:
        return
    host = urlsplit(str(request.base_url))
    if host.scheme != "https" and host.hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise HTTPException(403, "请通过 HTTPS 或本地 SSH 隧道访问")
    if (request.headers.get("origin") != f"{host.scheme}://{host.netloc}"
            or request.headers.get(header) != "1"):
        raise HTTPException(403, "管理操作只接受同源请求")


def check_browser(request: Request):
    require_same_origin(request, "x-frayo-admin")


router = APIRouter(prefix=PREFIX, dependencies=[Depends(check_browser)])


class Login(BaseModel):
    login: str = Field(min_length=1, max_length=120)
    password: SecretStr = Field(min_length=1, max_length=256)


class Registration(Login):
    setupCode: SecretStr = Field(max_length=512)
    siteName: str = Field(min_length=1, max_length=120, pattern=r"\S")


@router.post("/register", status_code=201, dependencies=[Depends(check_browser)])
def register(data: Registration):
    """Opt-in, single-use bootstrap of a completely empty instance."""
    from api.deployment import mode
    if mode() != "self-hosted":
        raise HTTPException(403, "请使用 Hosted 邀请码")
    code = os.getenv("FRAYO_SETUP_CODE", "")
    if len(code) < 32 or not compare_digest(code.encode(), data.setupCode.get_secret_value().encode()):
        raise HTTPException(403, "初始化凭证无效")
    password = data.password.get_secret_value()
    if len(password) < 12 or not data.login.strip():
        raise HTTPException(422, "账号不能为空，密码至少 12 位")
    with connect() as db:
        db.execute("SELECT pg_advisory_xact_lock(640716)")
        if db.execute("SELECT 1 FROM account LIMIT 1").fetchone():
            raise HTTPException(409, "此实例已初始化")
        owner, site = uuid4(), uuid4()
        db.execute("INSERT INTO account(id) VALUES (%s)", (owner,))
        enroll(db, owner, data.login, password)
        db.execute("INSERT INTO site(id,upload_budget_bytes,name,description,active) VALUES (%s,%s,%s,'',true)",
                   (site, 512*1024**2, data.siteName))
        db.execute("INSERT INTO site_member VALUES (%s,%s,'owner')", (site, owner))
        from api.onboarding import initial_gallery
        initial_gallery(db, site)
        log_security(db, owner, "instance.register")
    return {"siteId": site, "accountId": owner}


def log_security(db, actor, event):
    db.execute("INSERT INTO web_security_event(id,actor_id,event) VALUES (%s,%s,%s)",
               (uuid4(), actor, event))


def cookie_hash(request, cookie=COOKIE):
    token = request.cookies.get(cookie, "")
    if len(token) != 43 or not token.isascii():
        raise HTTPException(401, "请登录管理后台")
    return sha256(token.encode()).digest()


def current_actor(db, request, site_id=None, roles=EDITOR_ROLES, *, cookie=COOKIE, purpose="admin"):
    row = db.execute("""
        SELECT s.actor_id AS id, COALESCE(w.login,d.login) AS login,
               d.account_id IS NOT NULL AS instance_owner
        FROM web_session s LEFT JOIN web_account w ON w.account_id=s.actor_id
        LEFT JOIN desktop_owner d ON d.account_id=s.actor_id
        WHERE s.digest=%s AND s.purpose=%s AND s.expires_at>now() AND (w.enabled OR d.account_id IS NOT NULL)
        FOR SHARE OF s
        """, (cookie_hash(request, cookie),purpose)).fetchone()
    if not row:
        raise HTTPException(401, "会话已失效，请重新登录")
    if site_id is not None:
        member = db.execute("SELECT role FROM site_member WHERE site_id=%s AND account_id=%s FOR SHARE",
                            (site_id,row["id"])).fetchone()
        if not member:
            raise HTTPException(404, "站点不存在")
        if member["role"] not in roles:
            raise HTTPException(403, "当前角色无权执行此操作")
        row["role"] = member["role"]
    row["can_create_site"] = row["instance_owner"] or bool(db.execute(
        "SELECT 1 FROM hosted_user WHERE account_id=%s", (row["id"],)).fetchone())
    return row


@router.post("/session")
def sign_in(data: Login, request: Request, response: Response):
    return start_session(data, request, response)


def start_session(data, request, response, *, cookie=COOKIE, path=COOKIE_PATH, purpose="admin"):
    with connect() as db:
        if not db.execute("SELECT pg_try_advisory_xact_lock(640717) AS ok").fetchone()["ok"]:
            raise HTTPException(429, "请稍后再试")
        gate = db.execute("SELECT retry_until>now() AS locked FROM web_login_limit").fetchone()
        if gate["locked"]:
            raise HTTPException(429, "请一分钟后再试")
        row = db.execute("""
            SELECT account_id,salt,password_hash,enabled FROM web_account WHERE login=%s
            UNION ALL SELECT account_id,salt,password_hash,true FROM desktop_owner WHERE login=%s
            ORDER BY account_id LIMIT 2
            """, (data.login,data.login)).fetchall()
        account = row[0] if len(row) == 1 else None
        computed = derive(data.password.get_secret_value(), account["salt"] if account else bytes(16))
        if not account or not account["enabled"] or not compare_digest(computed, account["password_hash"]):
            db.execute("""UPDATE web_login_limit SET failures=(failures+1)%%5,
                 retry_until=CASE WHEN failures>=4 THEN now()+interval '1 minute' END
                 WHERE singleton""", ())
            log_security(db, None, "session.denied")
            db.commit()
            raise HTTPException(401, "账号或密码错误")
        db.execute("UPDATE web_login_limit SET failures=0,retry_until=NULL WHERE singleton")
        db.execute("DELETE FROM web_session WHERE expires_at<=now()")
        if request.cookies.get(cookie):
            prior = request.cookies[cookie]
            if len(prior)==43 and prior.isascii():
                db.execute("DELETE FROM web_session WHERE digest=%s AND purpose=%s",
                           (sha256(prior.encode()).digest(),purpose))
        token = token_urlsafe(32)
        db.execute("INSERT INTO web_session(digest,actor_id,expires_at,purpose) VALUES (%s,%s,now()+interval '8 hours',%s)",
                   (sha256(token.encode()).digest(),account["account_id"],purpose))
        db.execute("UPDATE hosted_user SET last_active=now() WHERE account_id=%s", (account["account_id"],))
        log_security(db, account["account_id"], "session.login")
    response.set_cookie(cookie, token, max_age=SESSION_SECONDS, httponly=True,
                        secure=request.url.scheme=="https", samesite="strict", path=path)
    return {"login": data.login}


@router.get("/session")
def session(request: Request):
    with connect() as db:
        return current_actor(db, request)


@router.delete("/session", status_code=204)
def sign_out(request: Request):
    return end_session(request)


def end_session(request, *, cookie=COOKIE, path=COOKIE_PATH, purpose="admin"):
    with connect() as db:
        db.execute("SELECT pg_advisory_xact_lock(640717)")
        row = db.execute("DELETE FROM web_session WHERE digest=%s AND purpose=%s RETURNING actor_id",
                         (cookie_hash(request,cookie),purpose)).fetchone()
        if row:
            log_security(db,row["actor_id"],"session.logout")
    response = Response(status_code=204)
    response.delete_cookie(cookie, path=path)
    return response
