
CREATE TABLE desktop_release (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    release_id uuid NOT NULL,
    device_id uuid NOT NULL REFERENCES paired_device,
    audience text NOT NULL CHECK (audience IN ('public','friends')),
    created_at timestamptz NOT NULL DEFAULT now(),
    photo_count integer NOT NULL CHECK (photo_count BETWEEN 1 AND 100),
    PRIMARY KEY (site_id, gallery_id, release_id),
    FOREIGN KEY (site_id, gallery_id, release_id) REFERENCES release
);

ALTER TABLE object_upload ALTER COLUMN s3_upload_id DROP NOT NULL;
