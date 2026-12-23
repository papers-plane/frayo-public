CREATE TABLE gallery_publication_theme (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    theme_id text NOT NULL,
    version text NOT NULL,
    PRIMARY KEY (site_id, gallery_id),
    FOREIGN KEY (site_id, gallery_id) REFERENCES gallery(site_id, id)
);

CREATE TABLE release_theme (
    site_id uuid NOT NULL,
    gallery_id uuid NOT NULL,
    release_id uuid NOT NULL,
    definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
    digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
    chapters jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(chapters) = 'array' AND jsonb_array_length(chapters) <= 100),
    sealed boolean NOT NULL DEFAULT false,
    PRIMARY KEY (site_id, gallery_id, release_id),
    FOREIGN KEY (site_id, gallery_id, release_id) REFERENCES release(site_id, gallery_id, id)
);

CREATE FUNCTION guard_release_theme() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.sealed OR NOT EXISTS (
            SELECT 1 FROM release WHERE (site_id, gallery_id, id) = (NEW.site_id, NEW.gallery_id, NEW.release_id)
                AND state = 'uploading'
        ) THEN RAISE EXCEPTION 'Themes can only be captured in a new release'; END IF;
        RETURN NEW;
    END IF;
    IF TG_OP = 'DELETE' OR OLD.sealed THEN RAISE EXCEPTION 'Release theme is immutable'; END IF;
    IF (OLD.site_id, OLD.gallery_id, OLD.release_id, OLD.definition, OLD.digest)
        IS DISTINCT FROM (NEW.site_id, NEW.gallery_id, NEW.release_id, NEW.definition, NEW.digest) THEN
        RAISE EXCEPTION 'Release theme identity is immutable';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER release_theme_immutable BEFORE INSERT OR UPDATE OR DELETE ON release_theme
FOR EACH ROW EXECUTE FUNCTION guard_release_theme();
