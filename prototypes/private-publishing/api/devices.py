"""Owner pairing and read/bind-scoped Desktop credentials."""
import hashlib
import hmac
import secrets
from getpass import getpass
from uuid import UUID, uuid4

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field, SecretStr

from api.db import connect
from api.deployment import mode
from api.policy import allowed_sources, audit, lock_policy

router = APIRouter(prefix="/api/v1/desktop")


def derive(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=2**15, r=8, p=1,
                          maxmem=64 * 1024 * 1024)


def enroll(db, account, login, password):
    if not login.strip() or len(login)>120 or not 12 <= len(password) <= 256:
        raise ValueError("Supply a login and a password of 12–256 characters")
    salt = secrets.token_bytes(16)
    db.execute("INSERT INTO desktop_owner(account_id,login,salt,password_hash) VALUES (%s,%s,%s,%s)",
                   (account, login, salt, derive(password, salt)))


def provision(account, login, password):
    with connect() as db:
        enroll(db, account, login, password)


class Pair(BaseModel):
    login: str = Field(min_length=1, max_length=120)
    password: SecretStr = Field(min_length=1, max_length=256)
    label: str = Field(min_length=1, max_length=120)


@router.post("/devices", status_code=201)
def pair(data: Pair, authorization: str = Header(default="")):
    with connect() as db:
        if not db.execute("SELECT pg_try_advisory_xact_lock(640714) AS ready").fetchone()["ready"]:
            raise HTTPException(429, "Pairing busy")
        hosted = mode() == "hosted"
        if hosted:
            owner = db.execute("""SELECT w.*, h.retry_after>now() AS locked
                FROM hosted_user h JOIN web_account w USING(account_id)
                WHERE w.login=%s AND w.enabled FOR UPDATE""", (data.login,)).fetchone()
        else:
            owner = db.execute("SELECT *, retry_after>now() AS locked FROM desktop_owner FOR UPDATE").fetchone()
        if owner and owner["locked"]:
            raise HTTPException(429, "Try again in one minute")
        check = derive(data.password.get_secret_value(), owner["salt"] if owner else bytes(16))
        if not owner or not hmac.compare_digest(check, owner["password_hash"]) or owner["login"] != data.login:
            if owner and hosted:
                db.execute("""UPDATE hosted_user SET failures=(failures+1)%%5,
                    retry_after=CASE WHEN failures>=4 THEN now()+interval '1 minute' END
                    WHERE account_id=%s""", (owner["account_id"],))
                db.commit()
            elif owner:
                db.execute("""UPDATE desktop_owner SET failures=(failures+1)%5,
                              retry_after=CASE WHEN failures>=4 THEN now()+interval '1 minute' END""")
                db.commit()
            raise HTTPException(401, "Invalid owner credentials")
        if hosted:
            db.execute("UPDATE hosted_user SET last_active=now(),failures=0,retry_after=NULL WHERE account_id=%s",
                       (owner["account_id"],))
        else:
            db.execute("UPDATE desktop_owner SET failures=0,retry_after=NULL")
        token = secrets.token_urlsafe(48)
        hashed = hashlib.sha256(token.encode()).digest()
        scheme, _, prior = authorization.partition(" ")
        if scheme.lower() == "bearer" and prior.isascii() and len(prior) == 64:
            rotated = db.execute("""UPDATE paired_device SET token_hash=%s,label=%s,issued_at=now(),
                expires_at=now()+interval '30 days' WHERE token_hash=%s AND account_id=%s
                AND revoked_at IS NULL AND expires_at>now() RETURNING id""",
                (hashed, data.label, hashlib.sha256(prior.encode()).digest(), owner["account_id"])).fetchone()
            if rotated:
                return {"deviceId": rotated["id"], "accountId": owner["account_id"], "token": token}
        device = uuid4()
        db.execute("""INSERT INTO paired_device(id,account_id,label,token_hash,expires_at)
                      VALUES (%s,%s,%s,%s,now()+interval '30 days')""",
                   (device, owner["account_id"], data.label, hashed))
        return {"deviceId": device, "accountId": owner["account_id"], "token": token}


def identity(db, authorization):
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token.isascii() or len(token) != 64:
        raise HTTPException(401, "Invalid device")
    row = db.execute("""SELECT id,account_id FROM paired_device WHERE token_hash=%s
                        AND revoked_at IS NULL AND expires_at>now() FOR SHARE""",
                     (hashlib.sha256(token.encode()).digest(),)).fetchone()
    if not row:
        raise HTTPException(401, "Device expired or revoked")
    if mode() == "hosted" and not db.execute("""SELECT 1 FROM hosted_user JOIN web_account USING(account_id)
        WHERE account_id=%s AND enabled""",(row["account_id"],)).fetchone():
        raise HTTPException(401, "Account unavailable")
    return row


