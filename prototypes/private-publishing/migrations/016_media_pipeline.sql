-- Round 01 media pipeline: durable jobs, attempts, ThumbHash metadata and content-addressed cache.
-- Additive only. Existing release snapshots and 001-015 remain unchanged.

CREATE TABLE media_profile (
    profile_hash text PRIMARY KEY CHECK (profile_hash ~ '^[0-9a-f]{64}$'),
    profile jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO media_profile (profile_hash, profile) VALUES (
    '969fbc2c93e4519adf6b48cb4dcf7bd15ee2dc7c0eebc13bef36d49ff51611b9',
    '{"cmykPolicy":"require-icc-convert-to-srgb","format":"jpeg","iccPolicy":"convert-to-srgb-or-strip","jpegQuality":82,"jpegSubsampling":"4:2:0","maxInputBytes":52428800,"maxInputEdge":12000,"maxInputPixels":40000000,"maxMemoryBytes":536870912,"maxOutputBytes":12582912,"profileVersion":1,"roles":{"display":1280,"full":2560,"thumbnail":480},"stripMetadata":true,"thumbHashVersion":1}'::jsonb
) ON CONFLICT (profile_hash) DO NOTHING;

CREATE TABLE media_job (
    id uuid PRIMARY KEY,
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    release_id uuid NOT NULL,
    source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
    profile_hash text NOT NULL REFERENCES media_profile(profile_hash),
    state text NOT NULL DEFAULT 'queued' CHECK (state IN (
        'queued', 'running', 'retrying', 'succeeded', 'failed', 'cancelled', 'timed_out'
    )),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 20),
    timeout_seconds integer NOT NULL DEFAULT 120 CHECK (timeout_seconds BETWEEN 10 AND 3600),
    lease_owner text,
    lease_expires_at timestamptz,
    heartbeat_at timestamptz,
    started_at timestamptz,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    last_error text,
    result jsonb,
    procrastinate_job_id bigint,
    cancelled_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (site_id, gallery_id, release_id, source_sha256, profile_hash),
    FOREIGN KEY (site_id, gallery_id, release_id) REFERENCES release(site_id, gallery_id, id)
);

CREATE INDEX media_job_dispatch_idx ON media_job (next_attempt_at, created_at)
    WHERE state IN ('queued', 'retrying') AND procrastinate_job_id IS NULL;
CREATE INDEX media_job_lease_idx ON media_job (lease_expires_at)
    WHERE state = 'running';
CREATE INDEX media_job_status_idx ON media_job (site_id, gallery_id, release_id, state);

CREATE TABLE media_job_attempt (
    id bigserial PRIMARY KEY,
    job_id uuid NOT NULL REFERENCES media_job(id) ON DELETE CASCADE,
    attempt_number integer NOT NULL CHECK (attempt_number >= 1),
    worker_id text NOT NULL,
    state text NOT NULL CHECK (state IN (
        'running', 'succeeded', 'failed', 'timed_out', 'cancelled', 'abandoned'
    )),
    started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    duration_ms integer CHECK (duration_ms IS NULL OR duration_ms >= 0),
    error text,
    UNIQUE (job_id, attempt_number)
);

CREATE INDEX media_job_attempt_job_idx ON media_job_attempt (job_id, attempt_number DESC);

CREATE TABLE media_metadata (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    release_id uuid NOT NULL,
    source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
    profile_hash text NOT NULL REFERENCES media_profile(profile_hash),
    thumb_hash text CHECK (
        thumb_hash IS NULL OR (
            char_length(thumb_hash) BETWEEN 8 AND 128
            AND thumb_hash ~ '^[A-Za-z0-9+/]+={0,2}$'
        )
    ),
    thumb_hash_version integer CHECK (thumb_hash_version IS NULL OR thumb_hash_version >= 1),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (site_id, gallery_id, release_id, source_sha256),
    FOREIGN KEY (site_id, gallery_id, release_id, source_sha256)
        REFERENCES release_part(site_id, gallery_id, release_id, sha256)
);

CREATE TABLE derived_media (
    source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
    role text NOT NULL CHECK (role IN ('thumbnail', 'display', 'full')),
    profile_hash text NOT NULL REFERENCES media_profile(profile_hash),
    cache_path text NOT NULL CHECK (
        cache_path NOT LIKE '/%' AND cache_path !~ '(^|/)\.\.(/|$)'
    ),
    object_key text,
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    byte_count bigint NOT NULL CHECK (byte_count > 0),
    width integer NOT NULL CHECK (width > 0),
    height integer NOT NULL CHECK (height > 0),
    mime text NOT NULL CHECK (mime = 'image/jpeg'),
    state text NOT NULL DEFAULT 'ready' CHECK (state IN ('ready', 'retired', 'deleted')),
    created_at timestamptz NOT NULL DEFAULT now(),
    last_referenced_at timestamptz NOT NULL DEFAULT now(),
    retired_at timestamptz,
    PRIMARY KEY (source_sha256, role, profile_hash)
);

CREATE INDEX derived_media_cleanup_idx ON derived_media (state, retired_at)
    WHERE state IN ('ready', 'retired');
