from threading import BoundedSemaphore
from uuid import UUID

from botocore.exceptions import ClientError
from fastapi import APIRouter, Header, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from starlette.background import BackgroundTask

from api.admin_auth import current_actor
from api.control import authorize, principal
from api.db import connect
from api.editorial import GALLERY, get_gallery, get_release
from api.policy import frozen_manifest
from api.storage import CHUNK_BYTES, missing, storage_client

router = APIRouter(prefix=GALLERY)
STREAM_SLOTS = BoundedSemaphore(4)


def current_gallery(connection, site_id, gallery_id, authorization, request, *, read_actor=current_actor):
    gallery = get_gallery(connection, site_id, gallery_id)
    if gallery["audience"] == "private" or not gallery["active"] or not connection.execute("SELECT active FROM site WHERE id=%s",
                                                       (site_id,)).fetchone()["active"]:
        raise HTTPException(404, "Gallery not found")
    if gallery["audience"] == "friends":
        try:
            account_id = (principal(connection, authorization, site_id)["account_id"]
                          if authorization else read_actor(connection, request)["id"])
        except HTTPException:
            raise HTTPException(404, "Gallery not found") from None
        permitted = connection.execute(
            "SELECT 1 FROM friend_grant WHERE site_id = %s AND account_id = %s AND revoked_at IS NULL",
            (site_id, account_id),
        ).fetchone()
        if not permitted:
            raise HTTPException(404, "Gallery not found")
    if gallery["current_release_id"] is None or connection.execute("""
        SELECT 1 FROM release_withdrawal WHERE (site_id,gallery_id,release_id)=(%s,%s,%s)
        """,(site_id,gallery_id,gallery["current_release_id"])).fetchone():
        raise HTTPException(404, "Gallery not found")
    return gallery


def visible_items(connection, release, media_prefix):
    denied = denied_digests(connection, release)
    manifest = frozen_manifest(release)
    return [
        {"id": item.id, "caption": item.caption, "tags": item.tags,
         "image": f"{media_prefix}/{item.id}"}
        for item in manifest.items if item.renditions.display not in denied
    ]


def denied_digests(connection, release):
    return {row["sha256"] for row in connection.execute(
        "SELECT sha256 FROM withdrawn_object WHERE site_id = %s AND gallery_id = %s AND release_id = %s",
        (release["site_id"], release["gallery_id"], release["id"]),
    )}


@router.get("/view")
def gallery_view(site_id: UUID, gallery_id: UUID, request: Request, authorization: str = Header(default="")):
    with connect() as connection:
        gallery = current_gallery(connection, site_id, gallery_id, authorization, request)
        release = get_release(connection, site_id, gallery_id, gallery["current_release_id"])
        prefix = GALLERY.format(site_id=site_id, gallery_id=gallery_id)
        return {"revision": gallery["revision"], "audience": gallery["audience"],
                "items": visible_items(connection, release, f"{prefix}/media/{gallery['revision']}")}


def preview_release(connection, site_id, gallery_id, release_id, authorization):
    authorize(connection, authorization, site_id, ("owner", "reviewer", "publisher"))
    release = get_release(connection, site_id, gallery_id, release_id)
    if release["state"] not in {"pending_review", "approved"} or connection.execute(
        "SELECT 1 FROM release_withdrawal WHERE (site_id,gallery_id,release_id)=(%s,%s,%s)",
        (site_id,gallery_id,release_id)).fetchone():
        raise HTTPException(404, "Preview unavailable")
    return release


@router.get("/releases/{release_id}/preview")
def review_preview(
    site_id: UUID, gallery_id: UUID, release_id: UUID, authorization: str = Header(default=""),
):
    with connect() as connection:
        release = preview_release(connection, site_id, gallery_id, release_id, authorization)
        prefix = GALLERY.format(site_id=site_id, gallery_id=gallery_id)
        return {"manifestSha256": release["manifest_sha256"],
                "items": visible_items(connection, release, f"{prefix}/releases/{release_id}/preview/media")}


def media_object(connection, release, item_id):
    return connection.execute(
        """SELECT u.object_key, u.verified_etag, p.byte_count, p.mime FROM release_item i
           JOIN object_upload u ON (u.site_id, u.gallery_id, u.release_id, u.sha256) =
                                    (i.site_id, i.gallery_id, i.release_id, i.display_sha256)
           JOIN release_part p ON (p.site_id, p.gallery_id, p.release_id, p.sha256) =
                                    (u.site_id, u.gallery_id, u.release_id, u.sha256)
           LEFT JOIN withdrawn_object w ON (w.site_id, w.gallery_id, w.release_id, w.sha256) =
                                            (u.site_id, u.gallery_id, u.release_id, u.sha256)
           WHERE (i.site_id, i.gallery_id, i.release_id, i.id) = (%s, %s, %s, %s)
           AND u.verified AND w.sha256 IS NULL""",
        (release["site_id"], release["gallery_id"], release["id"], item_id),
    ).fetchone()


def stream_file(item, method, *, open_storage=storage_client):
    if not item:
        raise HTTPException(404, "Media not found")
    if not STREAM_SLOTS.acquire(blocking=False):
        raise HTTPException(429, "Media delivery busy", headers={"Retry-After": "2"})
    try:
        client, bucket = open_storage()
        operation = client.head_object if method == "HEAD" else client.get_object
        response = operation(Bucket=bucket, Key=item["object_key"], IfMatch=item["verified_etag"])
    except ClientError as error:
        STREAM_SLOTS.release()
        if missing(error) or error.response["ResponseMetadata"]["HTTPStatusCode"] == 412:
            raise HTTPException(404, "Media not found") from None
        raise
    except BaseException:
        STREAM_SLOTS.release()
        raise
    body = response.get("Body")
    if response["ContentLength"] != item["byte_count"]:
        if body:
            body.close()
        STREAM_SLOTS.release()
        raise HTTPException(404, "Media not found")
    headers = {"Content-Length": str(item["byte_count"]), "X-Content-Type-Options": "nosniff"}
    if method == "HEAD":
        STREAM_SLOTS.release()
        return Response(headers=headers, media_type=item["mime"])

    def close():
        nonlocal body
        if body is not None:
            try:
                body.close()
            finally:
                body = None
                STREAM_SLOTS.release()

    async def contents():
        try:
            while chunk := await run_in_threadpool(body.read, CHUNK_BYTES):
                yield chunk
        finally:
            close()

    return StreamingResponse(contents(), media_type=item["mime"], headers=headers,
                             background=BackgroundTask(close))


@router.get("/media/{revision}/{item_id}")
@router.head("/media/{revision}/{item_id}")
def gallery_media(
    site_id: UUID, gallery_id: UUID, revision: int, item_id: UUID, request: Request,
    authorization: str = Header(default=""),
):
    with connect() as connection:
        gallery = current_gallery(connection, site_id, gallery_id, authorization, request)
        if gallery["revision"] != revision:
            raise HTTPException(404, "Media not found")
        release = get_release(connection, site_id, gallery_id, gallery["current_release_id"])
        item = media_object(connection, release, item_id)
    return stream_file(item, request.method)


@router.get("/releases/{release_id}/preview/media/{item_id}")
@router.head("/releases/{release_id}/preview/media/{item_id}")
def preview_media(
    site_id: UUID, gallery_id: UUID, release_id: UUID, item_id: UUID, request: Request,
    authorization: str = Header(default=""),
):
    with connect() as connection:
        release = preview_release(connection, site_id, gallery_id, release_id, authorization)
        item = media_object(connection, release, item_id)
    return stream_file(item, request.method)
