"""Editorial console adapters for the immutable release pipeline."""
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field, model_validator

from api.admin import GALLERY
from api.admin_auth import PREFIX, check_browser, current_actor
from api.admin_media import MediaAction, admin_media_jobs, change_media_job
from api.db import connect
from api.editorial import (PublicationRequest, ReviewRequest, apply_publication, apply_review,
                           check_reviewable, get_gallery, get_release)
from api.manifest import Digest
from api.media import denied_digests, stream_file
from api.publication_media import media_processing_status
from api.policy import audit, frozen_manifest, lock_policy

router = APIRouter(prefix=PREFIX+GALLERY, dependencies=[Depends(check_browser)])
RELEASE = "/releases/{release_id}"
ROLES = ("thumbnail","display","full")


class ReviewItems(BaseModel):
    itemIds: list[UUID] = Field(min_length=1, max_length=100)
    decision: Literal["approve","reject"]
    reason: str = Field(default="", max_length=1000)
    manifestSha256: Digest

    @model_validator(mode="after")
    def review_reason(self):
        if self.decision=="reject" and not self.reason.strip():
            raise ValueError("拒绝照片须填写原因")
        return self


class FinalReview(BaseModel):
    manifestSha256: Digest


class Withdrawal(BaseModel):
    reason: str = Field(min_length=1,max_length=1000)


class PhotoLabel(BaseModel):
    name: str = Field(min_length=1,max_length=180)


def stage(row):
    if row["withdrawn"]:
        return "withdrawn"
    if row["current"]:
        return "published"
    if row["ever_published"]:
        return "superseded"
    return row["state"]


def details_query(where):
    return """SELECT r.id,r.site_id,r.gallery_id,r.author_id,r.created_at,r.state,r.expected_revision,
        r.reserved_bytes,r.manifest_sha256,d.device_id,pd.label AS device_label,
        COALESCE(d.audience,convert_from(r.manifest_bytes,'UTF8')::jsonb->>'audience',r.audience_at_creation,'friends') AS audience,
        COALESCE(d.photo_count,(SELECT count(*) FROM release_item i WHERE
            (i.site_id,i.gallery_id,i.release_id)=(r.site_id,r.gallery_id,r.id))) AS photo_count,
        g.current_release_id IS NOT DISTINCT FROM r.id AS current,
        EXISTS(SELECT 1 FROM publication p WHERE (p.site_id,p.gallery_id,p.to_release_id)=
            (r.site_id,r.gallery_id,r.id)) AS ever_published,
        EXISTS(SELECT 1 FROM release_withdrawal x WHERE (x.site_id,x.gallery_id,x.release_id)=
            (r.site_id,r.gallery_id,r.id)) AS withdrawn
        FROM release r JOIN gallery g ON (g.site_id,g.id)=(r.site_id,r.gallery_id)
        LEFT JOIN desktop_release d ON (d.site_id,d.gallery_id,d.release_id)=(r.site_id,r.gallery_id,r.id)
        LEFT JOIN paired_device pd ON pd.id=d.device_id WHERE """+where


@router.get("/releases")
def releases(request: Request, site_id: UUID, gallery_id: UUID,
             pending: bool = False, offset: int = Query(0,ge=0,le=100000)):
    with connect() as db:
        current_actor(db,request,site_id)
        get_gallery(db,site_id,gallery_id)
        rows=db.execute(details_query("""r.site_id=%s AND r.gallery_id=%s AND
            (NOT %s OR (r.state='pending_review' AND NOT EXISTS(SELECT 1 FROM release_withdrawal w
             WHERE (w.site_id,w.gallery_id,w.release_id)=(r.site_id,r.gallery_id,r.id))))
            ORDER BY r.created_at DESC,r.id LIMIT 50 OFFSET %s""",
            ),(site_id,gallery_id,pending,offset)).fetchall()
        return [{**row,"state":stage(row)} for row in rows]


def media_part(db, site, gallery, release, digest):
    return db.execute("""SELECT u.object_key,u.verified_etag,p.byte_count,p.mime
        FROM object_upload u JOIN release_part p USING(site_id,gallery_id,release_id,sha256)
        WHERE (u.site_id,u.gallery_id,u.release_id,u.sha256)=(%s,%s,%s,%s) AND u.verified
          AND NOT EXISTS (SELECT 1 FROM withdrawn_object w WHERE
              (w.site_id,w.gallery_id,w.release_id,w.sha256)=(u.site_id,u.gallery_id,u.release_id,u.sha256))
          AND NOT EXISTS (SELECT 1 FROM release_withdrawal w WHERE
              (w.site_id,w.gallery_id,w.release_id)=(u.site_id,u.gallery_id,u.release_id))""",
        (site,gallery,release,digest)).fetchone()


