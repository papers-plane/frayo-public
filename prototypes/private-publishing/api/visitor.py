"""Read-only visitor projections over immutable published Gallery snapshots."""
from api.creative import reader_dir
from fastapi.responses import FileResponse
import re
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from api.admin_auth import Login, current_actor, end_session, require_same_origin, start_session
from api.db import connect
from api.editorial import get_release
from api.gallery_theme import get_theme
from api.media import current_gallery, denied_digests, stream_file
from api.policy import frozen_manifest, lock_policy
from api.publication_themes import visible_theme
from api.storage import visitor_storage_client

PREFIX = "/api/v1/visitor"
COOKIE = "frayo_visitor"
SITE = "/sites/{site_id}"
GALLERY = SITE + "/galleries/{gallery_id}"
Role = Literal["thumbnail", "display", "full"]
ROLES = ("thumbnail", "display", "full")


def browser(request: Request):
    require_same_origin(request, "x-frayo-visitor")


router = APIRouter(prefix=PREFIX, dependencies=[Depends(browser)])


def visitor(db, request):
    return current_actor(db, request, cookie=COOKIE, purpose="visitor")


def account(db, request):
    if not request.cookies.get(COOKIE):
        return None
    try:
        return visitor(db, request)["id"]
    except HTTPException as exc:
        if exc.status_code != 401:
            raise
        return None


@router.post("/session")
def log_in(data: Login, request: Request, response: Response):
    return start_session(data, request, response, cookie=COOKIE, path=PREFIX, purpose="visitor")


@router.get("/session")
def session(request: Request):
    with connect() as db:
        return {"login": visitor(db, request)["login"]}


@router.delete("/session", status_code=204)
def log_out(request: Request):
    return end_session(request, cookie=COOKIE, path=PREFIX, purpose="visitor")


def visible_galleries(db, site_id, actor, limit, after_position=-1, after_id=UUID(int=0)):
    return db.execute("""
        SELECT g.id,g.name,g.slug,g.description,g.audience,g.revision,g.position,
               g.cover_item_id,g.current_release_id
        FROM gallery g JOIN site s ON s.id=g.site_id
        WHERE g.site_id=%s AND s.active AND g.active AND g.current_release_id IS NOT NULL
          AND (g.audience='public' OR (g.audience='friends' AND EXISTS (
               SELECT 1 FROM friend_grant f
               WHERE f.site_id=g.site_id AND f.account_id=%s AND f.revoked_at IS NULL)))
          AND NOT EXISTS (SELECT 1 FROM release_withdrawal w
              WHERE (w.site_id,w.gallery_id,w.release_id)=(g.site_id,g.id,g.current_release_id))
          AND (g.position,g.id)>(%s,%s)
        ORDER BY g.position,g.id LIMIT %s
        """, (site_id, actor, after_position, after_id, limit)).fetchall()


@router.get("/sites")
def list_sites(request: Request):
    with connect() as db:
        actor = account(db, request)
        return db.execute("""
            SELECT s.id,s.name,s.description FROM site s WHERE s.active AND EXISTS (
                SELECT 1 FROM gallery g WHERE g.site_id=s.id AND g.active AND g.current_release_id IS NOT NULL
                  AND (g.audience='public' OR (g.audience='friends' AND EXISTS (
                       SELECT 1 FROM friend_grant f WHERE f.site_id=s.id AND f.account_id=%s AND f.revoked_at IS NULL)))
                  AND NOT EXISTS (SELECT 1 FROM release_withdrawal w
                      WHERE (w.site_id,w.gallery_id,w.release_id)=(g.site_id,g.id,g.current_release_id)))
            ORDER BY s.name,s.id LIMIT 50
            """, (actor,)).fetchall()


@router.get(SITE)
def site_summary(request: Request, site_id: UUID):
    with connect() as db:
        if not visible_galleries(db, site_id, account(db, request), 1):
            raise HTTPException(404, "Gallery unavailable")
        row = db.execute("SELECT id,name,description FROM site WHERE id=%s", (site_id,)).fetchone()
        return {**row, "theme":get_theme(db,site_id), "modules":[]}


def media_root(site_id, gallery_id, revision, item_id):
    return f"{PREFIX}/sites/{site_id}/galleries/{gallery_id}/media/{revision}/{item_id}"


