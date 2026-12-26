"""Readiness checks derived from Round 02."""
import json
import os
import sys
from urllib.request import ProxyHandler, build_opener
from api.db import connect
from api.storage import storage_client


def api_health():
    from staging import check_schema, configure_database

    configure_database()
    check_schema()
    client, bucket = storage_client()
    try:
        client.head_bucket(Bucket=bucket)
    finally:
        client.close()
    with build_opener(ProxyHandler({})).open("http://127.0.0.1:8080/api/v1/capabilities", timeout=3) as response:
        caps = json.load(response)
        if 5 not in caps["manifestVersions"] or caps.get("creativeSiteVersion") != 1:
            raise RuntimeError("Missing Creative v5 reader")


def worker_health():
    with connect() as db:
        heartbeat = db.execute("""
            SELECT 1 FROM procrastinate_workers
            WHERE last_heartbeat >= clock_timestamp() - interval '30 seconds' LIMIT 1
        """).fetchone()
    if not heartbeat or not os.access(os.environ["FRAYO_MEDIA_CACHE"], os.W_OK):
        raise RuntimeError("Missing fresh queue heartbeat or writable derived-cache volume")


if __name__ == "__main__":
    {"api-health": api_health, "worker-health": worker_health}[sys.argv[1]]()
