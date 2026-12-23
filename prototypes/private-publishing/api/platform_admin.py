"""Hosted operators have no author, reviewer or publication privileges."""
import base64
from datetime import datetime, timezone
from getpass import getpass
from hashlib import sha256
import hmac
import os
import secrets
import time
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field, SecretStr, AwareDatetime

from api.admin_auth import check_browser
from api.db import connect
from api.deployment import require_hosted
from api.devices import derive

PREFIX = "/api/v1/admin/hosted"
COOKIE = "frayo_platform"
router = APIRouter(prefix=PREFIX, dependencies=[Depends(require_hosted), Depends(check_browser)])


class Limits(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    storageMiB: int = Field(2048, ge=1, le=10_000_000)
    photos: int = Field(500, ge=1, le=10_000_000)
    fileMiB: int = Field(50, ge=1, le=50)
    daily: int = Field(100, ge=1, le=100_000)
    sites: int = Field(1, ge=1, le=100)
    days: int = Field(30, ge=1, le=3650)


class Invite(BaseModel):
    count: int = Field(1, ge=1, le=100)
    note: str = Field("", max_length=200)
    expiresAt: AwareDatetime
    maxUses: int = Field(1, ge=1, le=10000)
    limits: Limits = Field(default_factory=Limits)


class SignIn(BaseModel):
    login: str = Field(min_length=1, max_length=120)
    password: SecretStr = Field(max_length=256)
    otp: SecretStr = Field(max_length=12)


def digest(value):
    return sha256(value.encode()).digest()


def totp(step):
    key = base64.b32decode(os.environ["FRAYO_ADMIN_TOTP"].upper())
    if len(key) < 20:
        raise ValueError("TOTP key too short")
    mac = hmac.digest(key, step.to_bytes(8, "big"), "sha1")
    offset = mac[-1] & 15
    number = int.from_bytes(mac[offset:offset+4], "big") & 0x7fffffff
    return f"{number % 1000000:06d}"


def provision(login, password):
    require_hosted()
    totp(0)
    if not login.strip() or len(password) < 20 or len(password) > 256:
        raise ValueError("Require operator login and 20–256 character password")
    salt = secrets.token_bytes(16)
    with connect() as db:
        db.execute("INSERT INTO platform_admin(login,role,salt,password_hash) VALUES (%s,'super_admin',%s,%s)",
                   (login, salt, derive(password, salt)))


@router.post("/session")
def login(data: SignIn, request: Request, response: Response):
    with connect() as db:
        if not db.execute("SELECT pg_try_advisory_xact_lock(640730) AS ok").fetchone()["ok"]:
            raise HTTPException(429)
        row = db.execute("""SELECT *, retry_at>now() AS locked FROM platform_admin
                            WHERE login=%s FOR UPDATE""", (data.login,)).fetchone()
        if row and row["locked"]:
            raise HTTPException(429)
        check = derive(data.password.get_secret_value(), row["salt"] if row else bytes(16))
        step = int(time.time()) // 30
        try:
            otp = totp(step)
        except (KeyError, ValueError):
            raise HTTPException(503, "动态验证未配置") from None
        if not (row and row["role"] == "super_admin" and step > row["last_step"]
                and hmac.compare_digest(check, row["password_hash"])
                and hmac.compare_digest(otp.encode(), data.otp.get_secret_value().encode())):
            db.execute("""UPDATE platform_admin SET failures=(failures+1)%%5,
                retry_at=CASE WHEN failures>=4 THEN now()+interval '5 minutes' END WHERE login=%s""",
                (data.login,))
            db.commit()
            raise HTTPException(401, "登录失败或动态码已使用")
        db.execute("UPDATE platform_admin SET last_step=%s, failures=0, retry_at=NULL WHERE login=%s",
                   (step, data.login))
        db.execute("DELETE FROM platform_session WHERE expires_at<=now() OR login=%s", (data.login,))
        token = secrets.token_urlsafe(32)
        db.execute("INSERT INTO platform_session VALUES (%s,%s,now()+interval '30 minutes')",
                   (digest(token), data.login))
    response.set_cookie(COOKIE, token, path=PREFIX, secure=request.url.scheme == "https",
                        httponly=True, samesite="strict", max_age=1800)
    return {"role": "super_admin"}


def operator(request: Request):
    with connect() as db:
        row = db.execute("""SELECT login FROM platform_session JOIN platform_admin USING(login)
            WHERE digest=%s AND expires_at>now() AND role='super_admin'""",
            (digest(request.cookies.get(COOKIE, "")),)).fetchone()
    if not row:
        raise HTTPException(401, "需要平台管理员登录")
    return row["login"]


@router.delete("/session")
def logout(request: Request, response: Response, actor=Depends(operator)):
    with connect() as db:
        db.execute("DELETE FROM platform_session WHERE login=%s", (actor,))
    response.delete_cookie(COOKIE, path=PREFIX)
    return {"ok": True}


def record(db, actor, action, target):
    db.execute("INSERT INTO platform_event(login,action,target) VALUES (%s,%s,%s)", (actor, action, target))


@router.post("/invites", status_code=201)
def issue(data: Invite, actor=Depends(operator)):
    if data.expiresAt <= datetime.now(timezone.utc):
        raise HTTPException(422, "请选择将来时间")
    result = []
    with connect() as db:
        for _ in range(data.count):
            key, code = uuid4(), secrets.token_urlsafe(24)
            db.execute("""INSERT INTO invitation(id,digest,note,expires_at,max_uses,limits)
                       VALUES (%s,%s,%s,%s,%s,%s)""",
                       (key, digest(code), data.note, data.expiresAt, data.maxUses, Jsonb(data.limits.model_dump())))
            record(db, actor, "issue", key)
            result.append({"id": key, "code": code})
    return result


@router.get("/invites")
def invitations(actor=Depends(operator)):
    with connect() as db:
        return db.execute("""SELECT i.id,note,expires_at,max_uses,i.enabled,i.limits,created_at,
            expires_at<=now() AS expired, count(h.account_id) AS uses,
            COALESCE(json_agg(json_build_object('login',w.login,'at',h.registered_at))
            FILTER (WHERE h.account_id IS NOT NULL),'[]') AS redemptions
            FROM invitation i LEFT JOIN hosted_user h ON h.invitation_id=i.id
            LEFT JOIN web_account w USING(account_id) GROUP BY i.id ORDER BY created_at DESC""").fetchall()


class Enabled(BaseModel):
    enabled: bool


@router.put("/invites/{key}")
def enable(key: UUID, data: Enabled, actor=Depends(operator)):
    with connect() as db:
        if not db.execute("UPDATE invitation SET enabled=%s WHERE id=%s", (data.enabled,key)).rowcount:
            raise HTTPException(404)
        record(db, actor, "enable" if data.enabled else "disable", key)
    return {"ok": True}


@router.delete("/invites/{key}")
def remove(key: UUID, actor=Depends(operator)):
    with connect() as db:
        if not db.execute("SELECT id FROM invitation WHERE id=%s FOR UPDATE", (key,)).fetchone():
            raise HTTPException(404)
        if db.execute("SELECT 1 FROM hosted_user WHERE invitation_id=%s", (key,)).fetchone():
            raise HTTPException(409, "已兑换，无法删除")
        db.execute("DELETE FROM invitation WHERE id=%s", (key,))
        record(db, actor, "remove", key)
    return {"ok": True}


if __name__ == "__main__":
    provision(input("Super Admin login: "), getpass("Password: "))
