"""Compose a fresh review snapshot from existing private photos."""
from hashlib import sha256
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from psycopg.types.json import Jsonb

from api.admin import GALLERY
from api.admin_auth import PREFIX, check_browser, current_actor
from api.admin_releases import media_part
from api.media import denied_digests
from api.db import connect
from api.editorial import get_gallery, get_release
from api.manifest import MAX_MANIFEST_BYTES, Manifest
from api.media_profiles import enqueue_release_media_job
from api.policy import allowed_sources, audit, frozen_manifest, lock_policy, validate_sources
from api.storage import InvalidObject, head, storage_client, verify_bytes
from api.uploads import VERIFIER_LOCK, check_disk

router = APIRouter(prefix=PREFIX+GALLERY, dependencies=[Depends(check_browser)])


class PhotoReference(BaseModel):
    galleryId: UUID
    releaseId: UUID
    itemId: UUID


class Draft(BaseModel):
    name: str = Field(min_length=1,max_length=120)
    items: list[PhotoReference] = Field(min_length=1,max_length=100)


def open_target(db, site, gallery):
    group=get_gallery(db,site,gallery,lock=True)
    if not group["active"] or not db.execute("SELECT active FROM site WHERE id=%s",(site,)).fetchone()["active"]:
        raise HTTPException(409,"站点或目标 Gallery 已停用")
    return group


def draft_row(db,site,gallery,draft_id):
    row=db.execute("""SELECT * FROM web_draft WHERE (site_id,gallery_id,id)=(%s,%s,%s) FOR UPDATE""",
                   (site,gallery,draft_id)).fetchone()
    if not row:
        raise HTTPException(404,"草稿不存在")
    return row


def plan(db, site, gallery, actor, audience, references):
    items, parts, sources, source_permissions = [], {}, {}, set()
    seen = set()
    page = None
    for ref in references:
        key=(ref.galleryId,ref.releaseId,ref.itemId)
        if key in seen:
            raise HTTPException(422,"请移除草稿中的重复照片")
        seen.add(key)
        release=get_release(db,site,ref.galleryId,ref.releaseId)
        if release["state"] not in {"pending_review","rejected","approved"}:
            raise HTTPException(409,"来源版本尚未完成文件校验")
        if db.execute("""SELECT 1 FROM release_withdrawal WHERE (site_id,gallery_id,release_id)=(%s,%s,%s)""",
                      (site,ref.galleryId,ref.releaseId)).fetchone():
            raise HTTPException(409,"来源版本已撤回")
        manifest=frozen_manifest(release)
        if manifest.creative:
            raise HTTPException(409,"新版网站请从桌面工作稿重新生成，不能只复制照片")
        original=get_gallery(db,site,ref.galleryId)
        recorded_audience = manifest.audience or release["audience_at_creation"] or "friends"
        if recorded_audience != audience or original["audience"] != audience:
            raise HTTPException(409,"批量调整要求来源与目标的受众一致")
        validate_sources(db,release,manifest)
        item=next((item for item in manifest.items if item.id==ref.itemId),None)
        if item is None:
            raise HTTPException(404,"照片不属于选定版本")
        if item.renditions.digests() & denied_digests(db,release):
            raise HTTPException(409,"照片已撤回")
        source_permissions.add(item.libraryBindingId)
        display=item.model_dump(mode="json")
        if manifest.schemaVersion == 1:
            part=next(p for p in manifest.parts if p.sha256==item.renditions.display)
            if max(part.width,part.height)>480:
                raise HTTPException(409,"旧版单副本照片需要重新上传三级副本")
            display["renditions"]={role:part.sha256 for role in ("thumbnail","display","full")}
        if manifest.page:
            if any((r.galleryId, r.releaseId) != key[:2] for r in references):
                raise HTTPException(409, "含版式的草稿请使用同一个来源版本")
            if page is None:
                page = manifest.page.model_dump(mode="json")
                page.update(focus=[], wide=[])
            index = manifest.items.index(item)
            page["focus"].append(manifest.page.focus[index])
            page["wide"].append(manifest.page.wide[index])
        else:
            display["id"]=str(uuid4())
        items.append(display)
        for part in manifest.parts:
            if part.sha256 not in item.renditions.digests():
                continue
            obj=media_part(db,site,ref.galleryId,ref.releaseId,part.sha256)
            if not obj:
                raise HTTPException(409,"照片缺少已验证副本")
            parts[part.sha256]=part.model_dump(mode="json")
            sources[part.sha256]=obj
    if source_permissions != allowed_sources(db,site,gallery,actor,list(source_permissions)):
        raise HTTPException(409,"请先把相应的本地图库关联到目标 Gallery")
    if page and page["coverPhotoId"] not in {item["id"] for item in items}:
        raise HTTPException(409, "草稿缺少原封面，请从 Desktop 重新指定封面")
    return items,list(parts.values()),sources,page


