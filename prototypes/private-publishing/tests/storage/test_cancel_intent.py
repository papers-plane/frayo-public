"""Exercise cancellation through ASGI on a fresh, disposable PostgreSQL cluster.

Set FRAYO_TEST_PG_BIN to the directory containing initdb and pg_ctl.
No externally supplied database or HTTP address is accepted.
"""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
from tempfile import TemporaryDirectory
from threading import Barrier
from uuid import uuid4

import psycopg
from psycopg.conninfo import make_conninfo
import pytest

from api import db
from api.main import app


@pytest.fixture
def cluster(monkeypatch):
    location = os.environ.get("FRAYO_TEST_PG_BIN")
    if location is None:
        pytest.skip("Set FRAYO_TEST_PG_BIN to run the isolated database integration test")
    binaries = Path(location)
    assert binaries.is_absolute()
    for key in list(os.environ):
        if key.startswith(("PG", "FRAYO_PROTO_")):
            monkeypatch.delenv(key)
    monkeypatch.setenv("FRAYO_MODE", "self-hosted")
    with TemporaryDirectory(prefix="cancel-test-") as directory:
        root = Path(directory)
        data = root / "data"
        user = "qa_" + secrets.token_hex(8)
        password = secrets.token_hex(32)
        pwfile = root / "initial"
        pwfile.write_text(password + "\n", encoding="ascii")
        subprocess.run([binaries / "initdb", "-D", data, "-U", user, "-A", "scram-sha-256",
                        "--no-locale", "-E", "UTF8", f"--pwfile={pwfile}"], check=True)
        pwfile.unlink()
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        with (data / "postgresql.conf").open("a", encoding="ascii") as config:
            config.write(f"\nlisten_addresses='127.0.0.1'\nport={port}\nunix_socket_directories=''\n")

        def control(action):
            subprocess.run([binaries / "pg_ctl", "-D", data, "-l", root / "log",
                            "-w", "-t", "30", action], check=True)

        control("start")
        try:
            credentials = dict(host="127.0.0.1", port=port, user=user, password=password,
                               connect_timeout=3, sslmode="disable")
            with psycopg.connect(dbname="postgres", autocommit=True, **credentials) as conn:
                assert Path(conn.execute("SHOW data_directory").fetchone()[0]).samefile(data)
                conn.execute("CREATE DATABASE frayo_proto_cancel_test")
            monkeypatch.setenv("FRAYO_PROTO_DSN", make_conninfo(dbname="frayo_proto_cancel_test", **credentials))
            db.migrate()
            def restart(*, restore_copy=False):
                nonlocal data
                if not restore_copy:
                    control("restart")
                    return
                # Use only this test's private cluster, never a caller-supplied data directory.
                assert data == root / "data" and not data.is_symlink()
                control("stop")
                try:
                    backup = shutil.copytree(data, root / "cold-backup")
                    data = shutil.copytree(backup, root / "fresh-volume")
                finally:
                    control("start")
                with psycopg.connect(dbname="postgres", **credentials) as restored:
                    assert Path(restored.execute("SHOW data_directory").fetchone()[0]).samefile(data)

            yield restart
        finally:
            control("stop")


async def post(path, authorization, body=b"", disconnect=False):
    """Run the actual API router without opening an HTTP listener."""
    headers = {"authorization": authorization, "content-type": "application/json",
               "x-manifest-sha256": sha256(body).hexdigest()}
    events = []
    request = {"type": "http.request", "body": body, "more_body": False}

    async def receive():
        nonlocal request
        if request is not None:
            value, request = request, None
            return value
        await asyncio.Event().wait()

    async def send(message):
        if disconnect and message["type"] == "http.response.start":
            assert message["status"] == 201
            raise BrokenPipeError("simulated disconnect before response delivery")
        events.append(message)

    await app({"type": "http", "asgi": {"version": "3.0", "spec_version": "2.4"},
               "http_version": "1.1", "scheme": "http", "method": "POST", "path": path,
               "query_string": b"", "headers": [(k.encode(), v.encode()) for k, v in headers.items()]},
              receive, send)
    return events[0]["status"], json.loads(b"".join(e.get("body", b"") for e in events))


