ALTER TABLE release ADD COLUMN upload_cleanup_retry_at timestamptz NOT NULL DEFAULT now();
