CREATE FUNCTION require_open_manifest() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM release
    WHERE (site_id, gallery_id, id) = (NEW.site_id, NEW.gallery_id, NEW.release_id)
      AND state = 'uploading'
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Manifest rows can only be registered while uploading';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER release_library_sealed BEFORE INSERT ON release_library
    FOR EACH ROW EXECUTE FUNCTION require_open_manifest();
CREATE TRIGGER release_item_sealed BEFORE INSERT ON release_item
    FOR EACH ROW EXECUTE FUNCTION require_open_manifest();
CREATE TRIGGER release_part_sealed BEFORE INSERT ON release_part
    FOR EACH ROW EXECUTE FUNCTION require_open_manifest();

CREATE FUNCTION preserve_verified_object() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Object verification history cannot be removed';
    END IF;
    IF OLD.verified OR
        (OLD.site_id, OLD.gallery_id, OLD.release_id, OLD.sha256, OLD.object_key, OLD.s3_upload_id)
        IS DISTINCT FROM
        (NEW.site_id, NEW.gallery_id, NEW.release_id, NEW.sha256, NEW.object_key, NEW.s3_upload_id)
    THEN
        RAISE EXCEPTION 'Object identity is immutable';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER object_identity_immutable BEFORE UPDATE OR DELETE ON object_upload
    FOR EACH ROW EXECUTE FUNCTION preserve_verified_object();
