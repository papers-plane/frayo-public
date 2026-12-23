"""The durable media job ledger and its Procrastinate delivery reconciliation."""
from hashlib import sha256
from pathlib import Path
import re
from time import time
from uuid import uuid4

from psycopg.types.json import Jsonb

from api.db import connect
from api.media_jobs import MEDIA_PROFILE, checked_source, requeue_media_job
from api.policy import lock_policy
from api.media_profiles import MEDIA_PROFILES

QUEUE = "frayo-media"
TASK = "frayo.media.process"
LEASE_SECONDS = 20
WORKER_STALL_SECONDS = 45
CACHE_DIGEST = re.compile(r"[0-9a-f]{64}\Z")

def install_queue_schema():
    from procrastinate.schema import SchemaManager

    with connect() as db:
        db.execute("SELECT pg_advisory_xact_lock(427139)")
        if not db.execute("SELECT to_regclass('procrastinate_jobs') AS name").fetchone()["name"]:
            db.execute(SchemaManager.get_schema())


def identity(job):
    return job["site_id"], job["gallery_id"], job["release_id"], job["source_sha256"]


def cache_lock(db, job):
    db.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))",
               (f"frayo.media:{job['source_sha256']}:{job['profile_hash']}",))


def dispatch():
    with connect() as db:
        for job in db.execute("""
            SELECT id, source_sha256, profile_hash, next_attempt_at FROM media_job
            WHERE state IN ('queued', 'retrying') AND procrastinate_job_id IS NULL
                AND cancelled_at IS NULL AND next_attempt_at <= clock_timestamp()
            ORDER BY next_attempt_at, id LIMIT 8 FOR UPDATE SKIP LOCKED
        """).fetchall():
            queue_id = db.execute("""
                SELECT (procrastinate_defer_jobs_v2(ARRAY[
                    ROW(%s,%s,0,%s,NULL,%s,%s,'mutex')::procrastinate_job_to_defer_v2
                ]))[1] AS id
            """, (QUEUE, TASK, f"{job['source_sha256']}:{job['profile_hash']}",
                  Jsonb({"job_id": str(job["id"])}), job["next_attempt_at"])).fetchone()["id"]
            db.execute("UPDATE media_job SET procrastinate_job_id = %s WHERE id = %s", (queue_id, job["id"]))


def close_attempt(db, job, outcome, code=None, retryable=False, result=None):
    if job["cancelled_at"]:
        outcome, code, retryable = "cancelled", "cancelled", False
    next_state = ("retrying" if retryable and job["attempts"] < job["max_attempts"]
                  else "failed" if outcome == "abandoned" else outcome)
    db.execute("""
        UPDATE media_job SET state = %s, updated_at = clock_timestamp(), last_error = %s,
            lease_owner = NULL, lease_expires_at = NULL, result = %s,
            next_attempt_at = clock_timestamp() + (%s * interval '1 second')
        WHERE id = %s
    """, (next_state, code, Jsonb(result) if result is not None else None,
          min(60, 2 ** job["attempts"]), job["id"]))
    db.execute("""
        UPDATE media_job_attempt SET state = %s, error = %s, finished_at = clock_timestamp(),
            duration_ms = greatest(0, extract(epoch from (clock_timestamp() - started_at)) * 1000)::integer
        WHERE job_id = %s AND worker_id = %s AND state = 'running'
    """, (outcome, code, job["id"], job["lease_owner"]))


def reconcile():
    with connect() as db:
        jobs = db.execute("""
            SELECT m.*, q.status AS queue_status,
                (w.id IS NULL OR w.last_heartbeat < clock_timestamp() - (%s * interval '1 second')) AS stalled,
                (m.lease_expires_at <= clock_timestamp()) AS expired
            FROM media_job m JOIN procrastinate_jobs q ON q.id = m.procrastinate_job_id
            LEFT JOIN procrastinate_workers w ON w.id = q.worker_id
            WHERE (m.state = 'running' AND m.lease_expires_at <= clock_timestamp())
               OR (q.status = 'doing' AND (w.id IS NULL OR
                        w.last_heartbeat < clock_timestamp() - (%s * interval '1 second')))
               OR (m.state = 'cancelled' AND q.status = 'todo')
               OR (m.state IN ('queued', 'retrying', 'running') AND q.status NOT IN ('todo', 'doing'))
            ORDER BY m.updated_at LIMIT 32 FOR UPDATE OF m SKIP LOCKED
        """, (WORKER_STALL_SECONDS, WORKER_STALL_SECONDS)).fetchall()
        for job in jobs:
            queue_id = job["procrastinate_job_id"]
            if job["queue_status"] == "doing" and job["stalled"]:
                # Row lock makes the queue finish and replacement transactional.
                queue = db.execute(
                    "SELECT status, worker_id FROM procrastinate_jobs WHERE id = %s FOR UPDATE",
                    (queue_id,),
                ).fetchone()
                if queue["status"] == "doing":
                    alive = db.execute("""
                        SELECT 1 FROM procrastinate_workers WHERE id = %s
                         AND last_heartbeat >= clock_timestamp() - (%s * interval '1 second')
                    """, (queue["worker_id"], WORKER_STALL_SECONDS)).fetchone()
                    if alive:
                        continue
                    db.execute("SELECT procrastinate_finish_job_v1(%s, 'failed', false)", (queue_id,))
                job["queue_status"] = "failed"
            if job["state"] == "running" and (job["expired"] or job["queue_status"] not in ("todo", "doing")):
                close_attempt(db, job, "abandoned", "worker_lost", retryable=True)
            if job["state"] == "cancelled" and job["queue_status"] == "todo":
                db.execute("SELECT procrastinate_cancel_job_v1(%s, false, false)", (queue_id,))
            if job["queue_status"] not in ("todo", "doing"):
                db.execute("UPDATE media_job SET procrastinate_job_id = NULL WHERE id = %s", (job["id"],))


