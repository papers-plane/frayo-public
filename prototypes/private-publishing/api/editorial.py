from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from api.control import authorize
from api.db import connect
from api.manifest import Digest
from api.publication_media import media_processing_status
from api.publication_themes import seal_theme
from api.policy import (
    audit, frozen_manifest, lock_policy, release_objects, validate_part_declarations, validate_sources,
)
from api.storage import head, storage_client

GALLERY = "/api/v1/sites/{site_id}/galleries/{gallery_id}"
router = APIRouter(prefix=GALLERY)


class ReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["approve", "reject"]
    manifestSha256: Digest
    reason: str = Field(default="", max_length=1000)


class PublicationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["publish", "rollback", "unpublish"]
    operationId: UUID
    expectedRevision: int = Field(ge=0, lt=2**63 - 1, strict=True)
    releaseId: UUID | None = None

    @model_validator(mode="after")
    def require_target(self):
        if (self.releaseId is None) != (self.action == "unpublish"):
            raise ValueError("Only unpublish omits the release ID")
        return self


def get_gallery(connection, site_id, gallery_id, *, lock=False):
    statement = "SELECT * FROM gallery WHERE site_id = %s AND id = %s"
    if lock:
        statement += " FOR UPDATE"
    gallery = connection.execute(statement, (site_id, gallery_id)).fetchone()
    if not gallery:
        raise HTTPException(404, "Gallery not found")
    return gallery


def get_release(connection, site_id, gallery_id, release_id, *, lock=False):
    statement = "SELECT * FROM release WHERE site_id = %s AND gallery_id = %s AND id = %s"
    if lock:
        statement += " FOR UPDATE"
    release = connection.execute(statement, (site_id, gallery_id, release_id)).fetchone()
    if not release:
        raise HTTPException(404, "Release not found")
    return release


def check_reviewable(connection, release, *, check_storage=False):
    if connection.execute("""SELECT 1 FROM release_withdrawal
        WHERE (site_id,gallery_id,release_id)=(%s,%s,%s)""",
        (release["site_id"],release["gallery_id"],release["id"])).fetchone():
        raise HTTPException(409, "Release has been withdrawn")
    manifest = frozen_manifest(release)
    validate_sources(connection, release, manifest)
    objects = release_objects(connection, release)
    validate_part_declarations(objects, manifest)
    if not all(item["verified_etag"] for item in objects):
        raise HTTPException(409, "Release has unverified objects")
    if check_storage:
        client, bucket = storage_client()
        for item in objects:
            stored = head(client, bucket, item["object_key"])
            if (stored is None or stored["ETag"] != item["verified_etag"]
                    or stored["ContentLength"] != item["byte_count"]):
                raise HTTPException(409, "A verified object is missing or changed")


@router.get("/releases")
def pending_reviews(site_id: UUID, gallery_id: UUID, authorization: str = Header(default="")):
    with connect() as connection:
        authorize(connection, authorization, site_id, ("owner", "reviewer"))
        get_gallery(connection, site_id, gallery_id)
        return connection.execute(
            """SELECT id, manifest_sha256 FROM release
               WHERE site_id = %s AND gallery_id = %s AND state = 'pending_review'
               ORDER BY id LIMIT 100""",
            (site_id, gallery_id),
        ).fetchall()


@router.post("/releases/{release_id}/reviews", status_code=201)
def review_release(
    site_id: UUID, gallery_id: UUID, release_id: UUID, request: ReviewRequest,
    authorization: str = Header(default=""),
):
    with connect() as connection:
        lock_policy(connection)
        actor = authorize(connection, authorization, site_id, ("owner", "reviewer"))
        return apply_review(connection,site_id,gallery_id,release_id,actor,request)


def apply_review(connection, site_id, gallery_id, release_id, actor, request):
    release = get_release(connection, site_id, gallery_id, release_id, lock=True)
    if release["author_id"] == actor:
        raise HTTPException(403, "A separate reviewer is required")
    if release["state"] != "pending_review" or request.manifestSha256 != release["manifest_sha256"]:
        raise HTTPException(409, "Release or manifest is not eligible for review")
    if request.decision == "approve":
        check_reviewable(connection, release)
    state = "approved" if request.decision == "approve" else "rejected"
    connection.execute(
        """INSERT INTO review (site_id, gallery_id, release_id, reviewer_id, manifest_sha256, decision, reason)
           VALUES (%s, %s, %s, %s, %s, %s, %s)""",
        (site_id, gallery_id, release_id, actor, request.manifestSha256, request.decision, request.reason),
    )
    connection.execute(
        "UPDATE release SET state = %s WHERE site_id = %s AND gallery_id = %s AND id = %s",
        (state, site_id, gallery_id, release_id),
    )
    audit(connection, site_id, actor, "review." + state, release_id)
    return {"id": release_id, "state": state}


