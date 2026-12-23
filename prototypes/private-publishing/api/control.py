from hashlib import sha256
from uuid import UUID

from fastapi import HTTPException

from api.devices import site_device
from api.publication_media import media_processing_status


def principal(connection, authorization: str, site_id: UUID):
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not 32 <= len(token) <= 128 or not token.isascii():
        raise HTTPException(401, "Bearer token required", headers={"WWW-Authenticate": "Bearer"})
    principal = connection.execute(
        """SELECT d.site_id, d.account_id, m.role
           FROM device_token d JOIN site_member m USING (site_id, account_id)
           WHERE d.token_sha256 = %s AND d.revoked_at IS NULL AND d.expires_at > now()
           FOR SHARE OF d, m""",
        (sha256(token.encode("ascii")).digest(),),
    ).fetchone()
    if not principal:
        raise HTTPException(401, "Invalid device token", headers={"WWW-Authenticate": "Bearer"})
    if principal["site_id"] != site_id:
        raise HTTPException(404, "Site not found")
    return principal


def authorize(connection, authorization: str, site_id: UUID, roles=("owner", "contributor")) -> UUID:
    identity = principal(connection, authorization, site_id)
    if identity["role"] not in roles:
        raise HTTPException(403, "Action is not permitted")
    return identity["account_id"]


def upload_actor(db, authorization, site_id):
    _, _, token = authorization.partition(" ")
    if len(token) == 64 and token.isascii():
        # Check the separate device registry first. Revoked/expired rows cannot fall
        # through to a legacy credential of the same identity.
        if db.execute("SELECT 1 FROM paired_device WHERE token_hash=%s",
                      (sha256(token.encode()).digest(),)).fetchone():
            device = site_device(db, authorization, site_id)
            return device["account_id"], device["id"]
    return authorize(db, authorization, site_id), None


def check_upload_device(db, row, device):
    receipt = db.execute("""SELECT device_id,audience,created_at,photo_count FROM desktop_release
        WHERE site_id=%s AND gallery_id=%s AND release_id=%s""",
                         (row["site_id"], row["gallery_id"], row["id"])).fetchone()
    if (receipt and receipt["device_id"] != device) or (not receipt and device):
        raise HTTPException(404, "Release not found")
    return receipt


def release_status(connection, row: dict, *, include_media=False):
    parts = connection.execute(
        """SELECT p.sha256 FROM release_part p LEFT JOIN object_upload u
           USING (site_id, gallery_id, release_id, sha256)
           WHERE p.site_id = %s AND p.gallery_id = %s AND p.release_id = %s
           AND NOT COALESCE(u.verified, false) ORDER BY p.sha256""",
        (row["site_id"], row["gallery_id"], row["id"]),
    ).fetchall()
    receipt = connection.execute("""SELECT d.device_id,d.audience,d.created_at,d.photo_count,r.reserved_bytes
        FROM desktop_release d JOIN release r ON (r.site_id,r.gallery_id,r.id)=(d.site_id,d.gallery_id,d.release_id)
        WHERE d.site_id=%s AND d.gallery_id=%s AND d.release_id=%s""",
        (row["site_id"],row["gallery_id"],row["id"])).fetchone()
    return {
        **({"mediaProcessing": media_processing_status(connection, row)}
           if include_media and row["media_profile_hash"] is not None else {}),
        **({"uploadDeviceId": receipt["device_id"], "audience": receipt["audience"],
            "createdAt": receipt["created_at"], "photoCount": receipt["photo_count"],
            "totalBytes": receipt["reserved_bytes"]} if receipt else {}),
        "id": row["id"],
        "manifestSha256": row["manifest_sha256"],
        "state": row["state"],
        "missingParts": [part["sha256"] for part in parts] if row["state"] == "uploading" else [],
    }