@router.get("/drafts")
def list_drafts(request: Request,site_id: UUID,gallery_id: UUID):
    with connect() as db:
        current_actor(db,request,site_id)
        get_gallery(db,site_id,gallery_id)
        return db.execute("""SELECT id,name,items,audience,release_id,updated_at FROM web_draft
            WHERE (site_id,gallery_id)=(%s,%s) ORDER BY updated_at DESC,id LIMIT 50""",
            (site_id,gallery_id)).fetchall()


@router.post("/drafts",status_code=201)
def create_draft(request: Request,site_id: UUID,gallery_id: UUID,data: Draft):
    name=data.name.strip()
    if not name:
        raise HTTPException(422,"请输入草稿名称")
    with connect() as db:
        lock_policy(db)
        actor=current_actor(db,request,site_id,("owner",))
        target=open_target(db,site_id,gallery_id)
        plan(db,site_id,gallery_id,actor["id"],target["audience"],data.items)
        draft_id=uuid4()
        db.execute("""INSERT INTO web_draft(site_id,gallery_id,id,owner_id,name,items,audience)
            VALUES (%s,%s,%s,%s,%s,%s,%s)""",(site_id,gallery_id,draft_id,actor["id"],name,
            Jsonb([i.model_dump(mode="json") for i in data.items]),target["audience"]))
        audit(db,site_id,actor["id"],"draft.created",draft_id)
        return {"id":draft_id}


@router.put("/drafts/{draft_id}")
def edit_draft(request: Request,site_id: UUID,gallery_id: UUID,draft_id: UUID,data: Draft):
    name=data.name.strip()
    if not name:
        raise HTTPException(422,"请输入草稿名称")
    with connect() as db:
        lock_policy(db)
        actor=current_actor(db,request,site_id,("owner",))
        target=open_target(db,site_id,gallery_id)
        row=draft_row(db,site_id,gallery_id,draft_id)
        if row["release_id"] is not None:
            raise HTTPException(409,"已提交的草稿不可覆盖，请创建新草稿")
        plan(db,site_id,gallery_id,actor["id"],target["audience"],data.items)
        db.execute("""UPDATE web_draft SET name=%s,items=%s,audience=%s,updated_at=now()
            WHERE (site_id,gallery_id,id)=(%s,%s,%s)""",(name,
            Jsonb([i.model_dump(mode="json") for i in data.items]),target["audience"],site_id,gallery_id,draft_id))
        audit(db,site_id,actor["id"],"draft.updated",draft_id)
        return {"id":draft_id}


def freeze(db,site,gallery,draft_id,row,target,actor,items,parts,page):
    from api.main import insert_release

    manifest=Manifest.model_validate({
        "page":page, "schemaVersion":4 if page else 3 if any(i.get("approvedCapture") for i in items) else 2,
        "clientReleaseId":str(draft_id),"siteId":str(site),"galleryId":str(gallery),
        "expectedGalleryRevision":target["revision"],"audience":row["audience"],
        "items":items,"parts":parts,
    },strict=False)
    raw=manifest.model_dump_json().encode()
    if len(raw)>MAX_MANIFEST_BYTES:
        raise HTTPException(413,"草稿清单过大")
    total=sum(p.bytes for p in manifest.parts)
    budget=db.execute("SELECT upload_budget_bytes FROM site WHERE id=%s FOR UPDATE",(site,)).fetchone()
    used=db.execute("""SELECT COALESCE(sum(reserved_bytes),0) AS bytes FROM release
        WHERE site_id=%s AND state IN ('uploading','pending_review','approved','rejected')""",(site,)).fetchone()
    if used["bytes"]+total>budget["upload_budget_bytes"]:
        raise HTTPException(409,"站点存储额度不足")
    release=insert_release(db,manifest,actor,sorted({i.libraryBindingId for i in manifest.items}),
                           raw,sha256(raw).hexdigest(),total)
    db.execute("UPDATE web_draft SET release_id=%s,updated_at=now() WHERE (site_id,gallery_id,id)=(%s,%s,%s)",
               (release["id"],site,gallery,draft_id))
    with db.cursor() as cursor:
        cursor.executemany("""INSERT INTO release_origin VALUES (%s,%s,%s,%s,%s)
            ON CONFLICT DO NOTHING""",[(site,gallery,release["id"],item["galleryId"],item["releaseId"])
                                      for item in row["items"]])
    audit(db,site,actor,"draft.frozen",draft_id)
    return release["id"]


