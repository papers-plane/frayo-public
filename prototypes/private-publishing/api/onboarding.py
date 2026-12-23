"""Registration never accepts a client-selected role, tenant or quota."""
from uuid import uuid4
from secrets import token_bytes

from fastapi import APIRouter, HTTPException
from psycopg.errors import UniqueViolation
from pydantic import Field

from api.admin_auth import Registration, register, log_security
from api.db import connect
from api.deployment import mode
from api.devices import derive
from api.platform_admin import digest

router = APIRouter(prefix="/api/v1/desktop")


class Signup(Registration):
    login: str = Field(pattern=r"^[a-zA-Z0-9._-]{1,120}$")


def initial_gallery(db, site):
    gallery = uuid4()
    db.execute("""INSERT INTO gallery(site_id,id,name,slug,audience)
                  VALUES (%s,%s,'Portfolio','portfolio','friends')""", (site,gallery))
    return gallery


@router.post("/register", status_code=201)
def signup(data: Signup):
    if mode() == "self-hosted":
        return register(data)
    password = data.password.get_secret_value()
    if len(password) < 12:
        raise HTTPException(422, "密码至少 12 位")
    with connect() as db:
        db.execute("SELECT pg_advisory_xact_lock(640717)")
        invite = db.execute("""SELECT * FROM invitation WHERE digest=%s AND enabled
                               AND expires_at>now() FOR UPDATE""",
                            (digest(data.setupCode.get_secret_value()),)).fetchone()
        if not invite or db.execute("SELECT count(*) AS n FROM hosted_user WHERE invitation_id=%s",
                                    (invite["id"],)).fetchone()["n"] >= invite["max_uses"]:
            raise HTTPException(403, "邀请码不可用")
        owner, site, salt = uuid4(), uuid4(), token_bytes(16)
        db.execute("INSERT INTO account(id) VALUES (%s)", (owner,))
        try:
            db.execute("INSERT INTO web_account(account_id,login,salt,password_hash) VALUES (%s,%s,%s,%s)",
                       (owner,data.login,salt,derive(password,salt)))
        except UniqueViolation:
            raise HTTPException(409, "账号已使用") from None
        db.execute("""INSERT INTO hosted_user(account_id,invitation_id,limits)
                      SELECT %s,id,limits FROM invitation WHERE id=%s""", (owner,invite["id"]))
        db.execute("INSERT INTO site(id,name,upload_budget_bytes) VALUES (%s,%s,%s)",
                   (site,data.siteName,invite["limits"]["storageMiB"]*1048576))
        db.execute("INSERT INTO site_member VALUES (%s,%s,'owner')", (site,owner))
        gallery = initial_gallery(db, site)
        log_security(db,owner,"hosted.register")
    return {"siteId":site,"accountId":owner,"galleryId":gallery}
