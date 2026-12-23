"""Release-scoped status and cancellation for independent media processing."""
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException

from api.control import check_upload_device, upload_actor
from api.db import connect
from api.media_jobs import release_media_jobs
from api.policy import lock_policy

router = APIRouter(prefix="/api/v1/sites/{site_id}/galleries/{gallery_id}/releases/{release_id}/media-jobs")


def authorize_release(connection, site_id, gallery_id, release_id, authorization):
    account, device = upload_actor(connection, authorization, site_id)
    release = connection.execute(
        """SELECT * FROM release r WHERE (site_id, gallery_id, id, author_id) = (%s, %s, %s, %s)
           AND NOT EXISTS (
               SELECT 1 FROM release_withdrawal w
               WHERE (w.site_id, w.gallery_id, w.release_id) = (r.site_id, r.gallery_id, r.id)
           )""",
        (site_id, gallery_id, release_id, account),
    ).fetchone()
    if release is None:
        raise HTTPException(404, "Release not found")
    check_upload_device(connection, release, device)


@router.get("")
def media_job_status(site_id: UUID, gallery_id: UUID, release_id: UUID, authorization: str = Header(default="")):
    with connect() as connection:
        lock_policy(connection)
        authorize_release(connection, site_id, gallery_id, release_id, authorization)
        return {"jobs": release_media_jobs(connection, site_id, gallery_id, release_id)}


@router.post("/{job_id}/cancel")
def cancel_media_job(site_id: UUID, gallery_id: UUID, release_id: UUID, job_id: UUID,
                     authorization: str = Header(default="")):
    with connect() as connection:
        lock_policy(connection)
        authorize_release(connection, site_id, gallery_id, release_id, authorization)
        job = connection.execute(
            """SELECT id, state, cancelled_at FROM media_job j
               WHERE (site_id, gallery_id, release_id, id) = (%s, %s, %s, %s)
                 AND NOT EXISTS (
                     SELECT 1 FROM withdrawn_object w
                     WHERE (w.site_id, w.gallery_id, w.release_id, w.sha256) =
                           (j.site_id, j.gallery_id, j.release_id, j.source_sha256)
                 )
               FOR UPDATE""",
            (site_id, gallery_id, release_id, job_id),
        ).fetchone()
        if job is None:
            raise HTTPException(404, "Media job not found")
        if job["cancelled_at"] is not None:
            return job
        if job["state"] not in {"queued", "retrying", "running"}:
            raise HTTPException(409, "Media job has finished")
        return connection.execute(
            """UPDATE media_job
               SET cancelled_at = now(), updated_at = now(),
                   state = CASE WHEN state = 'running' THEN state ELSE 'cancelled' END
               WHERE id = %s RETURNING id, state, cancelled_at""",
            (job_id,),
        ).fetchone()
