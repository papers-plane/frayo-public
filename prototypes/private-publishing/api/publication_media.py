"""Readiness for enrolled release snapshots, shared by clients and the publication gate."""


def media_processing_status(db, release, *, lock=False):
    profile = release["media_profile_hash"]
    if profile is None:
        return {"required": False, "ready": True, "total": 0, "succeeded": 0, "failed": 0}

    scope = release["site_id"], release["gallery_id"], release["id"]
    # Read and lock in the same statement so a job cannot enter the eligible
    # snapshot after the lock step. Uploads lock the release before the gallery.
    lock_jobs = "FOR SHARE" if lock else ""
    counts = db.execute(f"""
        WITH jobs AS MATERIALIZED (
            SELECT * FROM media_job
            WHERE (site_id, gallery_id, release_id, profile_hash) = (%s, %s, %s, %s)
            ORDER BY id {lock_jobs}
        )
        SELECT count(*) AS total,
            count(*) FILTER (WHERE u.verified AND j.state = 'succeeded'
                AND m.thumb_hash IS NOT NULL AND w.sha256 IS NULL) AS succeeded,
            count(*) FILTER (WHERE j.state IN ('failed', 'timed_out', 'cancelled')) AS failed
        FROM release_part p
        LEFT JOIN object_upload u USING (site_id, gallery_id, release_id, sha256)
        LEFT JOIN jobs j ON j.source_sha256 = p.sha256
        LEFT JOIN media_metadata m ON (m.site_id, m.gallery_id, m.release_id, m.source_sha256, m.profile_hash)
            = (p.site_id, p.gallery_id, p.release_id, p.sha256, j.profile_hash)
        LEFT JOIN withdrawn_object w ON (w.site_id, w.gallery_id, w.release_id, w.sha256)
            = (p.site_id, p.gallery_id, p.release_id, p.sha256)
        WHERE (p.site_id, p.gallery_id, p.release_id) = (%s, %s, %s)
    """, (*scope, profile, *scope)).fetchone()
    return {"required": True, "ready": counts["total"] > 0 and counts["total"] == counts["succeeded"], **counts}
