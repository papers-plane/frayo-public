from datetime import datetime, timezone
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict

from api.control import authorize
from api.db import connect
from api.editorial import PublicationRequest, apply_publication, get_gallery
from api.policy import audit, lock_policy

router = APIRouter(prefix="/api/v1/sites/{site_id}")


class AccessModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class AudienceRequest(AccessModel):
    audience: Literal["public", "friends"]


class ExportRequest(AccessModel):
    destinationSiteId: UUID
    destinationAccountId: UUID
    expiresAt: datetime


class ImportRequest(AccessModel):
    grantId: UUID
    localLibraryId: UUID


@router.put("/galleries/{gallery_id}/audience")
def set_audience(
    site_id: UUID, gallery_id: UUID, request: AudienceRequest, authorization: str = Header(default=""),
):
    with connect() as connection:
        lock_policy(connection, exclusive=True)
        actor = authorize(connection, authorization, site_id, ("owner",))
        gallery = get_gallery(connection, site_id, gallery_id, lock=True)
        revision = gallery["revision"]
        if gallery["audience"] != request.audience:
            if request.audience == "public" and gallery["current_release_id"]:
                result=apply_publication(connection,site_id,gallery_id,actor,PublicationRequest(
                    action="unpublish",operationId=uuid4(),expectedRevision=revision))
                revision=result["revision"]
            revision += 1
            connection.execute(
                "UPDATE gallery SET audience = %s, revision = %s WHERE site_id = %s AND id = %s",
                (request.audience, revision, site_id, gallery_id),
            )
            audit(connection, site_id, actor, "audience." + request.audience, gallery_id)
        return {"audience": request.audience, "revision": revision}


@router.put("/friends/{account_id}", status_code=204)
@router.delete("/friends/{account_id}", status_code=204)
def change_friend(site_id: UUID, account_id: UUID, request: Request,
                  authorization: str = Header(default="")):
    with connect() as connection:
        actor = authorize(connection, authorization, site_id, ("owner",))
        if request.method == "PUT":
            member = connection.execute(
                "SELECT 1 FROM site_member WHERE site_id = %s AND account_id = %s",
                (site_id, account_id),
            ).fetchone()
            if not member:
                raise HTTPException(404, "Site member not found")
            changed = connection.execute(
                """INSERT INTO friend_grant AS f (site_id, account_id) VALUES (%s, %s)
                   ON CONFLICT (site_id, account_id) DO UPDATE SET revoked_at = NULL
                   WHERE f.revoked_at IS NOT NULL""",
                (site_id, account_id),
            ).rowcount
            event = "friend.granted"
        else:
            changed = connection.execute(
                """UPDATE friend_grant SET revoked_at = now()
                   WHERE site_id = %s AND account_id = %s AND revoked_at IS NULL""",
                (site_id, account_id),
            ).rowcount
            event = "friend.revoked"
        if changed:
            audit(connection, site_id, actor, event, account_id)


@router.post("/library-bindings/{library_id}/export-grants", status_code=201)
def create_export(
    site_id: UUID, library_id: UUID, request: ExportRequest, authorization: str = Header(default=""),
):
    if (request.destinationSiteId == site_id or request.expiresAt.utcoffset() is None
            or request.expiresAt <= datetime.now(timezone.utc)):
        raise HTTPException(422, "An export requires a different site and a future expiry")
    with connect() as connection:
        lock_policy(connection, exclusive=True)
        actor = authorize(connection, authorization, site_id, ("owner",))
        binding = connection.execute(
            """SELECT 1 FROM library_binding b WHERE site_id = %s AND id = %s
               AND export_grant_id IS NULL AND NOT EXISTS (
                   SELECT 1 FROM privacy_withdrawal w WHERE (w.site_id, w.library_id) = (b.site_id, b.id)
               )""",
            (site_id, library_id),
        ).fetchone()
        destination = connection.execute(
            "SELECT 1 FROM site_member WHERE site_id = %s AND account_id = %s AND role IN ('owner', 'contributor')",
            (request.destinationSiteId, request.destinationAccountId),
        ).fetchone()
        if not binding or not destination:
            raise HTTPException(404, "Export source or destination not available")
        grant = uuid4()
        connection.execute(
            """INSERT INTO library_export_grant (id, source_site_id, source_library_id,
                                                  destination_site_id, destination_account_id, expires_at)
               VALUES (%s, %s, %s, %s, %s, %s)""",
            (grant, site_id, library_id, request.destinationSiteId, request.destinationAccountId, request.expiresAt),
        )
        audit(connection, site_id, actor, "export.granted", grant)
        return {"id": grant}


