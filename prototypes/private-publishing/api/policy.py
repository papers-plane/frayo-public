from uuid import uuid4

from fastapi import HTTPException

from api.manifest import parse_manifest

POLICY_LOCK = 640713


def lock_policy(connection, *, exclusive=False):
    statement = (
        "SELECT pg_advisory_xact_lock(%s)" if exclusive
        else "SELECT pg_advisory_xact_lock_shared(%s)"
    )
    connection.execute(statement, (POLICY_LOCK,))


def audit(connection, site_id, actor_id, event, target_id, operation_id=None):
    connection.execute(
        """INSERT INTO audit_event (id, site_id, actor_id, event, target_id, operation_id)
           VALUES (%s, %s, %s, %s, %s, %s)""",
        (uuid4(), site_id, actor_id, event, target_id, operation_id),
    )


def allowed_sources(connection, site_id, gallery_id, author_id, source_ids):
    rows = connection.execute(
        """SELECT gl.library_id FROM gallery_library gl
           JOIN library_binding lb ON gl.site_id = lb.site_id AND gl.library_id = lb.id
           LEFT JOIN library_export_grant eg ON eg.id = lb.export_grant_id
           WHERE gl.site_id = %s AND gl.gallery_id = %s AND gl.active
             AND lb.owner_id = %s AND gl.library_id = ANY(%s)
             AND (eg.id IS NULL OR (eg.revoked_at IS NULL AND eg.expires_at > clock_timestamp()))
             AND NOT EXISTS (
                 SELECT 1 FROM privacy_withdrawal w
                 WHERE (w.site_id, w.library_id) IN (
                     (lb.site_id, lb.id), (eg.source_site_id, eg.source_library_id)
                 )
             )
           FOR SHARE OF gl, lb""",
        (site_id, gallery_id, author_id, list(source_ids)),
    ).fetchall()
    return {row["library_id"] for row in rows}


def frozen_manifest(release):
    try:
        manifest, _ = parse_manifest(release["manifest_bytes"], release["manifest_sha256"])
    except (ValueError, RecursionError):
        raise HTTPException(409, "Stored release manifest is invalid") from None
    if (manifest.siteId, manifest.galleryId, manifest.expectedGalleryRevision) != (
        release["site_id"], release["gallery_id"], release["expected_revision"],
    ):
        raise HTTPException(409, "Stored manifest no longer matches the release")
    return manifest


def validate_sources(connection, release, manifest):
    sources = {item.libraryBindingId for item in manifest.items}
    if sources != allowed_sources(
        connection, release["site_id"], release["gallery_id"], release["author_id"], sources,
    ):
        raise HTTPException(409, "Release source permission changed")


def release_objects(connection, release):
    return connection.execute(
        """SELECT p.sha256, p.byte_count, p.mime, p.width, p.height,
                  u.object_key, u.verified_etag
           FROM release_part p LEFT JOIN object_upload u USING (site_id, gallery_id, release_id, sha256)
           WHERE p.site_id = %s AND p.gallery_id = %s AND p.release_id = %s
           ORDER BY p.sha256""",
        (release["site_id"], release["gallery_id"], release["id"]),
    ).fetchall()


def validate_part_declarations(objects, manifest):
    declared = {
        (row["sha256"], row["byte_count"], row["mime"], row["width"], row["height"])
        for row in objects
    }
    if declared != {
        (part.sha256, part.bytes, part.mime, part.width, part.height) for part in manifest.parts
    }:
        raise HTTPException(409, "Stored parts differ from the release manifest")
