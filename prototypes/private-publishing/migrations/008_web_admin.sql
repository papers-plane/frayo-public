ALTER TABLE site ADD COLUMN name text NOT NULL DEFAULT '';
ALTER TABLE site ADD COLUMN description text NOT NULL DEFAULT '';
ALTER TABLE site ADD COLUMN active boolean NOT NULL DEFAULT true;
ALTER TABLE gallery ADD COLUMN name text NOT NULL DEFAULT '';
ALTER TABLE gallery ADD COLUMN description text NOT NULL DEFAULT '';
ALTER TABLE gallery ADD COLUMN active boolean NOT NULL DEFAULT true;
ALTER TABLE gallery ADD COLUMN position integer NOT NULL DEFAULT 0;
ALTER TABLE gallery ADD COLUMN cover_item_id uuid;
ALTER TABLE review ADD COLUMN reason text NOT NULL DEFAULT '';
ALTER TABLE release ADD COLUMN created_at timestamptz;
ALTER TABLE release ADD COLUMN audience_at_creation text CHECK (audience_at_creation IN ('public','friends'));
UPDATE release SET created_at=upload_expires_at - interval '1 hour' WHERE created_at IS NULL;
ALTER TABLE release ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE release ALTER COLUMN created_at SET NOT NULL;

CREATE FUNCTION preserve_release_admin_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (OLD.audience_at_creation,OLD.created_at) IS DISTINCT FROM (NEW.audience_at_creation,NEW.created_at) THEN
        RAISE EXCEPTION 'Release target and timestamps are immutable';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER release_admin_identity_guard BEFORE UPDATE ON release
    FOR EACH ROW EXECUTE FUNCTION preserve_release_admin_identity();

CREATE TABLE web_account (
    account_id uuid PRIMARY KEY REFERENCES account,
    login text NOT NULL UNIQUE,
    salt bytea NOT NULL,
    password_hash bytea NOT NULL,
    enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE web_session (
    digest bytea PRIMARY KEY CHECK (octet_length(digest)=32),
    actor_id uuid NOT NULL REFERENCES account,
    expires_at timestamptz NOT NULL
);
CREATE INDEX web_session_expiry ON web_session(expires_at);
CREATE TABLE web_login_limit (
    singleton boolean PRIMARY KEY CHECK (singleton),
    failures integer NOT NULL DEFAULT 0,
    retry_until timestamptz
);
INSERT INTO web_login_limit(singleton) VALUES(true);
CREATE TABLE web_security_event (
    id uuid PRIMARY KEY,
    actor_id uuid REFERENCES account,
    event text NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER web_security_event_immutable BEFORE UPDATE OR DELETE ON web_security_event
    FOR EACH ROW EXECUTE FUNCTION append_only();

CREATE TABLE item_review (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    release_id uuid NOT NULL,
    item_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    decision text NOT NULL CHECK (decision IN ('approve','reject')),
    reason text NOT NULL DEFAULT '',
    recorded_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (site_id,gallery_id,release_id,item_id,actor_id),
    FOREIGN KEY (site_id,gallery_id,release_id,item_id) REFERENCES release_item,
    FOREIGN KEY (site_id,actor_id) REFERENCES site_member
);
CREATE TABLE release_withdrawal (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    release_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    reason text NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (site_id,gallery_id,release_id),
    FOREIGN KEY (site_id,gallery_id,release_id) REFERENCES release,
    FOREIGN KEY (site_id,actor_id) REFERENCES site_member
);
CREATE TRIGGER release_withdrawal_immutable BEFORE UPDATE OR DELETE ON release_withdrawal
    FOR EACH ROW EXECUTE FUNCTION append_only();

CREATE FUNCTION require_publishable_pointer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.current_release_id IS NOT NULL
       AND NEW.current_release_id IS DISTINCT FROM OLD.current_release_id
       AND EXISTS (SELECT 1 FROM release_withdrawal
           WHERE (site_id,gallery_id,release_id)=(NEW.site_id,NEW.id,NEW.current_release_id)) THEN
        RAISE EXCEPTION 'A withdrawn release cannot become current';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER gallery_withdrawal_guard BEFORE UPDATE OF current_release_id ON gallery
    FOR EACH ROW EXECUTE FUNCTION require_publishable_pointer();

CREATE INDEX admin_release_time ON release(site_id,gallery_id,created_at DESC,id);
CREATE INDEX admin_publication_release ON publication(site_id,gallery_id,to_release_id);
CREATE INDEX admin_membership ON site_member(account_id,site_id);
CREATE TABLE admin_photo_label (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    release_id uuid NOT NULL,
    item_id uuid NOT NULL,
    name text NOT NULL,
    PRIMARY KEY (site_id,gallery_id,release_id,item_id),
    FOREIGN KEY (site_id,gallery_id,release_id,item_id) REFERENCES release_item
);
CREATE TABLE web_draft (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    id uuid NOT NULL,
    owner_id uuid NOT NULL,
    name text NOT NULL,
    items jsonb NOT NULL,
    audience text NOT NULL CHECK (audience IN ('public','friends')),
    release_id uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (site_id,gallery_id,id),
    FOREIGN KEY (site_id,gallery_id) REFERENCES gallery,
    FOREIGN KEY (site_id,owner_id) REFERENCES site_member,
    FOREIGN KEY (site_id,gallery_id,release_id) REFERENCES release
);

CREATE TABLE release_origin (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    release_id uuid NOT NULL,
    source_gallery_id uuid NOT NULL,
    source_release_id uuid NOT NULL,
    PRIMARY KEY (site_id,gallery_id,release_id,source_gallery_id,source_release_id),
    FOREIGN KEY (site_id,gallery_id,release_id) REFERENCES release,
    FOREIGN KEY (site_id,source_gallery_id,source_release_id) REFERENCES release,
    CHECK (release_id<>source_release_id)
);
CREATE INDEX release_origin_source ON release_origin(site_id,source_gallery_id,source_release_id);
CREATE TRIGGER release_origin_immutable BEFORE UPDATE OR DELETE ON release_origin
    FOR EACH ROW EXECUTE FUNCTION append_only();