def test_durable_desktop_cancellation(cluster):
    site, gallery, other, owner, library = (uuid4() for _ in range(5))
    devices = [secrets.token_hex(32) for _ in range(3)]
    auth, second, revoked = ["Bearer " + value for value in devices]
    with db.connect() as conn:
        conn.execute("INSERT INTO account VALUES (%s)", (owner,))
        conn.execute("INSERT INTO site(id,upload_budget_bytes) VALUES (%s,100)", (site,))
        conn.execute("INSERT INTO site_member VALUES (%s,%s,'owner')", (site, owner))
        conn.execute("INSERT INTO library_binding(site_id,id,owner_id,local_library_id) VALUES (%s,%s,%s,%s)",
                     (site, library, owner, uuid4()))
        for target in (gallery, other):
            conn.execute("INSERT INTO gallery(site_id,id,slug) VALUES (%s,%s,%s)", (site, target, target.hex))
            conn.execute("INSERT INTO gallery_library(site_id,gallery_id,library_id) VALUES (%s,%s,%s)",
                         (site, target, library))
        for index, value in enumerate(devices):
            conn.execute("""INSERT INTO paired_device(id,account_id,label,token_hash,expires_at,revoked_at)
                            VALUES (%s,%s,'qa',%s,now()+interval '1 hour',CASE WHEN %s THEN now() END)""",
                         (uuid4(), owner, sha256(value.encode()).digest(), index == 2))

    def endpoint(target):
        return f"/api/v1/sites/{site}/galleries/{target}/releases"

    def cancel(key, who=auth, target=gallery):
        return asyncio.run(post(f"{endpoint(target)}/client/{key}/cancel", who))

    def create(key, who=auth, disconnect=False):
        digest = sha256(b"x" * 100).hexdigest()
        payload = dict(schemaVersion=2, audience="public", expectedGalleryRevision=0,
                       clientReleaseId=key, siteId=site, galleryId=gallery,
                       parts=[dict(sha256=digest, bytes=100, width=1, height=1, mime="image/jpeg")],
                       items=[dict(id=key, libraryBindingId=library, caption="", tags=[],
                                   renditions=dict(display=digest, thumbnail=digest, full=digest))])
        return asyncio.run(post(endpoint(gallery), who, json.dumps(payload, default=str).encode(), disconnect))

    def counts():
        with db.connect() as conn:
            return conn.execute("""SELECT (SELECT count(*) FROM desktop_cancel_intent) AS intents,
                count(*) AS releases, coalesce(sum(reserved_bytes) FILTER
                (WHERE state IN ('uploading','pending_review','approved','rejected')),0) AS used
                FROM release""").fetchone()

    expired = (200, {"state": "expired"})
    early = uuid4()
    assert cancel(early, "")[0] == cancel(early, revoked)[0] == 401
    assert counts() == dict(intents=0, releases=0, used=0)
    assert cancel(early) == cancel(early) == expired
    cluster()  # The cancel acknowledgement and all process-local state may be lost.
    assert create(early) == (409, {"detail": "This upload was cancelled"})
    assert counts() == dict(intents=1, releases=0, used=0)
    assert create(early, second)[0] == 201  # Intent scoped to the original paired device.
    assert cancel(early)[0] == 404
    assert cancel(early, second) == expired

    lost = uuid4()
    assert cancel(lost, target=other) == expired
    with pytest.raises(BrokenPipeError, match="simulated disconnect"):
        create(lost, disconnect=True)
    cluster()
    assert create(lost)[0] == 200
    assert create(uuid4()) == (409, {"detail": "Site upload budget exceeded"})
    assert cancel(lost, second)[0] == 404
    assert cancel(lost, target=other) == expired
    assert counts() == dict(intents=2, releases=2, used=100)
    assert cancel(lost) == cancel(lost) == expired
    status, receipt = create(lost)
    assert status == 200 and receipt["state"] == "expired" and not receipt["missingParts"]
    assert counts() == dict(intents=2, releases=2, used=0)

    # Concurrent creation either commits first and is expired or observes a durable intent.
    with ThreadPoolExecutor(max_workers=2) as pool:
        for _ in range(4):
            key = uuid4()
            ready = Barrier(2, timeout=10)

            def invoke(operation):
                ready.wait()
                return operation(key)

            creation, cancellation = list(pool.map(invoke, (create, cancel)))
            assert cancellation == expired
            assert creation[0] == 201 or creation == (409, {"detail": "This upload was cancelled"})
            assert counts()["used"] == 0
    assert create(uuid4())[0] == 201  # Explicit new publication can reserve the whole budget.
    assert counts()["used"] == 100