@router.post("/drafts/{draft_id}/submit")
def submit_draft(request: Request,site_id: UUID,gallery_id: UUID,draft_id: UUID):
    with connect() as db:
        lock_policy(db)
        actor=current_actor(db,request,site_id,("owner",))
        db.execute("SELECT id FROM site WHERE id=%s FOR UPDATE",(site_id,))
        target=open_target(db,site_id,gallery_id)
        row=draft_row(db,site_id,gallery_id,draft_id)
        if target["audience"]!=row["audience"]:
            raise HTTPException(409,"请重新审核草稿目标受众")
        if row["owner_id"]!=actor["id"]:
            raise HTTPException(403,"仅草稿创建者可以提交")
        refs=[PhotoReference.model_validate(i) for i in row["items"]]
        items,parts,_,page=plan(db,site_id,gallery_id,actor["id"],row["audience"],refs)
        release_id=row["release_id"] or freeze(db,site_id,gallery_id,draft_id,row,target,actor["id"],items,parts,page)

    try:
        with connect() as db:
            lock_policy(db)
            actor=current_actor(db,request,site_id,("owner",))
            target=open_target(db,site_id,gallery_id)
            release=get_release(db,site_id,gallery_id,release_id,lock=True)
            if release["state"] in {"pending_review","approved","rejected"}:
                return {"id":release_id,"state":release["state"]}
            manifest=frozen_manifest(release)
            if (release["state"]!="uploading" or target["revision"]!=release["expected_revision"]
                or target["audience"]!=manifest.audience):
                raise HTTPException(409,"版本或发布目标已变化，请重建草稿")
            from api.quota import enforce
            enforce(db,actor["id"])
            _,_,objects,_=plan(db,site_id,gallery_id,actor["id"],manifest.audience,refs)
            if not db.execute("SELECT pg_try_advisory_xact_lock(%s) AS ok",(VERIFIER_LOCK,)).fetchone()["ok"]:
                raise HTTPException(429,"正在校验其他上传，请稍后重试")
            check_disk()
            storage,bucket=storage_client()
            for part in manifest.parts:
                source=objects[part.sha256]
                key=f"private/{site_id}/{gallery_id}/{release_id}/{part.sha256}"
                stored=head(storage,bucket,key)
                if stored is None:
                    storage.copy_object(Bucket=bucket,Key=key,CopySource={"Bucket":bucket,"Key":source["object_key"]},
                                        CopySourceIfMatch=source["verified_etag"])
                    stored=head(storage,bucket,key)
                if not stored:
                    raise HTTPException(503,"副本暂不可用，请重试同一草稿")
                verify_bytes(storage,bucket,key,stored,{"byte_count":part.bytes,**part.model_dump()})
                db.execute("""INSERT INTO object_upload(site_id,gallery_id,release_id,sha256,object_key,verified,verified_etag)
                    VALUES (%s,%s,%s,%s,%s,true,%s) ON CONFLICT DO NOTHING""",
                    (site_id,gallery_id,release_id,part.sha256,key,stored["ETag"]))
                enqueue_release_media_job(db,release,part.sha256)
            db.execute("UPDATE release SET state='pending_review' WHERE (site_id,gallery_id,id)=(%s,%s,%s)",
                       (site_id,gallery_id,release_id))
            audit(db,site_id,actor["id"],"draft.submitted",release_id)
    except InvalidObject:
        raise HTTPException(409,"照片副本校验失败") from None
    return {"id":release_id,"state":"pending_review"}
