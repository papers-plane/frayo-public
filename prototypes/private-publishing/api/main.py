import asyncio
from contextlib import asynccontextmanager
import logging
import os
from uuid import UUID, uuid4

from botocore.exceptions import BotoCoreError, ClientError
from fastapi import FastAPI, Header, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.responses import FileResponse, JSONResponse
from psycopg import Error as DatabaseError

from api.creative import reader_dir
from api.control import authorize, check_upload_device, release_status, upload_actor
from api.devices import router as device_router
from api.admin_auth import router as session_router
from api.admin import router as management_router
from api.admin_releases import router as admin_release_router
from api.admin_drafts import router as admin_draft_router
from fastapi.staticfiles import StaticFiles
from pathlib import Path
from api.db import connect
from api.platform_admin import router as platform_router
from api.diagnostics import router as diagnostic_router
from api.operations import router as operations_router
from api.onboarding import router as onboarding_router
from api.deployment import mode
from api.access import router as access_router
from api.editorial import router as editorial_router
from api.media import router as media_router
from api.media_profiles import DEFAULT_MEDIA_PROFILE_HASH
from api.media_job_routes import router as media_job_router
from api.visitor import router as visitor_router
from api.gallery_theme import router as gallery_theme_router
from api.publication_themes import capture_theme, router as publication_theme_router
from api.policy import allowed_sources, lock_policy
from api.uploads import cancel_router, reap_uploads, router as upload_router
from api.withdrawal import router as withdrawal_router, sweep_withdrawals
from api.storage import PART_BYTES, InvalidObject
from api.manifest import (
    MAX_ITEMS,
    MAX_MANIFEST_BYTES,
    MAX_PART_BYTES,
    MAX_PIXELS,
    Manifest,
    parse_manifest,
)

GALLERY = "/api/v1/sites/{site_id}/galleries/{gallery_id}"


@asynccontextmanager
async def lifespan(app):
    # Never serve an existing installation in the other mode after an env mistake.
    with connect() as db:
        if mode() == "hosted":
            conflict = db.execute("SELECT 1 FROM desktop_owner LIMIT 1").fetchone()
        else:
            conflict = db.execute("SELECT 1 FROM platform_admin UNION ALL SELECT 1 FROM hosted_user LIMIT 1").fetchone()
        if conflict:
            raise RuntimeError("FRAYO_MODE does not match the installation")
    if not os.environ.get("FRAYO_PROTO_S3_ENDPOINT"):
        yield
        return
    async def sweep():
        while True:
            try:
                await run_in_threadpool(reap_uploads)
            except (DatabaseError, BotoCoreError, ClientError, InvalidObject):
                logging.getLogger(__name__).warning("Object cleanup will be retried")
            try:
                for _ in range(4):
                    if not await run_in_threadpool(sweep_withdrawals):
                        break
            except DatabaseError:
                logging.getLogger(__name__).warning("Privacy cleanup will be retried")
            await asyncio.sleep(30)

    task = asyncio.create_task(sweep())
    try:
        yield
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


app = FastAPI(title="FRAYO private publishing prototype", lifespan=lifespan)


app.include_router(operations_router)
app.include_router(diagnostic_router)
app.include_router(onboarding_router)
app.include_router(platform_router)
app.include_router(device_router)


@app.exception_handler(RequestValidationError)
async def validation_error(request, error):
    if request.url.path.startswith(("/api/v1/admin/", "/api/v1/visitor/")) or (
        request.url.path in ("/api/v1/desktop/devices", "/api/v1/desktop/register") and request.method == "POST"
    ):
        return JSONResponse({"detail": "请求字段无效"}, status_code=422)
    return await request_validation_exception_handler(request, error)