def claim(job_id, queue_id):
    with connect() as db:
        token = uuid4().hex
        job = db.execute("""
            UPDATE media_job SET state = 'running', attempts = attempts + 1, lease_owner = %s,
                started_at = clock_timestamp(), heartbeat_at = clock_timestamp(),
                lease_expires_at = clock_timestamp() + (%s * interval '1 second'), updated_at = clock_timestamp()
            WHERE id = %s AND procrastinate_job_id = %s AND state IN ('queued', 'retrying')
                AND attempts < max_attempts AND cancelled_at IS NULL
            RETURNING *
        """, (token, LEASE_SECONDS, job_id, queue_id)).fetchone()
        if job is None:
            return None
        db.execute("""
            INSERT INTO media_job_attempt(job_id, attempt_number, worker_id, state)
            SELECT %s, coalesce(max(attempt_number), 0) + 1, %s, 'running'
            FROM media_job_attempt WHERE job_id = %s
        """, (job_id, token, job_id))
        return job


def heartbeat(job):
    with connect() as db:
        return db.execute("""
            UPDATE media_job SET heartbeat_at = clock_timestamp(),
                lease_expires_at = clock_timestamp() + (%s * interval '1 second')
            WHERE id = %s AND lease_owner = %s AND state = 'running' AND cancelled_at IS NULL
                AND lease_expires_at > clock_timestamp()
        """, (LEASE_SECONDS, job["id"], job["lease_owner"])).rowcount == 1


def relative_path(job, role):
    source = job["source_sha256"]
    return Path(job["profile_hash"], source[:2], source, f"{role}.jpg")


def inputs(job, cache):
    with connect() as db:
        profile = MEDIA_PROFILES.get(job["profile_hash"])
        if profile is None:
            return None, "unsupported_profile"
        source = checked_source(db, job)
        if source is None:
            return None, "source_unavailable"
        source["engine"] = profile.get("engine", "pyvips")
        rows = db.execute("""
            SELECT role, sha256, byte_count, width, height FROM derived_media
            WHERE source_sha256 = %s AND profile_hash = %s AND state = 'ready'
        """, (job["source_sha256"], job["profile_hash"])).fetchall()
        cached = {row.pop("role"): row for row in rows}
        if set(cached) == set(profile["roles"]):
            for role, metadata in cached.items():
                path = cache / relative_path(job, role)
                if (not path.is_file() or path.stat().st_size != metadata["byte_count"]
                        or sha256(path.read_bytes()).hexdigest() != metadata["sha256"]):
                    break
            else:
                source.update(cached=cached, thumbnail=str(cache / relative_path(job, "thumbnail")))
        return source, None


