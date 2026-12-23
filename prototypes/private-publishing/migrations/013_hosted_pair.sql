ALTER TABLE hosted_user ADD COLUMN failures integer NOT NULL DEFAULT 0;
ALTER TABLE hosted_user ADD COLUMN retry_after timestamptz;