@router.post("/library-imports")
def accept_export(site_id: UUID, request: ImportRequest, authorization: str = Header(default="")):
    with connect() as connection:
        lock_policy(connection, exclusive=True)
        actor = authorize(connection, authorization, site_id)
        grant = connection.execute(
            """SELECT 1 FROM library_export_grant g WHERE id = %s AND destination_site_id = %s
               AND destination_account_id = %s AND revoked_at IS NULL AND expires_at > clock_timestamp()
               AND NOT EXISTS (SELECT 1 FROM privacy_withdrawal w
                   WHERE (w.site_id, w.library_id) = (g.source_site_id, g.source_library_id))""",
            (request.grantId, site_id, actor),
        ).fetchone()
        if not grant:
            raise HTTPException(404, "Export not available")
        existing = connection.execute(
            "SELECT id, local_library_id FROM library_binding WHERE export_grant_id = %s", (request.grantId,),
        ).fetchone()
        if existing:
            if existing["local_library_id"] != request.localLibraryId:
                raise HTTPException(409, "Export already accepted with a different library")
            return {"id": existing["id"]}
        library_id = uuid4()
        inserted = connection.execute(
            """INSERT INTO library_binding (site_id, id, owner_id, local_library_id, export_grant_id)
               VALUES (%s, %s, %s, %s, %s) ON CONFLICT (site_id, owner_id, local_library_id) DO NOTHING""",
            (site_id, library_id, actor, request.localLibraryId, request.grantId),
        ).rowcount
        if not inserted:
            raise HTTPException(409, "Local library is already bound")
        audit(connection, site_id, actor, "export.accepted", library_id)
        return {"id": library_id}


@router.delete("/library-bindings/{library_id}/export-grants/{grant_id}", status_code=204)
def revoke_export(
    site_id: UUID, library_id: UUID, grant_id: UUID, authorization: str = Header(default=""),
):
    with connect() as connection:
        lock_policy(connection, exclusive=True)
        actor = authorize(connection, authorization, site_id, ("owner",))
        if connection.execute(
            """UPDATE library_export_grant SET revoked_at = now()
               WHERE source_site_id = %s AND source_library_id = %s AND id = %s AND revoked_at IS NULL""",
            (site_id, library_id, grant_id),
        ).rowcount:
            audit(connection, site_id, actor, "export.revoked", grant_id)


@router.put("/galleries/{gallery_id}/libraries/{library_id}", status_code=204)
@router.delete("/galleries/{gallery_id}/libraries/{library_id}", status_code=204)
def change_link(
    site_id: UUID, gallery_id: UUID, library_id: UUID, request: Request,
    authorization: str = Header(default=""),
):
    with connect() as connection:
        lock_policy(connection, exclusive=True)
        actor = authorize(connection, authorization, site_id, ("owner",))
        get_gallery(connection, site_id, gallery_id, lock=True)
        if request.method == "PUT":
            binding = connection.execute(
                """SELECT 1 FROM library_binding WHERE site_id = %s AND id = %s""",
                (site_id, library_id),
            ).fetchone()
            if not binding:
                raise HTTPException(404, "Library not found")
            changed = connection.execute(
                """INSERT INTO gallery_library AS gl (site_id, gallery_id, library_id)
                   VALUES (%s, %s, %s) ON CONFLICT (site_id, gallery_id, library_id)
                   DO UPDATE SET active = true WHERE NOT gl.active""",
                (site_id, gallery_id, library_id),
            ).rowcount
            event = "library.linked"
        else:
            changed = connection.execute(
                """UPDATE gallery_library SET active = false
                   WHERE site_id = %s AND gallery_id = %s AND library_id = %s AND active""",
                (site_id, gallery_id, library_id),
            ).rowcount
            event = "library.unlinked"
        if changed:
            connection.execute("UPDATE gallery SET revision = revision + 1 WHERE site_id = %s AND id = %s",
                               (site_id, gallery_id))
            audit(connection, site_id, actor, event, library_id)


@router.get("/audit")
def site_audit(site_id: UUID, authorization: str = Header(default="")):
    with connect() as connection:
        authorize(connection, authorization, site_id, ("owner",))
        return connection.execute(
            """SELECT event, target_id, operation_id, actor_id, recorded_at
               FROM audit_event WHERE site_id = %s ORDER BY recorded_at DESC, id DESC LIMIT 100""",
            (site_id,),
        ).fetchall()
