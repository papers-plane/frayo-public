-- Existing releases retain their previously agreed publication behavior.
ALTER TABLE release ADD COLUMN media_profile_hash text REFERENCES media_profile(profile_hash);

INSERT INTO media_profile (profile_hash, profile) VALUES (
    '4355f1a30e9e369a469608e5ac4205129486d214ea9c8679078b84ba490d23e1',
    '{"cmykPolicy":"require-icc-convert-to-srgb","engine":"pillow","format":"jpeg","iccPolicy":"convert-to-srgb-or-strip","jpegQuality":82,"jpegSubsampling":"4:2:0","maxInputBytes":52428800,"maxInputEdge":12000,"maxInputPixels":40000000,"maxMemoryBytes":536870912,"maxOutputBytes":12582912,"profileVersion":2,"resize":"lanczos-reducing-gap-2","roles":{"display":1280,"full":2560,"thumbnail":480},"stripMetadata":true,"thumbHashVersion":1}'::jsonb
);

CREATE FUNCTION preserve_release_media_profile() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Release media profile is immutable';
END $$;

CREATE TRIGGER release_media_profile_immutable
    BEFORE UPDATE OF media_profile_hash ON release FOR EACH ROW
    WHEN (OLD.media_profile_hash IS DISTINCT FROM NEW.media_profile_hash)
    EXECUTE FUNCTION preserve_release_media_profile();