@router.get(RELEASE)
def release_detail(request: Request, site_id: UUID, gallery_id: UUID, release_id: UUID):
    with connect() as db:
        actor=current_actor(db,request,site_id)
        row=db.execute(details_query("r.site_id=%s AND r.gallery_id=%s AND r.id=%s"),
                       (site_id,gallery_id,release_id)).fetchone()
        if not row:
            raise HTTPException(404,"版本不存在")
        release=get_release(db,site_id,gallery_id,release_id)
        manifest=frozen_manifest(release)
        denied=denied_digests(db,release)
        verified={x["sha256"] for x in db.execute("""SELECT sha256 FROM object_upload
            WHERE (site_id,gallery_id,release_id)=(%s,%s,%s) AND verified""",
            (site_id,gallery_id,release_id))}
        labels={x["item_id"]:x["name"] for x in db.execute("""SELECT item_id,name FROM admin_photo_label
            WHERE (site_id,gallery_id,release_id)=(%s,%s,%s)""",(site_id,gallery_id,release_id))}
        decisions={x["item_id"]:x for x in db.execute("""SELECT item_id,decision,reason,recorded_at
            FROM item_review WHERE (site_id,gallery_id,release_id,actor_id)=(%s,%s,%s,%s)""",
            (site_id,gallery_id,release_id,actor["id"]))}
        parts={p.sha256:p for p in manifest.parts}
        base=PREFIX+GALLERY.format(site_id=site_id,gallery_id=gallery_id)+f"/releases/{release_id}"
        items=[]
        for item in manifest.items:
            rendition={}
            for role in ROLES:
                digest=getattr(item.renditions,role)
                if digest:
                    rendition[role]={**parts[digest].model_dump(),"verified":digest in verified,
                        "url":f"{base}/media/{item.id}/{role}"
                        if digest in verified and digest not in denied and not row["withdrawn"] else None}
            items.append({"id":item.id,"libraryBindingId":item.libraryBindingId,
                          "name":labels.get(item.id) or item.caption or f"{str(item.id)[:8]}.jpg",
                          "caption":item.caption,"tags":item.tags,"renditions":rendition,
                          "approvedCapture":item.approvedCapture,
                          "decision":decisions.get(item.id)})
        reviews=db.execute("""SELECT reviewer_id,decision,reason,recorded_at FROM review
            WHERE (site_id,gallery_id,release_id)=(%s,%s,%s)""",(site_id,gallery_id,release_id)).fetchall()
        history=db.execute("""SELECT action,revision,actor_id,recorded_at FROM publication
            WHERE site_id=%s AND gallery_id=%s AND (to_release_id=%s OR from_release_id=%s)
            ORDER BY revision DESC LIMIT 100""",(site_id,gallery_id,release_id,release_id)).fetchall()
        media = media_processing_status(db, release) if not row["withdrawn"] else None
        media_jobs = (admin_media_jobs(db, release, denied, owner=actor["role"] == "owner")
                      if media and media["required"] and not media["ready"] else [])
        return {**row,"page":manifest.page,
                "creative":manifest.creative if actor["role"] in ("reviewer","publisher","owner") and not denied and not row["withdrawn"] else None,
                "state":stage(row),"items":items,"reviews":reviews,"publicationHistory":history,
                "mediaProcessing":media,"mediaJobs":media_jobs,
                "canReview":actor["role"] in ("owner","reviewer") and actor["id"]!=row["author_id"]
                    and row["state"]=="pending_review" and not row["withdrawn"],
                "allVerified":set(parts)==verified and not denied and not row["withdrawn"]}


@router.post(RELEASE+"/media-jobs/{job_id}")
def recover_media(request: Request, site_id: UUID, gallery_id: UUID,
                  release_id: UUID, job_id: UUID, data: MediaAction):
    with connect() as db:
        lock_policy(db)
        actor = current_actor(db, request, site_id, ("owner",))
        release = get_release(db, site_id, gallery_id, release_id, lock=True)
        return change_media_job(db, release, actor, job_id, data)


