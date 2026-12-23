CREATE TABLE catalog_identity (id TEXT PRIMARY KEY) STRICT;

CREATE TABLE roots (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    identity TEXT NOT NULL,
    bound INTEGER NOT NULL DEFAULT 1 CHECK (bound IN (0, 1)),
    attempt INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'ready'
        CHECK (status IN ('ready', 'scanning', 'paused', 'offline', 'error', 'complete')),
    message TEXT,
    skipped INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE photos (
    root_id INTEGER NOT NULL REFERENCES roots(id),
    path TEXT NOT NULL,
    size INTEGER,
    fingerprint TEXT,
    format TEXT,
    state TEXT NOT NULL CHECK (state IN ('valid', 'invalid', 'unavailable', 'missing')),
    PRIMARY KEY (root_id, path)
) STRICT;

CREATE TABLE pending (
    root_id INTEGER NOT NULL REFERENCES roots(id),
    path TEXT NOT NULL,
    size INTEGER,
    fingerprint TEXT,
    format TEXT,
    state TEXT NOT NULL CHECK (state IN ('valid', 'invalid', 'unavailable')),
    attempt INTEGER NOT NULL,
    PRIMARY KEY (root_id, path)
) STRICT;

CREATE INDEX pending_attempt ON pending(root_id, attempt);

PRAGMA user_version = 1;