@app.middleware("http")
async def no_store(request, call_next):
    response = await call_next(request)
    if (mode() == "hosted" and response.status_code >= 400
            and request.method in ("PUT", "POST") and request.url.path.startswith("/api/v1/sites/")
            and ("/uploads/" in request.url.path or request.url.path.endswith("/releases"))):
        from api.quota import count_failure
        try:
            await run_in_threadpool(count_failure, response.status_code)
        except DatabaseError:
            logging.getLogger(__name__).warning("Upload counter unavailable")
    response.headers.setdefault("Cache-Control", (
        "public, max-age=31536000, immutable"
        if request.url.path.startswith("/gallery/assets/") and response.status_code == 200
        else "private, no-store"
    ))
    if request.url.path.startswith(("/admin", "/api/v1/admin", "/gallery", "/api/v1/visitor")):
        response.headers["Content-Security-Policy"] = (
            "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; "
            "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
        )
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
    return response


@app.exception_handler(ClientError)
@app.exception_handler(BotoCoreError)
async def storage_unavailable(request, error):
    return JSONResponse({"detail": "Object storage temporarily unavailable"}, status_code=503)


@app.get("/api/v1/ready")
def ready():
    from api.storage import storage_client
    try:
        with connect() as db:
            db.execute("SELECT 1 FROM hosted_user LIMIT 1")
        client,bucket = storage_client()
        client.head_bucket(Bucket=bucket)
    except (DatabaseError, BotoCoreError, ClientError, KeyError, ValueError):
        raise HTTPException(503, "服务未就绪") from None
    return {"ready":True}


@app.get("/api/v1/capabilities")
def capabilities():
    return {
        "mode": mode(),
        "diagnostics": 2 if mode() == "hosted" else None,
        "serverVersion": "0.1.0",
        "desktopPairing": 1, "apiMajor": 1,
        "manifestVersions": [1, 2, 3, 4, 5] if reader_dir() else [1, 2, 3, 4],
        "creativeSiteVersion": 1 if reader_dir() else None,
        "desktopUpload": 2 if os.environ.get("FRAYO_PROTO_S3_ENDPOINT") else None,
        "renditionProfiles": ["jpeg-display"],
        "maxManifestBytes": MAX_MANIFEST_BYTES,
        "maxPartBytes": MAX_PART_BYTES,
        "maxItems": MAX_ITEMS,
        "maxPixels": MAX_PIXELS,
        "upload": {"kind": "server-multipart-v1", "partBytes": PART_BYTES},
    }


@app.get("/api/v1/sites/{site_id}/galleries")
def list_galleries(site_id: UUID, authorization: str = Header(default="")):
    with connect() as connection:
        authorize(connection, authorization, site_id)
        return connection.execute(
            "SELECT id, slug, revision FROM gallery WHERE site_id = %s ORDER BY slug", (site_id,)
        ).fetchall()


@app.get(GALLERY + "/libraries")
def list_libraries(site_id: UUID, gallery_id: UUID, authorization: str = Header(default="")):
    with connect() as connection:
        account_id = authorize(connection, authorization, site_id)
        if not connection.execute(
            "SELECT 1 FROM gallery WHERE site_id = %s AND id = %s", (site_id, gallery_id)
        ).fetchone():
            raise HTTPException(404, "Gallery not found")
        return connection.execute(
            """SELECT gl.library_id AS id
               FROM gallery_library gl JOIN library_binding lb
               ON gl.site_id = lb.site_id AND gl.library_id = lb.id
               WHERE gl.site_id = %s AND gl.gallery_id = %s AND gl.active AND lb.owner_id = %s
               ORDER BY gl.library_id""",
            (site_id, gallery_id, account_id),
        ).fetchall()


