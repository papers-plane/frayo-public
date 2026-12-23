CREATE TABLE libraries (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL
) STRICT;

CREATE TABLE selection (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    library_id TEXT NOT NULL REFERENCES libraries(id)
) STRICT;

PRAGMA user_version = 1;
