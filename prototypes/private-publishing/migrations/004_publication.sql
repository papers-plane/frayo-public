ALTER TABLE site_member DROP CONSTRAINT site_member_role_check;
ALTER TABLE site_member ADD CHECK (role IN ('owner', 'contributor', 'viewer', 'reviewer', 'publisher'));

ALTER TABLE release DROP CONSTRAINT release_state_check;
ALTER TABLE release ADD CHECK (state IN (
    'uploading', 'pending_review', 'invalid', 'expired', 'approved', 'rejected'
));

ALTER TABLE gallery ADD COLUMN audience text NOT NULL DEFAULT 'public'
    CHECK (audience IN ('public', 'friends'));
ALTER TABLE gallery ADD COLUMN current_release_id uuid;
ALTER TABLE gallery ADD FOREIGN KEY (site_id, id, current_release_id) REFERENCES release;

CREATE TABLE friend_grant (
    site_id uuid NOT NULL,
    account_id uuid NOT NULL,
    revoked_at timestamptz,
    PRIMARY KEY (site_id, account_id),
    FOREIGN KEY (site_id, account_id) REFERENCES site_member
);

CREATE TABLE library_export_grant (
    id uuid PRIMARY KEY,
    source_site_id uuid NOT NULL,
    source_library_id uuid NOT NULL,
    destination_site_id uuid NOT NULL,
    destination_account_id uuid NOT NULL,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    CHECK (source_site_id <> destination_site_id),
    UNIQUE (id, destination_site_id, destination_account_id),
    FOREIGN KEY (source_site_id, source_library_id) REFERENCES library_binding,
    FOREIGN KEY (destination_site_id, destination_account_id) REFERENCES site_member
);

ALTER TABLE library_binding ADD COLUMN export_grant_id uuid UNIQUE;
ALTER TABLE library_binding ADD FOREIGN KEY (export_grant_id, site_id, owner_id)
    REFERENCES library_export_grant (id, destination_site_id, destination_account_id);

CREATE TABLE privacy_withdrawal (
    site_id uuid NOT NULL,
    library_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (site_id, library_id),
    FOREIGN KEY (site_id, library_id) REFERENCES library_binding,
    FOREIGN KEY (site_id, actor_id) REFERENCES site_member
);

CREATE TABLE withdrawn_object (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    release_id uuid NOT NULL,
    sha256 text NOT NULL,
    object_deleted_at timestamptz,
    cdn_purged_at timestamptz,
    retry_at timestamptz NOT NULL DEFAULT now(),
    attempts integer NOT NULL DEFAULT 0,
    PRIMARY KEY (site_id, gallery_id, release_id, sha256),
    FOREIGN KEY (site_id, gallery_id, release_id, sha256) REFERENCES object_upload
);

CREATE TABLE review (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    release_id uuid NOT NULL,
    reviewer_id uuid NOT NULL,
    manifest_sha256 text NOT NULL,
    decision text NOT NULL CHECK (decision IN ('approve', 'reject')),
    recorded_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (site_id, gallery_id, release_id),
    FOREIGN KEY (site_id, gallery_id, release_id) REFERENCES release,
    FOREIGN KEY (site_id, reviewer_id) REFERENCES site_member
);

CREATE TABLE publication (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    revision bigint NOT NULL,
    operation_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    action text NOT NULL CHECK (action IN ('publish', 'rollback', 'unpublish')),
    from_release_id uuid,
    to_release_id uuid,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (site_id, gallery_id, revision),
    UNIQUE (site_id, gallery_id, operation_id),
    FOREIGN KEY (site_id, gallery_id) REFERENCES gallery,
    FOREIGN KEY (site_id, gallery_id, from_release_id) REFERENCES release,
    FOREIGN KEY (site_id, gallery_id, to_release_id) REFERENCES release,
    FOREIGN KEY (site_id, actor_id) REFERENCES site_member
);

CREATE TABLE audit_event (
    id uuid PRIMARY KEY,
    site_id uuid NOT NULL REFERENCES site,
    actor_id uuid NOT NULL,
    event text NOT NULL,
    target_id uuid NOT NULL,
    operation_id uuid,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (site_id, actor_id) REFERENCES site_member
);
CREATE INDEX audit_event_site_time ON audit_event (site_id, recorded_at DESC);
CREATE INDEX export_source ON library_export_grant (source_site_id, source_library_id);
CREATE INDEX release_item_source ON release_item (site_id, library_id);
CREATE INDEX withdrawal_cleanup ON withdrawn_object (retry_at)
    WHERE object_deleted_at IS NULL OR cdn_purged_at IS NULL;

CREATE FUNCTION preserve_release() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Release snapshots are immutable';
    END IF;
    IF (OLD.site_id, OLD.gallery_id, OLD.id, OLD.author_id, OLD.client_release_id,
        OLD.expected_revision, OLD.manifest_bytes, OLD.manifest_sha256, OLD.reserved_bytes)
        IS DISTINCT FROM
       (NEW.site_id, NEW.gallery_id, NEW.id, NEW.author_id, NEW.client_release_id,
        NEW.expected_revision, NEW.manifest_bytes, NEW.manifest_sha256, NEW.reserved_bytes) THEN
        RAISE EXCEPTION 'Release snapshots are immutable';
    END IF;
    IF OLD.state <> NEW.state AND NOT (
        (OLD.state = 'uploading' AND NEW.state IN ('pending_review', 'invalid', 'expired'))
        OR (OLD.state = 'pending_review' AND NEW.state IN ('approved', 'rejected'))
    ) THEN
        RAISE EXCEPTION 'Invalid release state transition';
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'History records are append-only';
END $$;

CREATE TRIGGER release_immutable BEFORE UPDATE OR DELETE ON release
    FOR EACH ROW EXECUTE FUNCTION preserve_release();
CREATE TRIGGER release_library_immutable BEFORE UPDATE OR DELETE ON release_library
    FOR EACH ROW EXECUTE FUNCTION append_only();
CREATE TRIGGER release_item_immutable BEFORE UPDATE OR DELETE ON release_item
    FOR EACH ROW EXECUTE FUNCTION append_only();
CREATE TRIGGER release_part_immutable BEFORE UPDATE OR DELETE ON release_part
    FOR EACH ROW EXECUTE FUNCTION append_only();
CREATE TRIGGER review_immutable BEFORE UPDATE OR DELETE ON review
    FOR EACH ROW EXECUTE FUNCTION append_only();
CREATE TRIGGER publication_immutable BEFORE UPDATE OR DELETE ON publication
    FOR EACH ROW EXECUTE FUNCTION append_only();
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON audit_event
    FOR EACH ROW EXECUTE FUNCTION append_only();
CREATE TRIGGER privacy_withdrawal_immutable BEFORE UPDATE OR DELETE ON privacy_withdrawal
    FOR EACH ROW EXECUTE FUNCTION append_only();
