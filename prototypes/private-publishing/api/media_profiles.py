"""Versioned media output profiles shared with the independent Worker."""
import json
from hashlib import sha256

from api.media_jobs import MEDIA_PROFILE, MEDIA_PROFILE_HASH, enqueue_media_job


PILLOW_MEDIA_PROFILE = {
    **MEDIA_PROFILE,
    "profileVersion": 2,
    "engine": "pillow",
    "resize": "lanczos-reducing-gap-2",
}
DEFAULT_MEDIA_PROFILE_HASH = sha256(
    json.dumps(PILLOW_MEDIA_PROFILE, sort_keys=True, separators=(",", ":")).encode("utf-8")
).hexdigest()
MEDIA_PROFILES = {
    MEDIA_PROFILE_HASH: MEDIA_PROFILE,
    DEFAULT_MEDIA_PROFILE_HASH: PILLOW_MEDIA_PROFILE,
}


def enqueue_release_media_job(connection, release, source_sha256):
    """Use the frozen release profile while retaining v1 behavior for older uploads."""
    return enqueue_media_job(
        connection, release["site_id"], release["gallery_id"], release["id"], source_sha256,
        profile_hash=release["media_profile_hash"] or MEDIA_PROFILE_HASH,
    )