def site_device(db, auth, site):
    device = identity(db, auth)
    if not db.execute("""SELECT 1 FROM site_member WHERE account_id=%s AND site_id=%s
                          AND role='owner' FOR SHARE""", (device["account_id"], site)).fetchone():
        raise HTTPException(404, "Site unavailable")
    return device


def owner_site(db, auth, site):
    return site_device(db, auth, site)["account_id"]


@router.get("/devices")
def devices(authorization: str = Header(default="")):
    with connect() as db:
        device = identity(db, authorization)
        return db.execute("""SELECT id,label,expires_at,revoked_at,id=%s AS current FROM paired_device
                             WHERE account_id=%s ORDER BY issued_at""",
                          (device["id"], device["account_id"])).fetchall()


@router.delete("/devices/{device_id}", status_code=204)
def revoke(device_id: UUID, authorization: str = Header(default="")):
    with connect() as db:
        db.execute("SELECT pg_advisory_xact_lock(640715)")
        device = identity(db, authorization)
        if not db.execute("""UPDATE paired_device SET revoked_at=coalesce(revoked_at,now())
                             WHERE account_id=%s AND id=%s""", (device["account_id"], device_id)).rowcount:
            raise HTTPException(404, "Unknown device")


@router.get("/sites")
def sites(authorization: str = Header(default="")):
    with connect() as db:
        device = identity(db, authorization)
        return db.execute("""SELECT site_id AS id FROM site_member WHERE account_id=%s
                             AND role='owner' ORDER BY site_id""", (device["account_id"],)).fetchall()


@router.get("/sites/{site}/galleries")
def galleries(site: UUID, authorization: str = Header(default="")):
    with connect() as db:
        owner_site(db, authorization, site)
        return db.execute("SELECT id,slug,audience,revision FROM gallery WHERE site_id=%s ORDER BY slug",
                          (site,)).fetchall()


@router.get("/sites/{site}/galleries/{gallery}/libraries/{library}")
def current_binding(site: UUID, gallery: UUID, library: UUID, authorization: str = Header(default="")):
    with connect() as db:
        lock_policy(db)
        account = owner_site(db, authorization, site)
        row = db.execute("""SELECT b.id, g.audience, g.revision FROM library_binding b
            JOIN gallery g ON g.site_id=b.site_id WHERE b.site_id=%s AND b.owner_id=%s
            AND b.local_library_id=%s AND g.id=%s FOR SHARE OF b,g""",
                         (site, account, library, gallery)).fetchone()
        if not row or not allowed_sources(db, site, gallery, account, {row["id"]}):
            raise HTTPException(404, "Binding unavailable")
        return {"accountId": account, "siteId": site, "galleryId": gallery, "libraryId": library,
                "bindingId": row["id"], "revision": row["revision"], "audience": row["audience"]}


@router.put("/sites/{site}/galleries/{gallery}/libraries/{library}")
def bind(site: UUID, gallery: UUID, library: UUID, authorization: str = Header(default="")):
    with connect() as db:
        lock_policy(db, exclusive=True)
        account = owner_site(db, authorization, site)
        row = db.execute("SELECT revision,audience FROM gallery WHERE site_id=%s AND id=%s FOR UPDATE",
                         (site, gallery)).fetchone()
        if not row:
            raise HTTPException(404, "Gallery unavailable")
        binding = db.execute("""INSERT INTO library_binding(site_id,id,owner_id,local_library_id)
            VALUES (%s,%s,%s,%s) ON CONFLICT(site_id,owner_id,local_library_id)
            DO UPDATE SET local_library_id=excluded.local_library_id RETURNING id, export_grant_id""",
                             (site, uuid4(), account, library)).fetchone()
        if binding["export_grant_id"]:
            raise HTTPException(409, "Imported binding requires source authorization")
        changed = db.execute("""INSERT INTO gallery_library VALUES (%s,%s,%s,true)
            ON CONFLICT(site_id,gallery_id,library_id) DO UPDATE SET active=true
            WHERE NOT gallery_library.active""", (site, gallery, binding["id"])).rowcount
        if not allowed_sources(db, site, gallery, account, {binding["id"]}):
            raise HTTPException(409, "Source unavailable")
        if changed:
            audit(db, site, account, "library.linked", binding["id"])
            db.execute("UPDATE gallery SET revision=revision+1 WHERE site_id=%s AND id=%s", (site,gallery))
        return {"accountId": account, "siteId": site, "galleryId": gallery, "libraryId": library,
                "bindingId": binding["id"], "revision": row["revision"]+changed, "audience": row["audience"]}


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Enroll the single owner for an existing account UUID")
    parser.add_argument("account", type=UUID)
    parser.add_argument("login")
    args = parser.parse_args()
    provision(args.account, args.login, getpass("Owner password: "))
