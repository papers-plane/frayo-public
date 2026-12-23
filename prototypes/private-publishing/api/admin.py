"""Management API for the private staging console."""
from secrets import token_bytes
from shutil import disk_usage
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from api.admin_auth import EDITOR_ROLES, PREFIX, check_browser, current_actor
from api.db import connect
from api.devices import derive
from api.editorial import PublicationRequest, apply_publication, get_gallery, get_release
from api.policy import audit, lock_policy

router = APIRouter(prefix=PREFIX, dependencies=[Depends(check_browser)])
GALLERY = "/sites/{site_id}/galleries/{gallery_id}"


class SiteSettings(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=2000)
    active: bool = True


class GallerySettings(SiteSettings):
    slug: str = Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$", max_length=90)
    audience: Literal["public","friends","private"] = "friends"
    position: int = Field(default=0, ge=0, le=1000000)
    coverItemId: UUID | None = None
    showCaptureMetadata: bool | None = None


class MemberSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    login: str = Field(pattern=r"^[a-zA-Z0-9._-]{1,120}$")
    password: SecretStr = Field(min_length=12, max_length=256)
    role: Literal["reviewer","publisher","viewer"]


class MemberAccess(BaseModel):
    enabled: bool


class FriendSettings(BaseModel):
    granted: bool


@router.get("/sites")
def sites(request: Request):
    with connect() as db:
        actor = current_actor(db,request)
        return db.execute("""SELECT s.id,s.name,s.description,s.active,m.role FROM site s
            JOIN site_member m ON m.site_id=s.id WHERE m.account_id=%s AND m.role=ANY(%s)
            ORDER BY s.name,s.id LIMIT 200""",(actor["id"],list(EDITOR_ROLES))).fetchall()


@router.post("/sites", status_code=201)
def create_site(request: Request, data: SiteSettings):
    with connect() as db:
        actor=current_actor(db,request)
        from api.deployment import mode
        budget = 512*1024**2
        if mode() == "hosted":
            user = db.execute("SELECT limits FROM hosted_user WHERE account_id=%s FOR UPDATE",
                              (actor["id"],)).fetchone()
            if not user:
                raise HTTPException(403)
            count = db.execute("SELECT count(*) AS n FROM site_member WHERE account_id=%s AND role='owner'",
                               (actor["id"],)).fetchone()["n"]
            if count >= user["limits"]["sites"]:
                raise HTTPException(409, "站点配额不足")
            budget = user["limits"]["storageMiB"]*1048576
        elif not actor["instance_owner"]:
            raise HTTPException(403,"仅实例所有者可以创建站点")
        site=uuid4()
        db.execute("""INSERT INTO site(id,upload_budget_bytes,name,description,active)
            VALUES (%s,%s,%s,%s,%s)""",(site,budget,data.name,data.description,data.active))
        db.execute("INSERT INTO site_member VALUES (%s,%s,'owner')",(site,actor["id"]))
        audit(db,site,actor["id"],"site.created",site)
        return {"id":site}


@router.put("/sites/{site_id}")
def edit_site(request: Request, site_id: UUID, data: SiteSettings):
    with connect() as db:
        lock_policy(db,exclusive=True)
        actor=current_actor(db,request,site_id,("owner",))
        old=db.execute("SELECT active FROM site WHERE id=%s FOR UPDATE",(site_id,)).fetchone()
        db.execute("UPDATE site SET name=%s,description=%s,active=%s WHERE id=%s",
                   (data.name,data.description,data.active,site_id))
        if old["active"] != data.active:
            db.execute("UPDATE gallery SET revision=revision+1 WHERE site_id=%s",(site_id,))
        audit(db,site_id,actor["id"],"site.updated" if data.active else "site.disabled",site_id)
        return {"id":site_id,"active":data.active}