def displayable(manifest, denied):
    return [item for item in manifest.items if item.renditions.display not in denied]


def rendition_views(site_id, gallery, item, parts, denied):
    path = media_root(site_id, gallery["id"], gallery["revision"], item.id)
    return {
        role: {"url":f"{path}/{role}", "width":parts[digest].width, "height":parts[digest].height}
        for role in ROLES
        if (digest := getattr(item.renditions, role)) and digest not in denied
    }


def thumb_hashes(db, site_id, gallery_id, release_id):
    rows = db.execute("""
        SELECT source_sha256, thumb_hash
        FROM media_metadata
        WHERE site_id = %s AND gallery_id = %s AND release_id = %s
          AND thumb_hash IS NOT NULL AND thumb_hash_version = 1
        """, (site_id, gallery_id, release_id)).fetchall()
    return {row["source_sha256"]: row["thumb_hash"] for row in rows}


def thumb_hash_index(db, site_id, release_ids):
    if not release_ids:
        return {}
    rows = db.execute("""
        SELECT gallery_id, release_id, source_sha256, thumb_hash
        FROM media_metadata
        WHERE site_id = %s AND release_id = ANY(%s)
          AND thumb_hash IS NOT NULL AND thumb_hash_version = 1
        """, (site_id, list(release_ids))).fetchall()
    index = {}
    for row in rows:
        index.setdefault((row["gallery_id"], row["release_id"]), {})[row["source_sha256"]] = row["thumb_hash"]
    return index


def cover(site_id, gallery, release, denied, hashes=None):
    manifest = frozen_manifest(release)
    items = displayable(manifest, denied)
    if not items:
        return None
    selected = manifest.page.coverPhotoId if manifest.page else gallery["cover_item_id"]
    item = next((item for item in items if item.id == selected), items[0])
    sources = rendition_views(site_id, gallery, item, {part.sha256:part for part in manifest.parts}, denied)
    result = {"src":sources["display"], "thumbnail":sources.get("thumbnail"), "alt":item.caption}
    if hashes and (thumb_hash := hashes.get(item.renditions.display)):
        result["thumbHash"] = thumb_hash
    return result


def covers(db, site_id, galleries):
    if not galleries:
        return []
    ids = [gallery["current_release_id"] for gallery in galleries]
    releases = {(row["gallery_id"], row["id"]): row for row in db.execute("""
        SELECT id,site_id,gallery_id,manifest_bytes,manifest_sha256,expected_revision
        FROM release WHERE site_id=%s AND id=ANY(%s)
        """, (site_id, ids))}
    withdrawals = {}
    for row in db.execute("""
        SELECT gallery_id,release_id,sha256 FROM withdrawn_object
        WHERE site_id=%s AND release_id=ANY(%s)
        """, (site_id, ids)):
        withdrawals.setdefault((row["gallery_id"], row["release_id"]), set()).add(row["sha256"])
    hashes = thumb_hash_index(db, site_id, ids)
    items = []
    for gallery in galleries:
        key = gallery["id"], gallery["current_release_id"]
        release = releases.get(key)
        if release is None:
            raise HTTPException(404, "Gallery unavailable")
        items.append({**summary(gallery, release), "cover":cover(
            site_id, gallery, release, withdrawals.get(key, set()), hashes.get(key, {}))})
    return items


@router.get(SITE + "/galleries")
def list_galleries(request: Request, site_id: UUID, limit: int = Query(12,ge=1,le=24),
                   after_position: int = Query(-1,ge=-1,le=1000000),
                   after_id: UUID = UUID(int=0)):
    with connect() as db:
        lock_policy(db)
        actor = account(db, request)
        rows = visible_galleries(db, site_id, actor, limit+1, after_position, after_id)
        if not rows and not visible_galleries(db, site_id, actor, 1):
            raise HTTPException(404, "Gallery unavailable")
        items = covers(db, site_id, rows[:limit])
        last = rows[limit-1] if len(rows)>limit else None
        return {"items":items, "next": {"position":last["position"],"id":last["id"]} if last else None}