@router.get(RELEASE+"/media/{item_id}/{role}")
@router.head(RELEASE+"/media/{item_id}/{role}")
def inspect_media(request: Request, site_id: UUID, gallery_id: UUID, release_id: UUID, item_id: UUID,
                  role: Literal["thumbnail","display","full"]):
    with connect() as db:
        current_actor(db,request,site_id)
        release=get_release(db,site_id,gallery_id,release_id)
        manifest=frozen_manifest(release)
        item=next((i for i in manifest.items if i.id==item_id),None)
        if not item:
            raise HTTPException(404,"照片不存在")
        blob=media_part(db,site_id,gallery_id,release_id,getattr(item.renditions,role))
    return stream_file(blob,request.method)


def pending_for_actor(db,request,site_id,gallery_id,release_id,digest):
    lock_policy(db)
    actor=current_actor(db,request,site_id,("owner","reviewer"))
    row=get_release(db,site_id,gallery_id,release_id,lock=True)
    if row["author_id"]==actor["id"]:
        raise HTTPException(403,"提交者不能审核自己的版本")
    if row["state"]!="pending_review" or row["manifest_sha256"]!=digest:
        raise HTTPException(409,"版本或清单已变化")
    if db.execute("""SELECT 1 FROM release_withdrawal WHERE
        (site_id,gallery_id,release_id)=(%s,%s,%s)""",(site_id,gallery_id,release_id)).fetchone():
        raise HTTPException(409,"版本已撤回")
    return actor,row


@router.put(RELEASE+"/items/review")
def mark_items(request: Request, site_id: UUID, gallery_id: UUID, release_id: UUID, data: ReviewItems):
    with connect() as db:
        actor,release=pending_for_actor(db,request,site_id,gallery_id,release_id,data.manifestSha256)
        ids=set(data.itemIds)
        if not ids.issubset({i.id for i in frozen_manifest(release).items}):
            raise HTTPException(404,"选中的照片不属于此版本")
        with db.cursor() as cursor:
            cursor.executemany("""INSERT INTO item_review
                (site_id,gallery_id,release_id,item_id,actor_id,decision,reason)
                VALUES (%s,%s,%s,%s,%s,%s,%s)
                ON CONFLICT(site_id,gallery_id,release_id,item_id,actor_id) DO UPDATE SET
                 decision=excluded.decision,reason=excluded.reason,recorded_at=now()
                """,[(site_id,gallery_id,release_id,item_id,actor["id"],
                      data.decision,data.reason.strip()) for item_id in ids])
        for item_id in ids:
            audit(db,site_id,actor["id"],"review.item."+data.decision,item_id)
        return {"count":len(ids)}


@router.post(RELEASE+"/review/finalize")
def finalize_review(request: Request, site_id: UUID, gallery_id: UUID, release_id: UUID, data: FinalReview):
    with connect() as db:
        actor,row=pending_for_actor(db,request,site_id,gallery_id,release_id,data.manifestSha256)
        reviewed=db.execute("""SELECT decision,reason FROM item_review
            WHERE (site_id,gallery_id,release_id,actor_id)=(%s,%s,%s,%s)
            ORDER BY item_id""",(site_id,gallery_id,release_id,actor["id"])).fetchall()
        if len(reviewed)!=len(frozen_manifest(row).items):
            raise HTTPException(409,"请先逐张或批量完成照片审核")
        rejects=[i["reason"] for i in reviewed if i["decision"]=="reject"]
        return apply_review(db,site_id,gallery_id,release_id,actor["id"],
            ReviewRequest(decision="reject" if rejects else "approve",manifestSha256=data.manifestSha256,
                          reason="；".join(dict.fromkeys(rejects))[:1000]))


@router.post("/publications")
def publish(request: Request, site_id: UUID, gallery_id: UUID, data: PublicationRequest):
    roles=("owner",) if data.action=="unpublish" else ("owner","publisher")
    with connect() as db:
        lock_policy(db)
        actor=current_actor(db,request,site_id,roles)
        return apply_publication(db,site_id,gallery_id,actor["id"],data)


