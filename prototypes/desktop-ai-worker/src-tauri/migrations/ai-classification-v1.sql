-- Optional catalog extension. Keep v008 usable by older readers.
CREATE TABLE IF NOT EXISTS ai_tone_v1(sha BLOB PRIMARY KEY, tags TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS ai_suggestions_v1(
 space TEXT, revision TEXT, sha BLOB, scores TEXT NOT NULL, created INTEGER NOT NULL,
 PRIMARY KEY(space,revision,sha)
) WITHOUT ROWID;