def summary(row, release):
    result = {field:row[field] for field in ("id","name","slug","description","audience","revision")}
    manifest = frozen_manifest(release)
    if manifest.creative and reader_dir() and manifest.audience == row["audience"]:
        result["creativeVersion"] = 1
    if manifest.page:
        if manifest.audience != row["audience"]:
            raise HTTPException(404, "Gallery unavailable")
        page = manifest.page
        result.update(name=page.title, description=page.description, page=page, versionId=release["id"])
    return result


def authorized(db, site_id, gallery_id, request, revision=None, *, media=False):
    gallery = current_gallery(db, site_id, gallery_id, "", request, read_actor=visitor)
    if revision is not None and gallery["revision"] != revision:
        raise HTTPException(404 if media else 409, "Gallery version changed")
    return gallery


@router.get(GALLERY)
def gallery_summary(request: Request, site_id: UUID, gallery_id: UUID, include_items: bool = False):
    with connect() as db:
        lock_policy(db)
        gallery = authorized(db, site_id, gallery_id, request)
        release = get_release(db, site_id, gallery_id, gallery["current_release_id"])
        result = summary(gallery, release)
        if result.get("page"):
            denied = denied_digests(db, release)
            result["cover"] = cover(
                site_id, gallery, release, denied,
                thumb_hashes(db, site_id, gallery_id, gallery["current_release_id"]))
            theme = visible_theme(db, site_id, gallery_id, release["id"], displayable(frozen_manifest(release), denied))
            if theme is not None:
                result["publicationTheme"] = theme
        if include_items:
            result["firstPage"] = item_page(db, site_id, gallery, offset=0, limit=24)
        return result


def snapshot(db, site_id, gallery):
    release = get_release(db, site_id, gallery["id"], gallery["current_release_id"])
    manifest = frozen_manifest(release)
    denied = denied_digests(db, release)
    return {part.sha256:part for part in manifest.parts}, displayable(manifest, denied), denied


def item_view(site_id, gallery, item, parts, denied, hashes=None):
    result = {"id":item.id,"caption":item.caption,"tags":item.tags,
              "renditions":rendition_views(site_id, gallery, item, parts, denied)}
    if hashes and (thumb_hash := hashes.get(item.renditions.display)):
        result["thumbHash"] = thumb_hash
    return result


def item_page(db, site_id, gallery, offset, limit):
    release = get_release(db, site_id, gallery["id"], gallery["current_release_id"])
    frozen = frozen_manifest(release)
    parts = {part.sha256:part for part in frozen.parts}
    denied = denied_digests(db, release)
    hashes = thumb_hashes(db, site_id, gallery["id"], gallery["current_release_id"])
    items = []
    for n, item in enumerate(frozen.items[offset:offset+limit], offset):
        if item.renditions.display in denied:
            continue
        view = item_view(site_id, gallery, item, parts, denied, hashes)
        if frozen.page:
            view.update(focus=frozen.page.focus[n], wide=frozen.page.wide[n])
        items.append(view)
    return {"revision":gallery["revision"], "items":items,
            "next":offset+limit if offset+limit<len(frozen.items) else None}


@router.get(GALLERY + "/items")
def gallery_items(request: Request, site_id: UUID, gallery_id: UUID, revision: int = Query(ge=0),
                  offset: int = Query(0,ge=0,le=100), limit: int = Query(24,ge=1,le=48)):
    with connect() as db:
        lock_policy(db)
        gallery = authorized(db, site_id, gallery_id, request, revision)
        return item_page(db, site_id, gallery, offset, limit)


@router.get(GALLERY + "/items/{item_id}")
def photo(request: Request, site_id: UUID, gallery_id: UUID, item_id: UUID, revision: int = Query(ge=0)):
    with connect() as db:
        lock_policy(db)
        gallery = authorized(db, site_id, gallery_id, request, revision)
        parts, items, denied = snapshot(db, site_id, gallery)
        hashes = thumb_hashes(db, site_id, gallery["id"], gallery["current_release_id"])
        for position, item in enumerate(items):
            if item.id == item_id:
                return {**item_view(site_id, gallery, item, parts, denied, hashes),
                        "capture":item.approvedCapture.model_dump(mode="json",exclude_none=True)
                            if gallery["show_capture_metadata"] and item.approvedCapture else None,
                        "previous":items[position-1].id if position else None,
                        "next":items[position+1].id if position+1<len(items) else None}
        raise HTTPException(404, "Photo unavailable")


