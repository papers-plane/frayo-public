import hashlib
import os
from pathlib import Path

import psycopg
from psycopg.conninfo import conninfo_to_dict
from psycopg.rows import dict_row


def connect():
    dsn = os.environ["FRAYO_PROTO_DSN"]
    options = conninfo_to_dict(dsn)
    permitted_db = (
        options.get("host") == "127.0.0.1"
        or (
            os.environ.get("FRAYO_PROTO_DB_NETWORK") == "staging-compose"
            and options.get("host") == "postgres"
            and options.get("dbname") == "frayo_proto_staging"
        )
    )
    if (
        not permitted_db
        or not options.get("dbname", "").startswith("frayo_proto_")
        or {"hostaddr", "service"} & options.keys()
        or os.environ.get("PGHOSTADDR")
        or os.environ.get("PGSERVICE")
    ):
        raise ValueError("Use the isolated Compose database or an explicit loopback prototype DSN")
    return psycopg.connect(dsn, connect_timeout=3, row_factory=dict_row)


def migrate():
    directory = Path(__file__).resolve().parents[1] / "migrations"
    with connect() as connection:
        connection.execute("SELECT pg_advisory_xact_lock(42)")
        connection.execute("""
            CREATE TABLE IF NOT EXISTS schema_migration (
                name text PRIMARY KEY, sha256 text NOT NULL
            )
        """)
        for migration in sorted(directory.glob("*.sql")):
            content = migration.read_bytes()
            digest = hashlib.sha256(content).hexdigest()
            applied = connection.execute(
                "SELECT sha256 FROM schema_migration WHERE name = %s", (migration.name,)
            ).fetchone()
            if applied:
                if applied["sha256"] != digest:
                    raise ValueError(f"Applied migration has changed: {migration.name}")
                continue
            connection.execute(content.decode("utf-8"))
            connection.execute(
                "INSERT INTO schema_migration VALUES (%s, %s)", (migration.name, digest)
            )


if __name__ == "__main__":
    migrate()
