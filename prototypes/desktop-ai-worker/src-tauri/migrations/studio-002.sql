CREATE TABLE IF NOT EXISTS shared_albums (
    album TEXT PRIMARY KEY,
    library TEXT NOT NULL,
    revision INTEGER NOT NULL,
    body TEXT NOT NULL CHECK(json_valid(body))
) STRICT;