@router.post(RELEASE+"/withdraw")
def withdraw(request: Request, site_id: UUID, gallery_id: UUID, release_id: UUID, data: Withdrawal):
    if not data.reason.strip():
        raise HTTPException(422,"请输入撤回原因")
    with connect() as db:
        lock_policy(db,exclusive=True)
        actor=current_actor(db,request,site_id,("owner",))
        get_release(db,site_id,gallery_id,release_id,lock=True)
        affected=db.execute("""WITH RECURSIVE affected(gallery_id,release_id) AS (
            VALUES (%s::uuid,%s::uuid)
            UNION SELECT o.gallery_id,o.release_id FROM release_origin o JOIN affected a
                ON (o.source_gallery_id,o.source_release_id)=(a.gallery_id,a.release_id)
                WHERE o.site_id=%s
          ) SELECT * FROM affected ORDER BY gallery_id,release_id""",(gallery_id,release_id,site_id)).fetchall()
        for item in affected:
            target_id,target_release=item["gallery_id"],item["release_id"]
            gallery=get_gallery(db,site_id,target_id,lock=True)
            inserted=db.execute("""INSERT INTO release_withdrawal(site_id,gallery_id,release_id,actor_id,reason)
                VALUES (%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING""",
                (site_id,target_id,target_release,actor["id"],data.reason.strip())).rowcount
            if inserted:
                if gallery["current_release_id"]==target_release:
                    apply_publication(db,site_id,target_id,actor["id"],PublicationRequest(
                        action="unpublish",operationId=uuid4(),expectedRevision=gallery["revision"]))
                audit(db,site_id,actor["id"],"release.withdrawn",target_release)
        return {"withdrawn":True}


@router.put(RELEASE+"/items/{item_id}/label")
def set_label(request: Request, site_id: UUID, gallery_id: UUID, release_id: UUID, item_id: UUID,
              data: PhotoLabel):
    name=data.name.strip()
    if not name or "/" in name or "\\" in name or any(ord(c)<32 for c in name):
        raise HTTPException(422,"请输入不含路径的照片名称")
    with connect() as db:
        actor=current_actor(db,request,site_id,("owner",))
        if not db.execute("""SELECT 1 FROM release_item
            WHERE (site_id,gallery_id,release_id,id)=(%s,%s,%s,%s)""",
            (site_id,gallery_id,release_id,item_id)).fetchone():
            raise HTTPException(404,"照片不存在")
        db.execute("""INSERT INTO admin_photo_label VALUES (%s,%s,%s,%s,%s)
            ON CONFLICT(site_id,gallery_id,release_id,item_id) DO UPDATE SET name=excluded.name""",
            (site_id,gallery_id,release_id,item_id,name))
        audit(db,site_id,actor["id"],"photo.label",item_id)
        return {"name":name}


@router.get("/photos")
def photos(request: Request, site_id: UUID, gallery_id: UUID,
           q: str = Query("",max_length=180), oldest: bool = False, offset: int = Query(0,ge=0,le=100000)):
    order="ASC" if oldest else "DESC"
    with connect() as db:
        current_actor(db,request,site_id)
        get_gallery(db,site_id,gallery_id)
        return db.execute(f"""SELECT i.id,i.release_id,i.position,r.created_at,r.state,
          COALESCE(d.audience,convert_from(r.manifest_bytes,'UTF8')::jsonb->>'audience',r.audience_at_creation,'friends') AS audience,
          COALESCE(l.name,NULLIF(meta.item->>'caption',''),left(i.id::text,8)||'.jpg') AS name,
          (u.verified IS TRUE AND w.release_id IS NULL AND x.sha256 IS NULL) AS available
          FROM release_item i JOIN release r ON (r.site_id,r.gallery_id,r.id)=(i.site_id,i.gallery_id,i.release_id)
          JOIN gallery g ON (g.site_id,g.id)=(i.site_id,i.gallery_id)
          LEFT JOIN desktop_release d ON (d.site_id,d.gallery_id,d.release_id)=(i.site_id,i.gallery_id,i.release_id)
          LEFT JOIN release_withdrawal w ON (w.site_id,w.gallery_id,w.release_id)=(i.site_id,i.gallery_id,i.release_id)
          LEFT JOIN admin_photo_label l ON (l.site_id,l.gallery_id,l.release_id,l.item_id)=
            (i.site_id,i.gallery_id,i.release_id,i.id)
          LEFT JOIN object_upload u ON (u.site_id,u.gallery_id,u.release_id,u.sha256)=
            (i.site_id,i.gallery_id,i.release_id,i.display_sha256)
          LEFT JOIN withdrawn_object x ON (x.site_id,x.gallery_id,x.release_id,x.sha256)=
            (i.site_id,i.gallery_id,i.release_id,i.display_sha256)
          JOIN LATERAL jsonb_array_elements(convert_from(r.manifest_bytes,'UTF8')::jsonb->'items') meta(item)
             ON meta.item->>'id'=i.id::text
          WHERE i.site_id=%s AND i.gallery_id=%s AND
           strpos(lower(COALESCE(l.name,NULLIF(meta.item->>'caption',''),left(i.id::text,8)||'.jpg')),lower(%s))>0
          ORDER BY r.created_at {order},i.release_id,i.position LIMIT 60 OFFSET %s""",
          (site_id,gallery_id,q,offset)).fetchall()
