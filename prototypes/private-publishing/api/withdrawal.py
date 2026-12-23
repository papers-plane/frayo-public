from http.client import HTTPConnection, HTTPException as HTTPProtocolError
import json
import os
from urllib.parse import urlsplit
from uuid import UUID

from botocore.exceptions import BotoCoreError, ClientError
from fastapi import APIRouter, Header, HTTPException

from api.control import authorize
from api.db import connect
from api.policy import audit, lock_policy
from api.storage import head, storage_client

router = APIRouter(prefix="/api/v1/sites/{site_id}/library-bindings/{library_id}")


@router.post("/privacy-withdrawal")
def withdraw_library(site_id: UUID, library_id: UUID, authorization: str = Header(default="")):
    with connect() as connection:
        lock_policy(connection, exclusive=True)
        actor = authorize(connection, authorization, site_id, ("owner",))
        library = connection.execute(
            "SELECT 1 FROM library_binding WHERE site_id = %s AND id = %s", (site_id, library_id),
        ).fetchone()
        if not library:
            raise HTTPException(404, "Library not found")
        inserted = connection.execute(
            """INSERT INTO privacy_withdrawal (site_id, library_id, actor_id) VALUES (%s, %s, %s)
               ON CONFLICT DO NOTHING""", (site_id, library_id, actor),
        ).rowcount
        if not inserted:
            return {"withdrawn": True}
        connection.execute(
            """INSERT INTO withdrawn_object (site_id, gallery_id, release_id, sha256)
               SELECT DISTINCT u.site_id, u.gallery_id, u.release_id, u.sha256
               FROM release_item i
               JOIN library_binding b ON (b.site_id, b.id) = (i.site_id, i.library_id)
               LEFT JOIN library_export_grant g ON g.id = b.export_grant_id
               JOIN release r ON (r.site_id,r.gallery_id,r.id)=(i.site_id,i.gallery_id,i.release_id)
               JOIN LATERAL jsonb_array_elements(convert_from(r.manifest_bytes, 'UTF8')::jsonb->'items') item
                   ON item->>'id'=i.id::text
               JOIN object_upload u ON (u.site_id,u.gallery_id,u.release_id)=(i.site_id,i.gallery_id,i.release_id)
                   AND u.sha256 IN (i.display_sha256, item->'renditions'->>'thumbnail', item->'renditions'->>'full')
               WHERE u.verified AND (
                   (b.site_id, b.id) = (%s, %s) OR (g.source_site_id, g.source_library_id) = (%s, %s)
               )
               ON CONFLICT DO NOTHING""",
            (site_id, library_id, site_id, library_id),
        )
        audit(connection, site_id, actor, "privacy.withdrawn", library_id)
        return {"withdrawn": True}


class PurgeUnavailable(Exception):
    pass


def purge_cdn(row):
    endpoint = urlsplit(os.environ.get("FRAYO_PROTO_CDN_ENDPOINT", ""))
    token = os.environ.get("FRAYO_PROTO_CDN_TOKEN")
    if (endpoint.scheme != "http" or endpoint.hostname != "127.0.0.1" or not endpoint.port
            or endpoint.username or endpoint.password or endpoint.query or endpoint.fragment
            or not endpoint.path or not token):
        raise PurgeUnavailable("A loopback CDN purge adapter has not been configured")
    prefix = f"{row['site_id']}/{row['gallery_id']}"
    identity = f"{prefix}/{row['release_id']}/{row['sha256']}"
    payload = json.dumps({"gallery": prefix, "release": str(row["release_id"]),
                          "digest": row["sha256"]}).encode("utf-8")
    connection = HTTPConnection(endpoint.hostname, endpoint.port, timeout=3)
    try:
        connection.request("POST", endpoint.path, payload, {
            "Authorization": "Bearer " + token, "Content-Type": "application/json",
            "Idempotency-Key": identity,
        })
        response = connection.getresponse()
        if response.status != 204:
            raise PurgeUnavailable("CDN invalidation has not completed")
    finally:
        connection.close()


def sweep_withdrawals():
    with connect() as connection:
        row = connection.execute("""
            SELECT w.*, u.object_key FROM withdrawn_object w
            JOIN object_upload u USING (site_id, gallery_id, release_id, sha256)
            WHERE (w.object_deleted_at IS NULL OR w.cdn_purged_at IS NULL) AND w.retry_at <= now()
            ORDER BY w.retry_at LIMIT 1 FOR UPDATE OF w SKIP LOCKED
        """).fetchone()
        if not row:
            return False
        identity = row["site_id"], row["gallery_id"], row["release_id"], row["sha256"]
        try:
            if not row["object_deleted_at"]:
                client, bucket = storage_client()
                if head(client, bucket, row["object_key"]) is not None:
                    client.delete_object(Bucket=bucket, Key=row["object_key"])
                if head(client, bucket, row["object_key"]) is not None:
                    raise PurgeUnavailable("Object removal has not completed")
                connection.execute(
                    """UPDATE withdrawn_object SET object_deleted_at = now()
                       WHERE (site_id, gallery_id, release_id, sha256) = (%s, %s, %s, %s)""", identity,
                )
            purge_cdn(row)
        except (PurgeUnavailable, BotoCoreError, ClientError, OSError, HTTPProtocolError):
            delay = min(300, 5 * (2 ** min(row["attempts"], 6)))
            connection.execute(
                """UPDATE withdrawn_object SET attempts = attempts + 1,
                       retry_at = now() + (%s * interval '1 second')
                   WHERE (site_id, gallery_id, release_id, sha256) = (%s, %s, %s, %s)""",
                (delay, *identity),
            )
        else:
            connection.execute(
                """UPDATE withdrawn_object SET cdn_purged_at = now()
                   WHERE (site_id, gallery_id, release_id, sha256) = (%s, %s, %s, %s)""", identity,
            )
        return True