def check_publication(connection, gallery, request):
    if request.action != "unpublish" and (not gallery["active"] or not connection.execute(
            "SELECT active FROM site WHERE id=%s", (gallery["site_id"],)).fetchone()["active"]):
        raise HTTPException(409, "Gallery or site is inactive")
    if request.action == "unpublish":
        if gallery["current_release_id"] is None:
            raise HTTPException(409, "Gallery is already unpublished")
        return
    site_id, gallery_id = gallery["site_id"], gallery["id"]
    release = get_release(connection, site_id, gallery_id, request.releaseId)
    review = connection.execute(
        """SELECT 1 FROM review WHERE site_id = %s AND gallery_id = %s AND release_id = %s
           AND manifest_sha256 = %s AND decision = 'approve'""",
        (site_id, gallery_id, request.releaseId, release["manifest_sha256"]),
    ).fetchone()
    if release["state"] != "approved" or not review or gallery["current_release_id"] == request.releaseId:
        raise HTTPException(409, "Release is not eligible for publication")
    published = connection.execute(
        "SELECT 1 FROM publication WHERE site_id = %s AND gallery_id = %s AND to_release_id = %s LIMIT 1",
        (site_id, gallery_id, request.releaseId),
    ).fetchone()
    if request.action == "rollback":
        if not published:
            raise HTTPException(409, "Rollback requires a previously published release")
    elif published or release["expected_revision"] != gallery["revision"]:
        raise HTTPException(409, "Release targets a different gallery revision")
    if request.action == "publish" and not media_processing_status(connection, release, lock=True)["ready"]:
        raise HTTPException(409, "Release media processing is incomplete")
    manifest = frozen_manifest(release)
    # Historic v1 uploads did not record an audience. They are eligible only for Friends.
    audience = manifest.audience or release["audience_at_creation"] or "friends"
    if audience != gallery["audience"]:
        raise HTTPException(409, "Approved release audience differs from the target gallery")
    check_reviewable(connection, release, check_storage=True)


@router.post("/publications")
def change_publication(
    site_id: UUID, gallery_id: UUID, request: PublicationRequest,
    authorization: str = Header(default=""),
):
    with connect() as connection:
        lock_policy(connection)
        roles = ("owner",) if request.action == "unpublish" else ("owner", "publisher")
        actor = authorize(connection, authorization, site_id, roles)
        return apply_publication(connection,site_id,gallery_id,actor,request)


def apply_publication(connection, site_id, gallery_id, actor, request):
    gallery = get_gallery(connection, site_id, gallery_id, lock=True)
    prior = connection.execute(
        "SELECT * FROM publication WHERE site_id = %s AND gallery_id = %s AND operation_id = %s",
        (site_id, gallery_id, request.operationId),
    ).fetchone()
    if prior:
        if (prior["actor_id"], prior["action"], prior["to_release_id"], prior["revision"] - 1) != (
            actor, request.action, request.releaseId, request.expectedRevision,
        ):
            raise HTTPException(409, "Operation ID already used")
        return {"revision": prior["revision"], "releaseId": prior["to_release_id"]}
    if gallery["revision"] != request.expectedRevision:
        raise HTTPException(409, "Gallery revision changed")
    check_publication(connection, gallery, request)
    if request.action == "publish":
        seal_theme(connection, site_id, gallery_id, request.releaseId)
    revision = gallery["revision"] + 1
    connection.execute(
        "UPDATE gallery SET revision = %s, current_release_id = %s WHERE site_id = %s AND id = %s",
        (revision, request.releaseId, site_id, gallery_id),
    )
    connection.execute(
        """INSERT INTO publication (site_id, gallery_id, revision, operation_id, actor_id,
                                    action, from_release_id, to_release_id)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s)""",
        (site_id, gallery_id, revision, request.operationId, actor, request.action,
         gallery["current_release_id"], request.releaseId),
    )
    audit(connection, site_id, actor, "publication." + request.action, gallery_id, request.operationId)
    return {"revision": revision, "releaseId": request.releaseId}
