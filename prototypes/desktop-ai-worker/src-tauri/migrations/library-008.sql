CREATE TABLE semantic_resume (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    batch INTEGER NOT NULL CHECK (batch BETWEEN 1 AND 8),
    retry INTEGER NOT NULL CHECK (retry IN (0, 1)),
    scope TEXT CHECK (scope IS NULL OR json_valid(scope))
);
PRAGMA user_version=8;
