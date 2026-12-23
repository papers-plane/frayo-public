"""Durable media job creation shared by upload and the independent media Worker.

The API writes and queries business state in PostgreSQL. Scheduling and image
transformation run in the independent Worker.
"""
from __future__ import annotations

import json
from hashlib import sha256
from uuid import uuid4


MEDIA_PROFILE_VERSION = 1
MEDIA_PROFILE = {
    "profileVersion": 1,
    "roles": {"thumbnail": 480, "display": 1280, "full": 2560},
    "format": "jpeg",
    "jpegQuality": 82,
    "jpegSubsampling": "4:2:0",
    "stripMetadata": True,
    "iccPolicy": "convert-to-srgb-or-strip",
    "cmykPolicy": "require-icc-convert-to-srgb",
    "maxInputBytes": 52_428_800,
    "maxInputPixels": 40_000_000,
    "maxInputEdge": 12_000,
    "maxOutputBytes": 12_582_912,
    "maxMemoryBytes": 536_870_912,
    "thumbHashVersion": 1,
}
MEDIA_PROFILE_HASH = sha256(
    json.dumps(MEDIA_PROFILE, sort_keys=True, separators=(",", ":")).encode("utf-8")
).hexdigest()
DEFAULT_MAX_ATTEMPTS = 3
DEFAULT_TIMEOUT_SECONDS = 120


def enqueue_media_job(connection, site_id, gallery_id, release_id, source_sha256,
                      *, profile_hash=MEDIA_PROFILE_HASH,
                      max_attempts=DEFAULT_MAX_ATTEMPTS,
                      timeout_seconds=DEFAULT_TIMEOUT_SECONDS):
    """Create one durable job per (release, source digest, profile) idempotently.

    The job is committed in the caller's upload transaction.  Scheduling is
    performed asynchronously by the media Worker, so upload never blocks on
    pyvips.
    """
    return connection.execute(
        """INSERT INTO media_job
               (id, site_id, gallery_id, release_id, source_sha256, profile_hash,
                max_attempts, timeout_seconds)
           SELECT %s, u.site_id, u.gallery_id, u.release_id, u.sha256, %s, %s, %s
           FROM object_upload u
           WHERE (u.site_id, u.gallery_id, u.release_id, u.sha256) = (%s, %s, %s, %s)
             AND u.verified
             AND NOT EXISTS (
                 SELECT 1 FROM withdrawn_object w
                 WHERE (w.site_id, w.gallery_id, w.release_id, w.sha256) =
                       (u.site_id, u.gallery_id, u.release_id, u.sha256)
             )
           ON CONFLICT (site_id, gallery_id, release_id, source_sha256, profile_hash)
           DO NOTHING
           RETURNING id, state, attempts""",
        (uuid4(), profile_hash, max_attempts, timeout_seconds, site_id,
         gallery_id, release_id, source_sha256),
    ).fetchone()


def release_media_jobs(connection, site_id, gallery_id, release_id):
    """Return status without internal paths, object keys, or backend errors."""
    return connection.execute(
        """SELECT id, profile_hash, state, attempts, max_attempts,
                  created_at, updated_at, cancelled_at
           FROM media_job j
           WHERE (site_id, gallery_id, release_id) = (%s, %s, %s)
             AND NOT EXISTS (
                 SELECT 1 FROM withdrawn_object w
                 WHERE (w.site_id, w.gallery_id, w.release_id, w.sha256) =
                       (j.site_id, j.gallery_id, j.release_id, j.source_sha256)
             )
           ORDER BY created_at, id""",
        (site_id, gallery_id, release_id),
    ).fetchall()


SOURCE = """
    SELECT p.sha256, p.width, p.height, p.mime, p.byte_count, u.object_key, u.verified_etag
    FROM release_part p
    JOIN object_upload u USING (site_id, gallery_id, release_id, sha256)
    JOIN release r ON (r.site_id, r.gallery_id, r.id) = (p.site_id, p.gallery_id, p.release_id)
    JOIN site s ON s.id = r.site_id
    JOIN gallery g ON (g.site_id, g.id) = (r.site_id, r.gallery_id)
    WHERE s.active AND g.active AND (p.site_id, p.gallery_id, p.release_id, p.sha256) = (%s, %s, %s, %s)
      AND u.verified AND r.state IN ('uploading', 'pending_review', 'approved')
      AND NOT EXISTS (
          SELECT 1 FROM release_withdrawal w
          WHERE (w.site_id, w.gallery_id, w.release_id) = (p.site_id, p.gallery_id, p.release_id)
      )
      AND NOT EXISTS (
          SELECT 1 FROM withdrawn_object w
          WHERE (w.site_id, w.gallery_id, w.release_id, w.sha256) =
                (p.site_id, p.gallery_id, p.release_id, p.sha256)
      )
      AND NOT EXISTS (
          SELECT 1 FROM release_library rl
          LEFT JOIN gallery_library gl USING (site_id, gallery_id, library_id)
          JOIN library_binding lb ON (lb.site_id, lb.id) = (rl.site_id, rl.library_id)
          LEFT JOIN library_export_grant eg ON eg.id = lb.export_grant_id
          WHERE (rl.site_id, rl.gallery_id, rl.release_id) = (p.site_id, p.gallery_id, p.release_id)
            AND (gl.active IS NOT TRUE OR lb.owner_id <> r.author_id OR
                (eg.id IS NOT NULL AND (eg.revoked_at IS NOT NULL OR eg.expires_at <= clock_timestamp())) OR
                EXISTS (SELECT 1 FROM privacy_withdrawal w WHERE (w.site_id, w.library_id)
                    IN ((lb.site_id, lb.id), (eg.source_site_id, eg.source_library_id))))
      )
"""


def checked_source(db, job):
    scope = job["site_id"], job["gallery_id"], job["release_id"], job["source_sha256"]
    return db.execute(SOURCE, scope).fetchone()


def requeue_media_job(db, job):
    """Reset the attempt allowance under the caller's job lock. Keep the journal."""
    if job["procrastinate_job_id"] is not None:
        queue_id = job["procrastinate_job_id"]
        status = db.execute("SELECT status FROM procrastinate_jobs WHERE id = %s FOR UPDATE",
                            (queue_id,)).fetchone()
        if status and status["status"] == "doing":
            return False
        if status and status["status"] == "todo":
            db.execute("SELECT procrastinate_cancel_job_v1(%s, false, false)", (queue_id,))
    db.execute("""
        UPDATE media_job SET state='queued', attempts=0, last_error=NULL, result=NULL,
            cancelled_at=NULL, procrastinate_job_id=NULL, next_attempt_at=clock_timestamp(),
            updated_at=clock_timestamp()
        WHERE id = %s
    """, (job["id"],))
    return True