@router.get("/sites/{site_id}/galleries")
def galleries(request: Request, site_id: UUID):
    with connect() as db:
        actor=current_actor(db,request,site_id)
        rows=db.execute("""SELECT id,slug,name,description,active,audience,position,revision,
                          cover_item_id,current_release_id,show_capture_metadata FROM gallery
                          WHERE site_id=%s ORDER BY position,name,slug LIMIT 500""",(site_id,)).fetchall()
        return {"role":actor["role"],"galleries":rows}


def ensure_slug(db, site_id, slug, gallery_id):
    if db.execute("SELECT 1 FROM gallery WHERE site_id=%s AND slug=%s AND id<>%s",
                  (site_id,slug,gallery_id)).fetchone():
        raise HTTPException(409,"此站点已使用该 Gallery 路径")


@router.post("/sites/{site_id}/galleries", status_code=201)
def create_gallery(request: Request, site_id: UUID, data: GallerySettings):
    with connect() as db:
        lock_policy(db,exclusive=True)
        actor=current_actor(db,request,site_id,("owner",))
        gallery=uuid4()
        if data.coverItemId:
            raise HTTPException(422,"创建后再选择此 Gallery 的已验证照片")
        ensure_slug(db,site_id,data.slug,gallery)
        db.execute("""INSERT INTO gallery(site_id,id,slug,name,description,active,audience,position,show_capture_metadata)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
            (site_id,gallery,data.slug,data.name,data.description,data.active and data.audience != "private",data.audience,data.position,bool(data.showCaptureMetadata)))
        audit(db,site_id,actor["id"],"gallery.created",gallery)
        return {"id":gallery}


@router.put(GALLERY)
def edit_gallery(request: Request, site_id: UUID, gallery_id: UUID, data: GallerySettings):
    with connect() as db:
        lock_policy(db,exclusive=True)
        actor=current_actor(db,request,site_id,("owner",))
        old=get_gallery(db,site_id,gallery_id,lock=True)
        ensure_slug(db,site_id,data.slug,gallery_id)
        if data.coverItemId and not db.execute("""
            SELECT 1 FROM release_item i JOIN object_upload u
            ON (u.site_id,u.gallery_id,u.release_id,u.sha256)=(i.site_id,i.gallery_id,i.release_id,i.display_sha256)
            WHERE i.site_id=%s AND i.gallery_id=%s AND i.id=%s AND u.verified AND NOT EXISTS (
                SELECT 1 FROM withdrawn_object w WHERE (w.site_id,w.gallery_id,w.release_id,w.sha256)=
                (u.site_id,u.gallery_id,u.release_id,u.sha256)) AND NOT EXISTS (
                SELECT 1 FROM release_withdrawal w WHERE (w.site_id,w.gallery_id,w.release_id)=
                (u.site_id,u.gallery_id,u.release_id))
            """,(site_id,gallery_id,data.coverItemId)).fetchone():
            raise HTTPException(422,"封面须来自此 Gallery 的可用照片")
        active = data.active and data.audience != "private"
        show_capture = old["show_capture_metadata"] if data.showCaptureMetadata is None else data.showCaptureMetadata
        changed = (data.audience != old["audience"] or active != old["active"]
                   or show_capture != old["show_capture_metadata"])
        if data.audience != old["audience"] and old["current_release_id"]:
            apply_publication(db,site_id,gallery_id,actor["id"],PublicationRequest(
                action="unpublish",operationId=uuid4(),expectedRevision=old["revision"]))
        db.execute("""UPDATE gallery SET slug=%s,name=%s,description=%s,active=%s,audience=%s,
            position=%s,cover_item_id=%s,show_capture_metadata=%s,revision=revision+%s WHERE site_id=%s AND id=%s""",
            (data.slug,data.name,data.description,active,data.audience,data.position,
             data.coverItemId,show_capture,int(changed),site_id,gallery_id))
        audit(db,site_id,actor["id"],"gallery.updated" if active else "gallery.disabled",gallery_id)
        return {"id":gallery_id,"active":active}


@router.get("/sites/{site_id}/members")
def members(request: Request, site_id: UUID):
    with connect() as db:
        current_actor(db,request,site_id,("owner",))
        return db.execute("""SELECT m.account_id AS id,m.role,COALESCE(w.login,o.login,'') AS login,
            COALESCE(w.enabled,o.account_id IS NOT NULL) AS enabled,
            (w.account_id IS NOT NULL AND m.role<>'owner' AND NOT EXISTS(
                SELECT 1 FROM site_member other WHERE other.account_id=m.account_id AND other.site_id<>m.site_id
            )) AS manageable,
            (f.account_id IS NOT NULL AND f.revoked_at IS NULL) AS friend FROM site_member m
            LEFT JOIN web_account w USING(account_id) LEFT JOIN desktop_owner o USING(account_id)
            LEFT JOIN friend_grant f ON (f.site_id,f.account_id)=(m.site_id,m.account_id)
            WHERE m.site_id=%s ORDER BY login,m.account_id LIMIT 300""",(site_id,)).fetchall()


@router.post("/sites/{site_id}/members", status_code=201)
def create_member(request: Request, site_id: UUID, data: MemberSettings):
    password = data.password.get_secret_value()
    if len(password)<12:
        raise HTTPException(422,"密码至少需要 12 个字符")
    with connect() as db:
        actor=current_actor(db,request,site_id,("owner",))
        if not db.execute("SELECT pg_try_advisory_xact_lock(640717) AS ok").fetchone()["ok"]:
            raise HTTPException(429,"账户服务繁忙，请重试")
        if db.execute("SELECT 1 FROM web_account WHERE login=%s UNION ALL SELECT 1 FROM desktop_owner WHERE login=%s",
                      (data.login,data.login)).fetchone():
            raise HTTPException(409,"账号名称已占用")
        account,salt=uuid4(),token_bytes(16)
        db.execute("INSERT INTO account(id) VALUES (%s)",(account,))
        db.execute("INSERT INTO web_account(account_id,login,salt,password_hash) VALUES (%s,%s,%s,%s)",
                   (account,data.login,salt,derive(password,salt)))
        db.execute("INSERT INTO site_member VALUES (%s,%s,%s)",(site_id,account,data.role))
        audit(db,site_id,actor["id"],"member.created",account)
        return {"id":account}


@router.put("/sites/{site_id}/members/{account_id}/access")
def member_access(request: Request, site_id: UUID, account_id: UUID, data: MemberAccess):
    with connect() as db:
        lock_policy(db, exclusive=True)
        actor = current_actor(db, request, site_id, ("owner",))
        if not db.execute("SELECT pg_try_advisory_xact_lock(640717) AS ok").fetchone()["ok"]:
            raise HTTPException(429, "账户服务繁忙，请重试")
        updated = db.execute("""UPDATE web_account w SET enabled=%s FROM site_member m
            WHERE w.account_id=m.account_id AND m.account_id=%s AND m.site_id=%s
              AND m.role IN ('reviewer','publisher','viewer')
              AND NOT EXISTS(SELECT 1 FROM site_member other
                  WHERE other.account_id=m.account_id AND other.site_id<>m.site_id)
            """, (data.enabled, account_id, site_id)).rowcount
        if not updated:
            raise HTTPException(404, "此站点没有可独立管理的 Web 账号")
        if not data.enabled:
            db.execute("DELETE FROM web_session WHERE actor_id=%s", (account_id,))
        audit(db, site_id, actor["id"], "member.enabled" if data.enabled else "member.disabled", account_id)
        return {"enabled": data.enabled}


@router.put("/sites/{site_id}/members/{account_id}/friend")
def friend(request: Request, site_id: UUID, account_id: UUID, data: FriendSettings):
    with connect() as db:
        lock_policy(db,exclusive=True)
        actor=current_actor(db,request,site_id,("owner",))
        if not db.execute("SELECT 1 FROM site_member WHERE site_id=%s AND account_id=%s",
                          (site_id,account_id)).fetchone():
            raise HTTPException(404,"账号不属于此站点")
        db.execute("""INSERT INTO friend_grant(site_id,account_id,revoked_at)
            VALUES (%s,%s,CASE WHEN %s THEN NULL ELSE now() END)
            ON CONFLICT(site_id,account_id) DO UPDATE SET revoked_at=excluded.revoked_at""",
            (site_id,account_id,data.granted))
        audit(db,site_id,actor["id"],"friend.granted" if data.granted else "friend.revoked",account_id)
        return {"granted":data.granted}


@router.get("/sites/{site_id}/audit")
def events(request: Request, site_id: UUID, offset: int = Query(0,ge=0,le=100000)):
    with connect() as db:
        current_actor(db,request,site_id,("owner",))
        return db.execute("""SELECT event,target_id,actor_id,recorded_at FROM audit_event
            WHERE site_id=%s ORDER BY recorded_at DESC,id LIMIT 100 OFFSET %s""",(site_id,offset)).fetchall()


@router.get("/dashboard")
def dashboard(request: Request):
    from botocore.exceptions import BotoCoreError, ClientError
    from api.storage import storage_client

    with connect() as db:
        actor=current_actor(db,request)
        ids=[site["site_id"] for site in db.execute("SELECT site_id FROM site_member WHERE account_id=%s AND role=ANY(%s)",
                                                   (actor["id"],list(EDITOR_ROLES)))]
        counts=db.execute("""
            SELECT (SELECT count(*) FROM site WHERE id=ANY(%(ids)s)) AS sites,
             (SELECT count(*) FROM gallery WHERE site_id=ANY(%(ids)s)) AS galleries,
             (SELECT count(DISTINCT (site_id,display_sha256)) FROM release_item WHERE site_id=ANY(%(ids)s)) AS photos,
             (SELECT count(*) FROM gallery g JOIN site s ON s.id=g.site_id JOIN release_item i
                ON (i.site_id,i.gallery_id,i.release_id)=(g.site_id,g.id,g.current_release_id)
                WHERE g.site_id=ANY(%(ids)s) AND g.active AND s.active AND NOT EXISTS (
                    SELECT 1 FROM withdrawn_object w WHERE (w.site_id,w.gallery_id,w.release_id,w.sha256)=
                      (i.site_id,i.gallery_id,i.release_id,i.display_sha256))) AS published,
             (SELECT count(*) FROM release r WHERE site_id=ANY(%(ids)s) AND state='pending_review'
                AND NOT EXISTS(SELECT 1 FROM release_withdrawal w WHERE (w.site_id,w.gallery_id,w.release_id)=
                      (r.site_id,r.gallery_id,r.id))) AS pending,
             (SELECT count(*) FROM release WHERE site_id=ANY(%(ids)s) AND state='uploading') AS uploads,
             (SELECT COALESCE(sum(p.byte_count),0)::bigint FROM release_part p
                JOIN object_upload u USING(site_id,gallery_id,release_id,sha256)
                LEFT JOIN withdrawn_object w USING(site_id,gallery_id,release_id,sha256)
                WHERE p.site_id=ANY(%(ids)s) AND u.verified AND w.object_deleted_at IS NULL) AS storage_bytes
        """,{"ids":ids}).fetchone()
        recent=db.execute("""SELECT site_id,event,target_id,recorded_at FROM audit_event
            WHERE site_id=ANY(%s) AND (event LIKE 'publication.%%' OR event LIKE 'review.%%')
            ORDER BY recorded_at DESC,id LIMIT 16""",(ids,)).fetchall()
    try:
        storage,bucket=storage_client()
        storage.head_bucket(Bucket=bucket)
        ready=True
    except (KeyError,ValueError,BotoCoreError,ClientError):
        ready=False
    return {"counts":counts,"recent":recent,"services":{"api":True,"database":True,"storage":ready},
            "diskFreeBytes":disk_usage(".").free if actor["instance_owner"] else None}