@app.get(GALLERY + "/releases/{release_id}")
def get_release(
    site_id: UUID, gallery_id: UUID, release_id: UUID, authorization: str = Header(default="")
):
    with connect() as connection:
        lock_policy(connection)
        account_id, device = upload_actor(connection, authorization, site_id)
        row = connection.execute(
            """SELECT r.id, r.site_id, r.gallery_id, r.manifest_sha256, r.state, r.media_profile_hash,
                   EXISTS (SELECT 1 FROM release_withdrawal w
                       WHERE (w.site_id, w.gallery_id, w.release_id) = (r.site_id, r.gallery_id, r.id)) AS withdrawn,
                   (g.active AND s.active AND g.current_release_id IS NOT DISTINCT FROM r.id) AS currently_published
               FROM release r JOIN gallery g ON (g.site_id, g.id) = (r.site_id, r.gallery_id)
               JOIN site s ON s.id = r.site_id
               WHERE (r.site_id, r.gallery_id, r.id, r.author_id) = (%s, %s, %s, %s)""",
            (site_id, gallery_id, release_id, account_id),
        ).fetchone()
        if not row:
            raise HTTPException(404, "Release not found")
        check_upload_device(connection, row, device)
        result = release_status(connection, row, include_media=not row["withdrawn"])
        if device:
            result.update(currentlyPublished=row["currently_published"] and not row["withdrawn"],
                          withdrawn=row["withdrawn"])
        return result


def save_release(
    site_id: UUID, gallery_id: UUID, authorization: str, raw: bytes, supplied_digest: str
):
    with connect() as connection:
        lock_policy(connection)
        account_id, device = upload_actor(connection, authorization, site_id)
        try:
            manifest, digest = parse_manifest(raw, supplied_digest)
        except (ValueError, RecursionError):
            raise HTTPException(422, "Invalid manifest or digest") from None
        if manifest.creative and not reader_dir():
            raise HTTPException(409, "Creative Site v1 reader unavailable")
        if (manifest.schemaVersion >= 2) != bool(device):
            raise HTTPException(403, "Manifest version is not authorized for this device")
        if (manifest.siteId, manifest.galleryId) != (site_id, gallery_id):
            raise HTTPException(422, "Manifest target differs from request target")

        site = connection.execute(
            "SELECT upload_budget_bytes FROM site WHERE id = %s FOR UPDATE", (site_id,)
        ).fetchone()
        gallery = connection.execute(
            "SELECT revision,audience,active FROM gallery WHERE site_id = %s AND id = %s FOR UPDATE",
            (site_id, gallery_id),
        ).fetchone()
        if not gallery or not gallery["active"] or not connection.execute(
            "SELECT active FROM site WHERE id=%s",(site_id,)).fetchone()["active"]:
            raise HTTPException(404, "Gallery not found")
        prior = connection.execute(
            "SELECT * FROM release WHERE site_id = %s AND author_id = %s AND client_release_id = %s",
            (site_id, account_id, manifest.clientReleaseId),
        ).fetchone()
        if prior:
            check_upload_device(connection, prior, device)
            if prior["gallery_id"] != gallery_id or prior["manifest_bytes"] != raw:
                raise HTTPException(409, "Client release ID already used with a different manifest")
            return 200, release_status(connection, prior)
        if device and connection.execute(
            """SELECT 1 FROM desktop_cancel_intent
               WHERE (site_id,gallery_id,account_id,device_id,client_release_id)=(%s,%s,%s,%s,%s)""",
            (site_id, gallery_id, account_id, device, manifest.clientReleaseId),
        ).fetchone():
            raise HTTPException(409, "This upload was cancelled")

        if gallery["revision"] != manifest.expectedGalleryRevision:
            raise HTTPException(409, "Gallery revision changed")

        if device and gallery["audience"] != manifest.audience:
            raise HTTPException(409, "Confirm the current gallery audience")
        source_ids = sorted({item.libraryBindingId for item in manifest.items})
        if set(source_ids) != allowed_sources(connection, site_id, gallery_id, account_id, source_ids):
            raise HTTPException(422, "One or more library bindings are unavailable")

        reserved = connection.execute(
            """SELECT COALESCE(sum(reserved_bytes), 0) AS total FROM release
               WHERE site_id = %s AND state IN ('uploading', 'pending_review', 'approved', 'rejected')""",
            (site_id,),
        ).fetchone()["total"]
        total_bytes = sum(part.bytes for part in manifest.parts)
        if reserved + total_bytes > site["upload_budget_bytes"]:
            raise HTTPException(409, "Site upload budget exceeded")
        row = insert_release(connection, manifest, account_id, source_ids, raw, digest, total_bytes)
        if device:
            connection.execute("""INSERT INTO desktop_release
                (site_id,gallery_id,release_id,device_id,audience,photo_count) VALUES (%s,%s,%s,%s,%s,%s)""",
                (site_id,gallery_id,row["id"],device,manifest.audience,len(manifest.items)))
        return 201, release_status(connection, row)