@router.get(GALLERY + "/media/{revision}/{item_id}/{role}")
@router.head(GALLERY + "/media/{revision}/{item_id}/{role}")
def media(request: Request, site_id: UUID, gallery_id: UUID, revision: int, item_id: UUID, role: Role):
    with connect() as db:
        gallery = authorized(db, site_id, gallery_id, request, revision, media=True)
        parts, items, denied = snapshot(db, site_id, gallery)
        item = next((item for item in items if item.id == item_id), None)
        digest = getattr(item.renditions, role) if item else None
        if not digest or digest in denied or digest not in parts:
            raise HTTPException(404, "Photo unavailable")
        blob=db.execute("""
            SELECT o.object_key,o.verified_etag,p.byte_count,p.mime
            FROM object_upload o JOIN release_part p USING(site_id,gallery_id,release_id,sha256)
            WHERE (o.site_id,o.gallery_id,o.release_id,o.sha256)=(%s,%s,%s,%s) AND o.verified
              AND NOT EXISTS (SELECT 1 FROM withdrawn_object w
                WHERE (w.site_id,w.gallery_id,w.release_id,w.sha256)=(o.site_id,o.gallery_id,o.release_id,o.sha256))
              AND NOT EXISTS (SELECT 1 FROM release_withdrawal w
                WHERE (w.site_id,w.gallery_id,w.release_id)=(o.site_id,o.gallery_id,o.release_id))
            """, (site_id,gallery_id,gallery["current_release_id"],digest)).fetchone()
    # Access and withdrawal checks above also apply to conditional requests. A
    # private cache can reuse public bytes only after the server confirms them.
    headers = {}
    if blob and gallery["audience"] == "public":
        etag = f'"{digest}"'
        headers = {"ETag": etag, "Cache-Control": "private, no-cache"}
        conditions = request.headers.get("if-none-match", "").split(",")
        if any(tag.strip().removeprefix("W/") in (etag, "*") for tag in conditions):
            return Response(status_code=304, headers=headers)
    response = stream_file(blob, request.method, open_storage=visitor_storage_client)
    response.headers.update(headers)
    return response

CREATIVE = GALLERY + "/creative/{revision}"


def creative_snapshot(db, request, site_id, gallery_id, revision):
    lock_policy(db)
    gallery = authorized(db, site_id, gallery_id, request, revision, media=True)
    release = get_release(db, site_id, gallery_id, gallery["current_release_id"])
    manifest = frozen_manifest(release)
    if not manifest.creative or manifest.audience != gallery["audience"] or denied_digests(db, release):
        raise HTTPException(404, "Website unavailable")
    return manifest


@router.get(CREATIVE + "/site.json")
def creative_site(request: Request, site_id: UUID, gallery_id: UUID, revision: int):
    if not reader_dir():
        raise HTTPException(404, "Website unavailable")
    with connect() as db:
        manifest = creative_snapshot(db, request, site_id, gallery_id, revision)
        site = manifest.creative.model_dump(mode="json", exclude_none=True)
        parts = {part.sha256: part for part in manifest.parts}
        items = {str(item.id): item for item in manifest.items}
        for medium in site["media"]:
            item = items[medium["id"]]
            part = parts[item.renditions.full]
            medium.update(src=media_root(site_id, gallery_id, revision, item.id)+"/full",
                          width=part.width, height=part.height)
        return site


@router.get(CREATIVE + "/index.html")
def creative_shell(request: Request, site_id: UUID, gallery_id: UUID, revision: int):
    root = reader_dir()
    if not root:
        raise HTTPException(404, "Website unavailable")
    with connect() as db:
        creative_snapshot(db, request, site_id, gallery_id, revision)
    return FileResponse(root/"index.html")


@router.get(CREATIVE + "/assets/{name}")
def creative_asset(name: str, site_id: UUID, gallery_id: UUID, revision: int):
    # Public, operator-built Reader code only. No uploaded HTML, media or arbitrary files.
    root = reader_dir()
    if root and re.fullmatch(r"[A-Za-z0-9_-]{1,128}\.(js|css)", name):
        asset = root/"assets"/name
        if asset.is_file() and asset.resolve().parent == (root/"assets").resolve():
            return FileResponse(asset)
    raise HTTPException(404, "Reader asset unavailable")
