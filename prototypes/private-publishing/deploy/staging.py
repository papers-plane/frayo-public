"""Isolated Linux staging entry point. The standard prototype CLI remains loopback-only."""
import argparse
import os
from getpass import getpass
from hashlib import sha256
from ipaddress import IPv4Address
from pathlib import Path
from urllib.request import urlopen
from uuid import uuid4

import uvicorn
from psycopg.conninfo import make_conninfo

from api.db import connect, migrate
from api.devices import enroll
from api.storage import missing, storage_client
from botocore.exceptions import ClientError


def configure_database():
    os.environ["FRAYO_PROTO_DSN"] = make_conninfo(
        host="postgres", dbname="frayo_proto_staging", user="frayo_app",
        password=os.environ["FRAYO_DB_PASSWORD"],
    )
    os.environ["FRAYO_PROTO_DB_NETWORK"] = "staging-compose"


def init_owner(login, gallery):
    password = getpass("New owner password (12–256 characters): ")
    if password != getpass("Repeat password: "):
        raise SystemExit("Passwords do not match")
    with connect() as db:
        db.execute("SELECT pg_advisory_xact_lock(640716)")
        if db.execute("SELECT 1 FROM desktop_owner").fetchone():
            raise SystemExit("Owner already configured")
        owner, site, gallery_id = uuid4(), uuid4(), uuid4()
        db.execute("INSERT INTO account VALUES (%s)", (owner,))
        enroll(db, owner, login, password)
        db.execute("INSERT INTO site VALUES (%s, %s)", (site, 512 * 1024 * 1024))
        db.execute("INSERT INTO site_member VALUES (%s, %s, 'owner')", (site, owner))
        db.execute("INSERT INTO gallery(site_id,id,slug,audience) VALUES (%s,%s,%s,'friends')",
                   (site, gallery_id, gallery))
    print(f"Site ID {site}\nGallery ID {gallery_id}")


def check_schema():
    migrations = Path(__file__).with_name("migrations")
    expected = {file.name: sha256(file.read_bytes()).hexdigest()
                for file in migrations.glob("*.sql")}
    with connect() as db:
        actual = {row["name"]: row["sha256"]
                  for row in db.execute("SELECT name, sha256 FROM schema_migration")}
    if not expected or actual != expected:
        raise SystemExit("Database migrations differ from the selected release")


def init_storage():
    client, bucket = storage_client()
    try:
        client.head_bucket(Bucket=bucket)
    except ClientError as error:
        if not missing(error):
            raise
        client.create_bucket(Bucket=bucket)


def init_upload_target():
    with connect() as db:
        db.execute("SELECT pg_advisory_xact_lock(640716)")
        owner = db.execute("SELECT account_id FROM desktop_owner").fetchone()
        if not owner:
            raise SystemExit("Existing staging owner required")
        owner = owner["account_id"]
        prior = db.execute("""SELECT g.site_id,g.id FROM gallery g JOIN site_member m
                ON m.site_id=g.site_id WHERE m.account_id=%s AND m.role='owner'
                AND g.slug='e2e2-fixtures' AND g.audience='friends'""", (owner,)).fetchall()
        if len(prior)>1:
            raise SystemExit("Multiple test Gallery matches")
        if prior:
            site, gallery = prior[0]["site_id"], prior[0]["id"]
        else:
            site, gallery = uuid4(),uuid4()
            isolated_site, isolated_gallery = uuid4(),uuid4()
            db.execute("INSERT INTO site VALUES (%s,%s),(%s,%s)",
                       (site,512*1024**2,isolated_site,32*1024**2))
            db.execute("INSERT INTO site_member VALUES (%s,%s,'owner')",(site,owner))
            db.execute("""INSERT INTO gallery(site_id,id,slug,audience)
                VALUES (%s,%s,'e2e2-fixtures','friends'),(%s,%s,'e2e2-isolation','friends')""",
                       (site,gallery,isolated_site,isolated_gallery))
            print(f"Unassigned test Site {isolated_site}")
        print(f"Upload test Site {site} Gallery {gallery}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["platform-admin", "serve", "migrate", "owner", "health", "check-schema", "storage-init", "upload-test-target"])
    parser.add_argument("--login")
    parser.add_argument("--gallery")
    args = parser.parse_args()
    configure_database()
    from api.deployment import mode
    if mode() == "hosted" and args.action in {"owner", "upload-test-target"}:
        parser.error("Use platform-admin and invitations for Hosted")
    if args.action == "platform-admin":
        from api.platform_admin import provision
        if not args.login or mode() != "hosted":
            parser.error("Set Hosted mode and supply --login")
        provision(args.login, getpass("Platform password: "))
    elif args.action == "migrate":
        migrate()
    elif args.action == "check-schema":
        check_schema()
    elif args.action == "storage-init":
        init_storage()
    elif args.action == "upload-test-target":
        init_upload_target()
    elif args.action == "owner":
        if not args.login or not args.gallery:
            parser.error("owner requires --login and --gallery")
        init_owner(args.login, args.gallery)
    elif args.action == "health":
        with urlopen("http://127.0.0.1:8080/api/v1/capabilities", timeout=2) as response:
            if response.status != 200:
                raise SystemExit(1)
        with connect() as db:
            db.execute("SELECT id FROM paired_device LIMIT 1")
    else:
        proxy_ip = os.environ.get("FRAYO_TRUSTED_PROXY_IP", "")
        trusted = "127.0.0.1"
        if proxy_ip:
            trusted += f",{IPv4Address(proxy_ip)}"
        uvicorn.run("api.main:app", host="0.0.0.0", port=8080, workers=1, limit_concurrency=24,
                    access_log=False, proxy_headers=True, forwarded_allow_ips=trusted)


if __name__ == "__main__":
    main()
