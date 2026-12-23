CREATE TABLE semantic_vectors(
 space TEXT NOT NULL, sha BLOB NOT NULL CHECK(length(sha)=32),
 dimension INTEGER NOT NULL CHECK(dimension>0), vector BLOB NOT NULL CHECK(length(vector)=dimension*4),
 generated INTEGER NOT NULL DEFAULT(unixepoch()), PRIMARY KEY(space,sha)
) STRICT, WITHOUT ROWID;
CREATE TABLE semantic_failures(space TEXT NOT NULL,sha BLOB NOT NULL,reason TEXT NOT NULL,PRIMARY KEY(space,sha)) STRICT, WITHOUT ROWID;
CREATE VIEW semantic_assets AS
SELECT a.sha256 AS sha,p.root_id,p.path,r.path AS directory,r.identity,a.orientation
FROM photos p JOIN roots r ON r.id=p.root_id AND r.bound=1
JOIN analysis a ON a.id=p.analysis_id WHERE p.state='valid' AND a.sha256 IS NOT NULL;
PRAGMA user_version=5;
