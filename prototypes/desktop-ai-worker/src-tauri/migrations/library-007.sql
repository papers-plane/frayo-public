-- Remember displaced identities even when the original path is overwritten
-- and the unreferenced analysis row is collected. No source files are touched.
CREATE TABLE photo_history (
    root_id INTEGER NOT NULL REFERENCES roots(id),
    path TEXT NOT NULL,
    sha256 BLOB NOT NULL CHECK(length(sha256)=32),
    PRIMARY KEY(root_id,path,sha256)
) STRICT, WITHOUT ROWID;

INSERT INTO photo_history
SELECT p.root_id,p.path,a.sha256 FROM photos p JOIN analysis a ON a.id=p.analysis_id
WHERE p.state='missing' AND a.sha256 IS NOT NULL;

CREATE TRIGGER remember_location BEFORE UPDATE ON photos
WHEN OLD.state IN ('valid','unavailable') AND
     (NEW.state IN ('missing','invalid') OR NEW.analysis_id IS NOT OLD.analysis_id)
BEGIN
    INSERT INTO photo_history
    SELECT OLD.root_id,OLD.path,sha256 FROM analysis WHERE id=OLD.analysis_id AND sha256 IS NOT NULL
    ON CONFLICT DO NOTHING;
END;
PRAGMA user_version=7;
