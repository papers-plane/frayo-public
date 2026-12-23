"""Operator-only accounting for the dedicated Hosted database and bucket."""
from uuid import UUID

from botocore.exceptions import BotoCoreError, ClientError
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from psycopg.types.json import Jsonb

from api.admin_auth import check_browser
from api.db import connect
from api.deployment import require_hosted
from api.platform_admin import PREFIX, Limits, operator, record
from api.storage import storage_client

router = APIRouter(prefix=PREFIX, dependencies=[Depends(require_hosted), Depends(check_browser)])


@router.get("/users")
def users(actor=Depends(operator)):
    with connect() as db:
        return db.execute("""
          SELECT h.account_id AS id,w.login,w.enabled,h.paused,h.registered_at,h.last_active,
                 h.invitation_id,i.note,h.limits,h.last_active>now()-interval '30 days' AS active,
                 (SELECT r.state FROM release r WHERE r.author_id=h.account_id
                  ORDER BY r.created_at DESC,r.id DESC LIMIT 1) AS latest,
                 (SELECT count(*) FROM site_member m JOIN site s ON s.id=m.site_id
                  JOIN gallery g ON g.site_id=s.id WHERE m.account_id=h.account_id
                  AND m.role='owner' AND g.active AND s.active AND g.current_release_id IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM release_withdrawal x WHERE
                   (x.site_id,x.gallery_id,x.release_id)=(s.id,g.id,g.current_release_id))) AS published,
                 (SELECT json_agg(json_build_object('id',s.id,'name',s.name,'gallery',g.id))
                  FROM site_member m JOIN site s ON s.id=m.site_id LEFT JOIN gallery g ON g.site_id=s.id
                  WHERE m.account_id=h.account_id AND m.role='owner') AS sites,
                 (SELECT count(DISTINCT ri.display_sha256) FROM release_item ri JOIN release r
                  ON (ri.site_id,ri.gallery_id,ri.release_id)=(r.site_id,r.gallery_id,r.id)
                  WHERE r.author_id=h.account_id AND r.state IN ('pending_review','approved','rejected')) AS photos,
                 (SELECT coalesce(sum(p.byte_count),0) FROM release_part p
                  JOIN object_upload u USING(site_id,gallery_id,release_id,sha256)
                  LEFT JOIN withdrawn_object x USING(site_id,gallery_id,release_id,sha256)
                  JOIN release r ON (p.site_id,p.gallery_id,p.release_id)=(r.site_id,r.gallery_id,r.id)
                  WHERE r.author_id=h.account_id AND u.verified AND x.object_deleted_at IS NULL) AS bytes
          FROM hosted_user h JOIN web_account w USING(account_id)
          JOIN invitation i ON i.id=h.invitation_id ORDER BY bytes DESC,w.login""").fetchall()


class Settings(BaseModel):
    enabled: bool
    paused: bool
    limits: Limits


@router.put("/users/{key}")
def update(key: UUID, data: Settings, actor=Depends(operator)):
    with connect() as db:
        from api.policy import lock_policy
        lock_policy(db,exclusive=True)
        if not db.execute("UPDATE hosted_user SET paused=%s,limits=%s WHERE account_id=%s",
                          (data.paused, Jsonb(data.limits.model_dump()), key)).rowcount:
            raise HTTPException(404)
        db.execute("UPDATE web_account SET enabled=%s WHERE account_id=%s", (data.enabled,key))
        db.execute("""UPDATE site SET upload_budget_bytes=%s WHERE id IN
                   (SELECT site_id FROM site_member WHERE account_id=%s AND role='owner')""",
                   (data.limits.storageMiB*1048576, key))
        if not data.enabled:
            db.execute("DELETE FROM web_session WHERE actor_id=%s", (key,))
            db.execute("UPDATE paired_device SET revoked_at=now() WHERE account_id=%s AND revoked_at IS NULL", (key,))
        record(db,actor,"settings" if data.enabled else "disable_account",key)
    return {"ok": True}


@router.get("/resources")
def resources(actor=Depends(operator)):
    with connect() as db:
        days = db.execute("""
          SELECT (r.created_at AT TIME ZONE 'UTC')::date AS day, sum(d.photo_count)::bigint AS photos,
                 sum(r.reserved_bytes)::bigint AS bytes
          FROM release r JOIN desktop_release d ON d.release_id=r.id AND d.site_id=r.site_id AND d.gallery_id=r.gallery_id
          JOIN hosted_user h ON h.account_id=r.author_id
          WHERE r.state IN ('pending_review','approved','rejected')
            AND r.created_at>=date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
          GROUP BY day ORDER BY day DESC""").fetchall()
        failures = db.execute("SELECT count(*) AS n FROM hosted_failure").fetchone()["n"]
    try:
        client,bucket = storage_client()
        pages = client.get_paginator("list_objects_v2").paginate(Bucket=bucket)
        size = sum(obj["Size"] for page in pages for obj in page.get("Contents", []))
    except (BotoCoreError, ClientError, ValueError, KeyError):
        size = None
    return {"database": True, "storage": size is not None, "objectBytes": size,
            "days": days, "failures": failures, "defaults": Limits().model_dump()}
