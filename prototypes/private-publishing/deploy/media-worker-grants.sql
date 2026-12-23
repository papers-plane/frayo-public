-- Run as the QA database owner after migrations and queue installation.
-- The database administrator provisions this independent login and its password.
GRANT CONNECT ON DATABASE frayo_proto_staging TO frayo_media_worker;
GRANT USAGE ON SCHEMA public TO frayo_media_worker;
GRANT SELECT ON site, gallery, release, release_part, object_upload, release_library,
    gallery_library, library_binding, library_export_grant, privacy_withdrawal,
    withdrawn_object, release_withdrawal, media_profile TO frayo_media_worker;
GRANT SELECT, UPDATE ON media_job TO frayo_media_worker;
GRANT SELECT, INSERT, UPDATE ON media_job_attempt, media_metadata, derived_media TO frayo_media_worker;
GRANT USAGE ON SEQUENCE media_job_attempt_id_seq TO frayo_media_worker;
GRANT SELECT, INSERT, UPDATE ON procrastinate_jobs TO frayo_media_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON procrastinate_workers TO frayo_media_worker;
GRANT SELECT, INSERT ON procrastinate_events TO frayo_media_worker;
GRANT USAGE ON SEQUENCE procrastinate_jobs_id_seq, procrastinate_workers_id_seq,
    procrastinate_events_id_seq TO frayo_media_worker;
-- Procrastinate's invoker functions use PostgreSQL's default EXECUTE grant to PUBLIC.
