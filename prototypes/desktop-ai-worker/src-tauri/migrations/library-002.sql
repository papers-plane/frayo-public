CREATE TABLE analysis (
    id INTEGER PRIMARY KEY,
    cache_key TEXT NOT NULL,
    scan_tag TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    orientation INTEGER,
    capture_local TEXT,
    capture_offset TEXT,
    capture_utc INTEGER,
    camera_make TEXT,
    camera_model TEXT,
    lens_model TEXT,
    focal_mm REAL,
    aperture REAL,
    exposure_s REAL,
    iso INTEGER,
    latitude REAL,
    longitude REAL,
    exif_state TEXT NOT NULL CHECK (exif_state IN ('available','missing','damaged')),
    sha256 BLOB CHECK (sha256 IS NULL OR length(sha256) = 32),
    perceptual INTEGER,
    perceptual_version INTEGER,
    perceptual_state TEXT NOT NULL CHECK (perceptual_state IN ('available','limited','decode_error','unrecognized'))
) STRICT;

ALTER TABLE roots ADD COLUMN force_generation INTEGER;
ALTER TABLE photos ADD COLUMN analysis_id INTEGER REFERENCES analysis(id);
ALTER TABLE pending ADD COLUMN analysis_id INTEGER REFERENCES analysis(id);
CREATE INDEX photos_analysis ON photos(analysis_id);
CREATE INDEX pending_analysis ON pending(analysis_id);
CREATE INDEX analysis_cache ON analysis(cache_key, id DESC);
CREATE INDEX analysis_sha256 ON analysis(sha256);
CREATE INDEX analysis_camera ON analysis(camera_make, camera_model);
CREATE INDEX analysis_lens ON analysis(lens_model);
CREATE INDEX analysis_capture_local ON analysis(capture_local);
CREATE INDEX analysis_capture_utc ON analysis(capture_utc);
CREATE INDEX analysis_focal ON analysis(focal_mm);

PRAGMA user_version = 2;
