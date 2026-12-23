-- Single JPEG, ten 5 MiB parts. Existing releases remain immutable.
ALTER TABLE object_upload_part DROP CONSTRAINT object_upload_part_part_number_check,
    ADD CONSTRAINT object_upload_part_part_number_check CHECK (part_number BETWEEN 1 AND 10);
ALTER TABLE release_part ADD CONSTRAINT release_part_max_size CHECK (byte_count <= 52428800);