def finish(job, cache, staging, *, result=None, outcome="succeeded", code=None, retryable=False):
    with connect() as db:
        # Matches the upload/withdrawal policy lock. Acquire before reading source policy.
        db.execute("SELECT pg_advisory_xact_lock_shared(640713)")
        cache_lock(db, job)
        active = db.execute("""
            SELECT * FROM media_job WHERE id = %s AND lease_owner = %s AND state = 'running'
              AND lease_expires_at > clock_timestamp() FOR UPDATE
        """, (job["id"], job["lease_owner"])).fetchone()
        if active is None:
            return
        if active["cancelled_at"] or outcome != "succeeded":
            close_attempt(db, active, outcome, code, retryable)
            return
        if checked_source(db, active) is None:
            close_attempt(db, active, "failed", "source_unavailable")
            return
        for role, details in result["renditions"].items():
            relative = relative_path(job, role)
            destination = cache / relative
            if destination.resolve() != destination:
                raise ValueError("Cache path resolves outside its canonical location")
            staged = staging / f"{role}.jpg"
            if staged.exists():
                destination.parent.mkdir(parents=True, exist_ok=True)
                staged.replace(destination)
            elif not destination.is_file():
                close_attempt(db, active, "failed", "cache_changed", retryable=True)
                return
            db.execute("""
                INSERT INTO derived_media (source_sha256, role, profile_hash, cache_path, sha256,
                    byte_count, width, height, mime) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,'image/jpeg')
                ON CONFLICT (source_sha256, role, profile_hash) DO UPDATE SET
                    sha256=excluded.sha256, byte_count=excluded.byte_count, width=excluded.width,
                    height=excluded.height, state='ready', retired_at=NULL, last_referenced_at=clock_timestamp()
            """, (job["source_sha256"], role, job["profile_hash"], relative.as_posix(),
                  details["sha256"], details["byte_count"], details["width"], details["height"]))
        db.execute("""
            INSERT INTO media_metadata (site_id, gallery_id, release_id, source_sha256, profile_hash,
                thumb_hash, thumb_hash_version) VALUES (%s,%s,%s,%s,%s,%s,%s)
            ON CONFLICT (site_id, gallery_id, release_id, source_sha256) DO UPDATE SET
                profile_hash=excluded.profile_hash, thumb_hash=excluded.thumb_hash,
                thumb_hash_version=excluded.thumb_hash_version, updated_at=clock_timestamp()
        """, (*identity(job), job["profile_hash"], result["thumb_hash"], MEDIA_PROFILE["thumbHashVersion"]))
        close_attempt(db, active, "succeeded", result={"roles": list(result["renditions"])})


def reprocess(job_id):
    """Re-queue a terminal job and retain its attempt journal and derived history."""
    with connect() as db:
        lock_policy(db)
        job = db.execute("""
            SELECT * FROM media_job WHERE id = %s AND state IN ('succeeded', 'failed', 'timed_out', 'cancelled')
            FOR UPDATE
        """, (job_id,)).fetchone()
        if job is None or checked_source(db, job) is None:
            return False
        return requeue_media_job(db, job)


def collect(cache, minimum_age_seconds):
    """Remove unreferenced derived files only, keeping release-history references."""
    with connect() as db:
        candidates = db.execute("""
            SELECT source_sha256, role, profile_hash FROM derived_media
            WHERE state <> 'deleted' AND last_referenced_at <
                clock_timestamp() - (%s * interval '1 second')
            ORDER BY last_referenced_at LIMIT 100
        """, (minimum_age_seconds,)).fetchall()
    removed = 0
    for entry in candidates:
        with connect() as db:
            db.execute("SELECT pg_advisory_xact_lock_shared(640713)")
            cache_lock(db, entry)
            refs = db.execute("""
                SELECT * FROM media_job WHERE (source_sha256, profile_hash) = (%s, %s)
                    AND state IN ('queued', 'retrying', 'running', 'succeeded')
            """, (entry["source_sha256"], entry["profile_hash"])).fetchall()
            if any(checked_source(db, job) is not None for job in refs):
                continue
            path = cache / relative_path(entry, entry["role"])
            if path.resolve() != path:
                raise ValueError("Cache path resolves outside its canonical location")
            path.unlink(missing_ok=True)
            db.execute("""
                UPDATE derived_media SET state='deleted', retired_at=clock_timestamp()
                WHERE (source_sha256, role, profile_hash) = (%s,%s,%s)
            """, (entry["source_sha256"], entry["role"], entry["profile_hash"]))
            removed += 1
    return removed + collect_orphans(cache, minimum_age_seconds)


def collect_orphans(cache, minimum_age_seconds):
    """Recover stale cache files written before a failed database commit."""
    cutoff = time() - minimum_age_seconds
    removed = 0
    for path in cache.glob("[0-9a-f]*/[0-9a-f][0-9a-f]/*/*.jpg"):
        profile, prefix, digest, _ = path.relative_to(cache).parts
        if (prefix != digest[:2] or not CACHE_DIGEST.fullmatch(profile)
                or not CACHE_DIGEST.fullmatch(digest) or path.stem not in MEDIA_PROFILE["roles"]
                or path.resolve() != path or not path.is_file()):
            continue
        entry = {"source_sha256": digest, "profile_hash": profile}
        with connect() as db:
            cache_lock(db, entry)
            if not path.is_file() or path.stat().st_mtime >= cutoff:
                continue
            published = db.execute("""
                SELECT 1 FROM derived_media WHERE (source_sha256, role, profile_hash) = (%s,%s,%s)
                  AND state <> 'deleted'
            """, (digest, path.stem, profile)).fetchone()
            if published:
                continue
            path.unlink(missing_ok=True)
            removed += 1
        if removed >= 100:
            break
    return removed
