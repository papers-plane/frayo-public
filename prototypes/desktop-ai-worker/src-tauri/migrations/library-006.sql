ALTER TABLE drafts RENAME TO drafts_v5;
CREATE TABLE drafts (
 id INTEGER PRIMARY KEY, sha BLOB NOT NULL REFERENCES review(sha), site TEXT NOT NULL,
 gallery TEXT NOT NULL, audience TEXT NOT NULL CHECK(audience IN ('Friends','Public')),
 gps TEXT NOT NULL CHECK(gps IN ('strip','keep')), exif TEXT NOT NULL CHECK(exif IN ('strip','keep')),
 origin TEXT NOT NULL DEFAULT '', account TEXT NOT NULL DEFAULT '', binding TEXT NOT NULL DEFAULT '',
 UNIQUE(sha,origin,account,site,gallery)
) STRICT;
INSERT INTO drafts(id,sha,site,gallery,audience,gps,exif)
 SELECT id,sha,site,gallery,audience,gps,exif FROM drafts_v5;
-- Retain the pre-upgrade snapshot alongside the catalog backup.
CREATE TABLE draft_audience_history(
 id INTEGER PRIMARY KEY, draft_id INTEGER NOT NULL REFERENCES drafts(id), old_audience TEXT NOT NULL,
 new_audience TEXT NOT NULL, changed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;
CREATE TRIGGER draft_audience_change AFTER UPDATE OF audience ON drafts WHEN OLD.audience<>NEW.audience BEGIN
 INSERT INTO draft_audience_history(draft_id,old_audience,new_audience) VALUES(NEW.id,OLD.audience,NEW.audience);
END;
PRAGMA user_version=6;
