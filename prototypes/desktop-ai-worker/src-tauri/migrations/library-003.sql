CREATE TABLE review (
    sha BLOB PRIMARY KEY CHECK(length(sha)=32),
    inbox INTEGER NOT NULL DEFAULT 1,
    flag TEXT NOT NULL DEFAULT 'unmarked' CHECK(flag IN ('unmarked','keep','reject')),
    stars INTEGER NOT NULL DEFAULT 0 CHECK(stars BETWEEN 0 AND 5),
    favorite INTEGER NOT NULL DEFAULT 0,
    tags TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags))
) STRICT;
-- Existing content stays unreviewed until explicitly admitted.
INSERT OR IGNORE INTO review(sha,inbox)
SELECT a.sha256,0 FROM photos p JOIN analysis a ON a.id=p.analysis_id WHERE a.sha256 IS NOT NULL;
CREATE TRIGGER admit_new AFTER INSERT ON photos WHEN NEW.state='valid' BEGIN
    INSERT OR IGNORE INTO review(sha) SELECT sha256 FROM analysis WHERE id=NEW.analysis_id AND sha256 IS NOT NULL ON CONFLICT(sha) DO NOTHING;
END;
CREATE TRIGGER admit_changed AFTER UPDATE OF analysis_id,state ON photos WHEN NEW.state='valid' BEGIN
    INSERT OR IGNORE INTO review(sha) SELECT sha256 FROM analysis WHERE id=NEW.analysis_id AND sha256 IS NOT NULL ON CONFLICT(sha) DO NOTHING;
END;
CREATE TABLE curated(sha BLOB PRIMARY KEY REFERENCES review(sha), position INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '') STRICT;
CREATE TABLE topics(name TEXT PRIMARY KEY,cover BLOB REFERENCES curated(sha) ON DELETE SET NULL) STRICT;
CREATE TABLE memberships(sha BLOB REFERENCES curated(sha) ON DELETE CASCADE, topic TEXT REFERENCES topics(name), PRIMARY KEY(sha,topic)) STRICT;
CREATE TABLE drafts(id INTEGER PRIMARY KEY, sha BLOB NOT NULL REFERENCES review(sha),site TEXT NOT NULL,gallery TEXT NOT NULL,
 audience TEXT NOT NULL CHECK(audience IN ('Friends','Public')), gps TEXT NOT NULL CHECK(gps IN ('strip','keep')),
 exif TEXT NOT NULL CHECK(exif IN ('strip','keep')), UNIQUE(sha,site,gallery)) STRICT;
CREATE TABLE ai_runs(sha BLOB REFERENCES review(sha),provider TEXT,model TEXT,state TEXT NOT NULL
    CHECK(state IN ('queued','running','complete','failed')), PRIMARY KEY(sha,provider,model)) STRICT;
CREATE TABLE recommendations(sha BLOB PRIMARY KEY REFERENCES review(sha),provider TEXT NOT NULL,status TEXT NOT NULL,reason TEXT NOT NULL) STRICT;
CREATE TABLE publications(sha BLOB NOT NULL REFERENCES review(sha),site TEXT NOT NULL,gallery TEXT NOT NULL,version TEXT NOT NULL,
 audience TEXT NOT NULL CHECK(audience IN ('Friends','Public')),status TEXT NOT NULL CHECK(status IN ('published','withdrawn')),PRIMARY KEY(sha,site,gallery,version)) STRICT;
CREATE TABLE undo_review(batch INTEGER,sha BLOB,inbox INTEGER,flag TEXT,stars INTEGER,favorite INTEGER,tags TEXT,PRIMARY KEY(batch,sha)) STRICT;
PRAGMA user_version=3;