def insert_release(
    connection, manifest: Manifest, account_id: UUID, source_ids: list[UUID],
    raw: bytes, digest: str, total_bytes: int,
):
    from api.quota import enforce
    enforce(connection, account_id, manifest)
    scope = (manifest.siteId, manifest.galleryId, uuid4())
    row = connection.execute(
        """INSERT INTO release
           (site_id, gallery_id, id, author_id, client_release_id,
            expected_revision, manifest_bytes, manifest_sha256, reserved_bytes, media_profile_hash, audience_at_creation)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                   (SELECT audience FROM gallery WHERE site_id=%s AND id=%s))
           RETURNING site_id, gallery_id, id, manifest_sha256, state""",
        (*scope, account_id, manifest.clientReleaseId, manifest.expectedGalleryRevision,
         raw, digest, total_bytes, DEFAULT_MEDIA_PROFILE_HASH if manifest.schemaVersion >= 2 else None,
         manifest.siteId, manifest.galleryId),
    ).fetchone()
    with connection.cursor() as cursor:
        cursor.executemany(
            "INSERT INTO release_library VALUES (%s, %s, %s, %s)",
            [(*scope, library_id) for library_id in source_ids],
        )
        cursor.executemany(
            "INSERT INTO release_part VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
            [(*scope, part.sha256, part.bytes, part.mime, part.width, part.height)
             for part in manifest.parts],
        )
        cursor.executemany(
            "INSERT INTO release_item VALUES (%s, %s, %s, %s, %s, %s, %s)",
            [(*scope, item.id, item.libraryBindingId, position, item.renditions.display)
             for position, item in enumerate(manifest.items)],
        )
    if manifest.page:
        capture_theme(connection, *scope)
    return row


@app.post(GALLERY + "/releases", status_code=201)
async def create_release(
    site_id: UUID,
    gallery_id: UUID,
    request: Request,
    response: Response,
    authorization: str = Header(default=""),
    x_manifest_sha256: str = Header(default=""),
):
    if request.headers.get("content-type", "").partition(";")[0].strip() != "application/json":
        raise HTTPException(415, "Expected application/json")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_MANIFEST_BYTES:
            raise HTTPException(413, "Manifest exceeds the byte limit")
        body.extend(chunk)
    status, result = await run_in_threadpool(
        save_release, site_id, gallery_id, authorization, bytes(body), x_manifest_sha256
    )
    response.status_code = status
    return result


app.include_router(upload_router)
app.include_router(editorial_router)
app.include_router(access_router)
app.include_router(media_router)
app.include_router(media_job_router)
app.include_router(visitor_router)
app.include_router(gallery_theme_router)
app.include_router(publication_theme_router)
app.include_router(cancel_router)
app.include_router(withdrawal_router)
app.include_router(session_router)
app.include_router(management_router)
app.include_router(admin_release_router)
app.include_router(admin_draft_router)
gallery_dist = Path(__file__).resolve().parents[1] / "visitor-web" / "dist"


if (gallery_dist / "assets").is_dir():
    app.mount("/gallery/assets", StaticFiles(directory=gallery_dist / "assets"), name="gallery-assets")


@app.get("/gallery", include_in_schema=False)
@app.get("/gallery/{page:path}", include_in_schema=False)
def gallery_shell(page: str = ""):
    if not (gallery_dist / "index.html").is_file():
        raise HTTPException(404, "Gallery build unavailable")
    return FileResponse(gallery_dist / "index.html")


if mode() == "hosted":
    app.mount("/admin/hosted", StaticFiles(directory=Path(__file__).resolve().parents[1]/"hosted-web", html=True))
app.mount("/admin", StaticFiles(directory=Path(__file__).resolve().parents[1]/"admin-web",html=True),name="admin-web")
