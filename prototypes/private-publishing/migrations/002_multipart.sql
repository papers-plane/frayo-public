ALTER TABLE release DROP CONSTRAINT release_state_check;
ALTER TABLE release ADD CHECK (state IN ('uploading', 'pending_review', 'invalid', 'expired'));
ALTER TABLE release ADD COLUMN upload_expires_at timestamptz NOT NULL
    DEFAULT (now() + interval '1 hour');
ALTER TABLE release ADD COLUMN upload_cleaned_at timestamptz;

CREATE TABLE object_upload (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    release_id uuid NOT NULL,
    sha256 text NOT NULL,
    object_key text NOT NULL UNIQUE,
    s3_upload_id text NOT NULL,
    verified boolean NOT NULL DEFAULT false,
    verified_etag text,
    CHECK (verified = (verified_etag IS NOT NULL)),
    PRIMARY KEY (site_id, gallery_id, release_id, sha256),
    FOREIGN KEY (site_id, gallery_id, release_id, sha256) REFERENCES release_part
);

CREATE TABLE object_upload_part (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    release_id uuid NOT NULL,
    sha256 text NOT NULL,
    part_number integer NOT NULL CHECK (part_number BETWEEN 1 AND 4),
    checksum_sha256 text NOT NULL,
    issued integer NOT NULL DEFAULT 1 CHECK (issued BETWEEN 1 AND 8),
    PRIMARY KEY (site_id, gallery_id, release_id, sha256, part_number),
    FOREIGN KEY (site_id, gallery_id, release_id, sha256) REFERENCES object_upload
);

CREATE INDEX release_upload_cleanup ON release (upload_expires_at)
    WHERE upload_cleaned_at IS NULL AND state IN ('uploading', 'expired', 'invalid');
