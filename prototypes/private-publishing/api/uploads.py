import asyncio
from threading import BoundedSemaphore
from base64 import b64encode
from hashlib import sha256
from shutil import disk_usage
from dataclasses import dataclass
from datetime import datetime, timezone
from math import ceil
from typing import Annotated
from uuid import UUID

from botocore.exceptions import BotoCoreError, ClientError
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel

from api.control import check_upload_device, release_status, upload_actor
from api.db import connect
from api.manifest import Digest
from api.media_profiles import enqueue_release_media_job
from api.policy import (
    frozen_manifest, lock_policy, release_objects, validate_part_declarations, validate_sources,
)
from api.storage import PART_BYTES, InvalidObject, head, list_parts, missing, storage_client, verify_bytes

router = APIRouter(prefix="/api/v1/sites/{site_id}/galleries/{gallery_id}/releases/{release_id}")
PART_SLOTS = BoundedSemaphore(2)
VERIFIER_LOCK = 640712
SINGLE_MAX = 512 * 1024
DISK_RESERVE = 5 * 1024**3


@dataclass(frozen=True)
class UploadScope:
    site_id: UUID
    gallery_id: UUID
    release_id: UUID
    digest: str
    authorization: str

    @property
    def release(self):
        return self.site_id, self.gallery_id, self.release_id

    @property
    def part(self):
        return (*self.release, self.digest)

    @property
    def key(self):
        return f"private/{self.site_id}/{self.gallery_id}/{self.release_id}/{self.digest}"


def upload_scope(
    site_id: UUID, gallery_id: UUID, release_id: UUID, digest: Digest,
    authorization: str = Header(default=""),
):
    return UploadScope(site_id, gallery_id, release_id, digest, authorization)


Scope = Annotated[UploadScope, Depends(upload_scope)]


def lock_scope(connection, scope):
    lock_policy(connection)
    account, device = upload_actor(connection, scope.authorization, scope.site_id)
    from api.quota import enforce
    enforce(connection, account)
    release = connection.execute(
        """SELECT * FROM release WHERE site_id = %s AND gallery_id = %s
           AND id = %s AND author_id = %s FOR UPDATE""",
        (*scope.release, account),
    ).fetchone()
    if not release:
        raise HTTPException(404, "Release not found")
    check_upload_device(connection, release, device)
    part = connection.execute(
        """SELECT * FROM release_part WHERE site_id = %s AND gallery_id = %s
           AND release_id = %s AND sha256 = %s""",
        scope.part,
    ).fetchone()
    if not part:
        raise HTTPException(404, "Manifest part not found")
    upload = connection.execute(
        """SELECT * FROM object_upload WHERE site_id = %s AND gallery_id = %s
           AND release_id = %s AND sha256 = %s""",
        scope.part,
    ).fetchone()
    return release, part, upload


def seconds_left(release):
    return int((release["upload_expires_at"] - datetime.now(timezone.utc)).total_seconds())


def require_uploading(release):
    if release["state"] != "uploading" or seconds_left(release) < 1:
        raise HTTPException(409, "Release is closed for uploads")


def check_release_sources(connection, scope, release):
    manifest = frozen_manifest(release)
    gallery = connection.execute(
        "SELECT revision,audience,active FROM gallery WHERE site_id = %s AND id = %s FOR SHARE",
        (scope.site_id, scope.gallery_id),
    ).fetchone()
    if not gallery["active"] or not connection.execute(
            "SELECT active FROM site WHERE id=%s",(scope.site_id,)).fetchone()["active"]:
        raise HTTPException(409, "Gallery or site is inactive")
    if gallery["revision"] != release["expected_revision"]:
        raise HTTPException(409, "Gallery revision changed")
    if manifest.audience and manifest.audience != gallery["audience"]:
        raise HTTPException(409, "Gallery audience changed")
    validate_sources(connection, release, manifest)
    validate_part_declarations(release_objects(connection, release), manifest)


def object_shape(part):
    return {
        "sha256": part["sha256"], "bytes": part["byte_count"],
        "partBytes": PART_BYTES, "partCount": ceil(part["byte_count"] / PART_BYTES),
    }


def check_disk():
    if disk_usage(".").free < DISK_RESERVE:
        raise HTTPException(507, "Staging disk reserve reached")


def matching_uploads(client, bucket, key):
    pages = client.get_paginator("list_multipart_uploads").paginate(Bucket=bucket, Prefix=key)
    for page in pages:
        yield from (row for row in page.get("Uploads", []) if row["Key"] == key)


@router.post("/uploads/{digest}")
def begin_upload(scope: Scope, response: Response):
    with connect() as connection:
        release, part, upload = lock_scope(connection, scope)
        if upload and upload["verified"] and release["state"] in {"uploading", "pending_review"}:
            enqueue_release_media_job(connection, release, scope.digest)
            return {**object_shape(part), "verified": True}
        require_uploading(release)
        check_release_sources(connection, scope, release)
        if not upload:
            check_disk()
            # The stable key lets a retry recover initiation if PostgreSQL missed the S3 response.
            client, bucket = storage_client()
            prior = next(matching_uploads(client, bucket, scope.key), None)
            initiated = prior or client.create_multipart_upload(
                Bucket=bucket, Key=scope.key, ContentType=part["mime"],
                ChecksumAlgorithm="SHA256",
            )
            connection.execute(
                """INSERT INTO object_upload
                   (site_id, gallery_id, release_id, sha256, object_key, s3_upload_id)
                   VALUES (%s, %s, %s, %s, %s, %s)""",
                (*scope.part, scope.key, initiated["UploadId"]),
            )
            response.status_code = 201
        return {**object_shape(part), "verified": False}


@router.get("/uploads/{digest}")
def upload_progress(scope: Scope):
    with connect() as connection:
        release, part, upload = lock_scope(connection, scope)
        if not upload:
            raise HTTPException(404, "Upload not found")
        if release["state"] in {"invalid", "expired"}:
            return {**object_shape(part), "state": release["state"], "received": []}
        if upload["verified"]:
            enqueue_release_media_job(connection, release, scope.digest)
            return {**object_shape(part), "state": "verified",
                    "received": list(range(1, object_shape(part)["partCount"] + 1))}
        require_uploading(release)
        check_release_sources(connection, scope, release)
        client, bucket = storage_client()
        if head(client, bucket, upload["object_key"]) is not None:
            return {**object_shape(part), "state": "assembled",
                    "received": list(range(1, object_shape(part)["partCount"] + 1))}
        received = list_parts(client, bucket, upload) if upload["s3_upload_id"] else []
        # A storage write may outlive a rolled-back SQL transaction. Replay such parts.
        records = connection.execute(
            """SELECT part_number,checksum_sha256 FROM object_upload_part
               WHERE (site_id,gallery_id,release_id,sha256)=(%s,%s,%s,%s)""", scope.part,
        ).fetchall()
        confirmed = {row["part_number"]: row["checksum_sha256"] for row in records}
        return {**object_shape(part), "state": "uploading",
                "received": [item["PartNumber"] for item in received
                             if item.get("ChecksumSHA256") and
                             confirmed.get(item["PartNumber"]) == item["ChecksumSHA256"]]}


def part_length(part, number):
    return min(PART_BYTES, part["byte_count"] - PART_BYTES * (number - 1))


def accepting_part(connection, scope, number, length):
    release, part, upload = lock_scope(connection, scope)
    require_uploading(release)
    if not upload or not upload["s3_upload_id"] or upload["verified"]:
        raise HTTPException(409, "Upload is not accepting parts")
    if number < 1 or part_length(part, number) != length:
        raise HTTPException(422, "Part outside manifest or length mismatch")
    return release, upload


def preflight(scope, number, length):
    # Never hold a database transaction while waiting for the client.
    with connect() as connection:
        accepting_part(connection, scope, number, length)


@router.put("/uploads/{digest}/parts/{number}")
async def receive_part(scope: Scope, number: int, request: Request, x_part_sha256: Digest = Header()):
    raw = request.headers.get("content-length", "")
    if not raw.isascii() or not raw.isdecimal() or len(raw) > 10:
        raise HTTPException(411, "Content-Length required")
    length = int(raw)
    if not 0 < length <= PART_BYTES:
        raise HTTPException(413, "Invalid part size")
    if not PART_SLOTS.acquire(blocking=False):
        raise HTTPException(429, "Upload busy", headers={"Retry-After": "2"})
    try:
        await run_in_threadpool(preflight, scope, number, length)
        body = bytearray()
        try:
            async with asyncio.timeout(600):
                async for chunk in request.stream():
                    if len(body) + len(chunk) > length:
                        raise HTTPException(413, "Part too long")
                    body.extend(chunk)
        except TimeoutError:
            raise HTTPException(408, "Upload timed out") from None
        if len(body) != length or sha256(body).hexdigest() != x_part_sha256:
            raise HTTPException(422, "Part SHA-256 or length mismatch")
        return await run_in_threadpool(store_part, scope, number, bytes(body), x_part_sha256)
    finally:
        PART_SLOTS.release()


def store_part(scope, number, body, digest):
    with connect() as connection:
        release, upload = accepting_part(connection, scope, number, len(body))
        check_release_sources(connection, scope, release)
        check_disk()
        checksum = b64encode(bytes.fromhex(digest)).decode("ascii")
        client, bucket = storage_client()
        prior = connection.execute(
            """SELECT checksum_sha256 FROM object_upload_part WHERE
               (site_id,gallery_id,release_id,sha256,part_number)=(%s,%s,%s,%s,%s)""",
            (*scope.part, number),
        ).fetchone()
        receipt = {"number": number, "sha256": digest}
        if prior:
            if prior["checksum_sha256"] != checksum:
                raise HTTPException(409, "Part checksum changed")
            for row in list_parts(client, bucket, upload):
                if row["PartNumber"] == number and row.get("ChecksumSHA256") == checksum:
                    return receipt
        record = connection.execute(
            """INSERT INTO object_upload_part AS p
               (site_id, gallery_id, release_id, sha256, part_number, checksum_sha256)
               VALUES (%s, %s, %s, %s, %s, %s)
               ON CONFLICT (site_id, gallery_id, release_id, sha256, part_number)
               DO UPDATE SET issued = p.issued + 1
               WHERE p.issued < 8 AND p.checksum_sha256 = EXCLUDED.checksum_sha256
               RETURNING issued""",
            (*scope.part, number, checksum),
        ).fetchone()
        if not record:
            raise HTTPException(409, "Part checksum changed or retry budget exhausted")
        client.upload_part(
            Bucket=bucket, Key=upload["object_key"], UploadId=upload["s3_upload_id"],
            PartNumber=number, ContentLength=len(body), ChecksumSHA256=checksum, Body=body,
        )
        return receipt


# If creation committed but its response was lost, the Desktop only has the client UUID.
cancel_router = APIRouter(prefix="/api/v1/sites/{site_id}/galleries/{gallery_id}/releases")


@cancel_router.post("/client/{client_id}/cancel")
def cancel_by_client(site_id: UUID, gallery_id: UUID, client_id: UUID, authorization: str = Header(default="")):
    with connect() as connection:
        lock_policy(connection)
        account, device = upload_actor(connection, authorization, site_id)
        # Match create_release's site lock before looking up or recording an intent.
        connection.execute("SELECT id FROM site WHERE id=%s FOR UPDATE", (site_id,))
        row = connection.execute(
            """SELECT * FROM release WHERE site_id=%s AND client_release_id=%s
               AND author_id=%s FOR UPDATE""", (site_id, client_id, account),
        ).fetchone()
        if row:
            if row["gallery_id"] != gallery_id:
                return {"state": "expired"}
            return expire_upload(connection, row, device)
        if device and connection.execute(
            "SELECT 1 FROM gallery WHERE site_id=%s AND id=%s", (site_id, gallery_id),
        ).fetchone():
            connection.execute(
                """INSERT INTO desktop_cancel_intent
                   (site_id,gallery_id,account_id,device_id,client_release_id)
                   VALUES (%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING""",
                (site_id, gallery_id, account, device, client_id),
            )
        return {"state": "expired"}


@router.post("/cancel")
def cancel_release(site_id: UUID, gallery_id: UUID, release_id: UUID, authorization: str = Header(default="")):
    with connect() as connection:
        lock_policy(connection)
        account, device = upload_actor(connection, authorization, site_id)
        row = connection.execute(
            """SELECT * FROM release WHERE site_id=%s AND gallery_id=%s AND id=%s
               AND author_id=%s FOR UPDATE""", (site_id, gallery_id, release_id, account),
        ).fetchone()
        if not row:
            raise HTTPException(404, "Release not found")
        return expire_upload(connection, row, device)


def expire_upload(connection, row, device):
    check_upload_device(connection, row, device)
    if row["state"] not in ("uploading", "expired"):
        raise HTTPException(409, "Release is closed for cancellation")
    if row["state"] == "uploading":
        connection.execute("UPDATE release SET state='expired' WHERE site_id=%s AND gallery_id=%s AND id=%s",
                           (row["site_id"], row["gallery_id"], row["id"]))
    return {"state": "expired"}


def assemble(connection, client, bucket, scope, part, upload):
    key = upload["object_key"]
    metadata = head(client, bucket, key)
    if metadata is not None:
        return metadata
    if not upload["s3_upload_id"]:
        raise HTTPException(409, "Single object is not available")
    received = list_parts(client, bucket, upload)
    expected = list(range(1, object_shape(part)["partCount"] + 1))
    if [item["PartNumber"] for item in received] != expected:
        raise HTTPException(409, "Upload has missing parts")
    issued = connection.execute(
        """SELECT part_number, checksum_sha256 FROM object_upload_part
           WHERE site_id = %s AND gallery_id = %s AND release_id = %s AND sha256 = %s""",
        scope.part,
    ).fetchall()
    checksums = {row["part_number"]: row["checksum_sha256"] for row in issued}
    parts = []
    for item in received:
        number = item["PartNumber"]
        checksum = checksums.get(number)
        if not checksum or item["Size"] != part_length(part, number):
            raise InvalidObject("Uploaded part length or authorization mismatch")
        if item.get("ChecksumSHA256") != checksum:
            raise InvalidObject("Uploaded part checksum mismatch")
        parts.append({"PartNumber": number, "ETag": item["ETag"], "ChecksumSHA256": checksum})
    client.complete_multipart_upload(
        Bucket=bucket, Key=key, UploadId=upload["s3_upload_id"], MultipartUpload={"Parts": parts},
    )
    metadata = head(client, bucket, key)
    if metadata is None:
        raise HTTPException(503, "Completed object is not yet visible")
    return metadata


def confirm_previous_objects(connection, client, bucket, scope, release):
    if release_status(connection, release)["missingParts"] != [scope.digest]:
        return
    verified = connection.execute(
        """SELECT u.object_key, u.verified_etag, p.byte_count FROM object_upload u
           JOIN release_part p USING (site_id, gallery_id, release_id, sha256)
           WHERE u.site_id = %s AND u.gallery_id = %s AND u.release_id = %s AND u.verified""",
        scope.release,
    ).fetchall()
    for previous in verified:
        metadata = head(client, bucket, previous["object_key"])
        if (metadata is None or metadata["ETag"] != previous["verified_etag"]
                or metadata["ContentLength"] != previous["byte_count"]):
            raise InvalidObject("A previously verified object is missing or changed")


class ReuseRequest(BaseModel):
    releaseId: UUID


@router.post("/uploads/{digest}/reuse")
def reuse_object(scope: Scope, request: ReuseRequest):
    if request.releaseId == scope.release_id:
        raise HTTPException(404, "No reusable object")
    with connect() as connection:
        release, part, upload = lock_scope(connection, scope)
        if upload:
            if upload["verified"]:
                enqueue_release_media_job(connection, release, scope.digest)
                return release_status(connection, release)
            if upload["s3_upload_id"]:
                raise HTTPException(404, "Use the existing multipart task")
        require_uploading(release)
        check_release_sources(connection, scope, release)
        previous = connection.execute("""SELECT * FROM release WHERE site_id=%s AND gallery_id=%s
            AND id=%s AND author_id=%s AND state IN ('pending_review','approved') FOR SHARE""",
            (scope.site_id,scope.gallery_id,request.releaseId,release["author_id"])).fetchone()
        if not previous:
            raise HTTPException(404, "No reusable object")
        current_manifest, prior_manifest = frozen_manifest(release), frozen_manifest(previous)
        def origins(manifest):
            return {item.libraryBindingId for item in manifest.items if scope.digest in item.renditions.digests()}
        if not current_manifest.audience or current_manifest.audience != prior_manifest.audience or (
            origins(current_manifest) != origins(prior_manifest)
        ):
            raise HTTPException(404, "No reusable object")
        validate_sources(connection, previous, prior_manifest)
        verified = connection.execute("""SELECT u.object_key,u.verified_etag FROM object_upload u
            WHERE u.site_id=%s AND u.gallery_id=%s AND u.release_id=%s AND u.sha256=%s AND u.verified
            AND NOT EXISTS (SELECT 1 FROM withdrawn_object w WHERE
              (w.site_id,w.gallery_id,w.release_id,w.sha256)=(u.site_id,u.gallery_id,u.release_id,u.sha256))""",
            (scope.site_id,scope.gallery_id,request.releaseId,scope.digest)).fetchone()
        if not verified:
            raise HTTPException(404, "No reusable object")
        check_disk()
        client, bucket = storage_client()
        try:
            if head(client, bucket, scope.key) is None:
                client.copy_object(Bucket=bucket,Key=scope.key,
                    CopySource={"Bucket":bucket,"Key":verified["object_key"]},
                    CopySourceIfMatch=verified["verified_etag"])
        except ClientError as error:
            if missing(error) or error.response["ResponseMetadata"]["HTTPStatusCode"] == 412:
                raise HTTPException(404, "Reusable object is no longer available") from None
            raise
        if not upload:
            connection.execute("""INSERT INTO object_upload(site_id,gallery_id,release_id,sha256,object_key)
                VALUES (%s,%s,%s,%s,%s)""", (*scope.part,scope.key))
    return complete_upload(scope)


@router.put("/uploads/{digest}/object")
async def put_single(scope: Scope, request: Request):
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > SINGLE_MAX:
            raise HTTPException(413, "Use multipart for this object")
        body.extend(chunk)
    return await run_in_threadpool(store_single, scope, bytes(body))


def store_single(scope, body):
    with connect() as connection:
        release, part, upload = lock_scope(connection, scope)
        if upload and upload["verified"]:
            enqueue_release_media_job(connection, release, scope.digest)
            return release_status(connection, release)
        require_uploading(release)
        check_release_sources(connection, scope, release)
        if part["byte_count"] > SINGLE_MAX:
            raise HTTPException(413, "Use multipart for this object")
        if len(body) != part["byte_count"] or sha256(body).hexdigest() != scope.digest:
            raise HTTPException(422, "Upload length or SHA-256 mismatch")
        if upload and upload["s3_upload_id"]:
            raise HTTPException(409, "A multipart upload already exists")
        check_disk()
        client, bucket = storage_client()
        if head(client, bucket, scope.key) is None:
            client.put_object(Bucket=bucket, Key=scope.key, Body=body, ContentType=part["mime"])
        if not upload:
            connection.execute("""INSERT INTO object_upload(site_id,gallery_id,release_id,sha256,object_key)
                VALUES (%s,%s,%s,%s,%s)""", (*scope.part,scope.key))
    return complete_upload(scope)


@router.post("/uploads/{digest}/complete")
def complete_upload(scope: Scope):
    failed = None
    with connect() as connection:
        release, part, upload = lock_scope(connection, scope)
        if upload and upload["verified"] and release["state"] in {"uploading", "pending_review"}:
            enqueue_release_media_job(connection, release, scope.digest)
            return release_status(connection, release)
        require_uploading(release)
        check_release_sources(connection, scope, release)
        if not upload:
            raise HTTPException(404, "Upload not found")
        acquired = connection.execute(
            "SELECT pg_try_advisory_xact_lock(%s) AS acquired", (VERIFIER_LOCK,)
        ).fetchone()["acquired"]
        if not acquired:
            raise HTTPException(429, "Verifier busy", headers={"Retry-After": "8"})
        client, bucket = storage_client()
        try:
            metadata = assemble(connection, client, bucket, scope, part, upload)
            verify_bytes(client, bucket, upload["object_key"], metadata, part)
            confirm_previous_objects(connection, client, bucket, scope, release)
        except InvalidObject as error:
            connection.execute(
                "UPDATE release SET state = 'invalid' WHERE site_id = %s AND gallery_id = %s AND id = %s",
                scope.release,
            )
            failed = str(error)
        if failed is None:
            require_uploading(release)
            connection.execute(
                """UPDATE object_upload SET verified = true, verified_etag = %s
                   WHERE site_id = %s AND gallery_id = %s AND release_id = %s AND sha256 = %s""",
                (metadata["ETag"], *scope.part),
            )
            enqueue_release_media_job(connection, release, scope.digest)
            result = release_status(connection, release)
            if not result["missingParts"]:
                connection.execute(
                    """UPDATE release SET state = 'pending_review'
                       WHERE site_id = %s AND gallery_id = %s AND id = %s""",
                    scope.release,
                )
                result["state"] = "pending_review"
            return result
    raise HTTPException(422, failed)


def reap_uploads():
    # Commit expiration and release reserved quota independently of storage availability.
    with connect() as connection:
        connection.execute("""
            WITH overdue AS (
                SELECT site_id, gallery_id, id FROM release
                WHERE state = 'uploading' AND upload_expires_at <= now()
                ORDER BY upload_expires_at LIMIT 10 FOR UPDATE SKIP LOCKED
            )
            UPDATE release r SET state = 'expired' FROM overdue e
            WHERE (r.site_id, r.gallery_id, r.id) = (e.site_id, e.gallery_id, e.id)
        """)
    failure = None
    with connect() as connection:
        release = connection.execute("""
            SELECT site_id, gallery_id, id FROM release
            WHERE state IN ('invalid', 'expired') AND upload_cleaned_at IS NULL
              AND upload_cleanup_retry_at <= now()
            ORDER BY upload_expires_at LIMIT 1 FOR UPDATE SKIP LOCKED
        """).fetchone()
        if not release:
            return False
        scope = release["site_id"], release["gallery_id"], release["id"]
        try:
            remove_staged_objects(connection, scope)
        except (BotoCoreError, ClientError, InvalidObject) as error:
            failure = error
            connection.execute(
                """UPDATE release SET upload_cleanup_retry_at = now() + interval '30 seconds'
                   WHERE site_id = %s AND gallery_id = %s AND id = %s""", scope,
            )
        else:
            connection.execute(
                """UPDATE release SET upload_cleaned_at = now()
                   WHERE site_id = %s AND gallery_id = %s AND id = %s""", scope,
            )
    if failure:
        raise failure
    return True


def remove_staged_objects(connection, scope):
    client, bucket = storage_client()
    parts = connection.execute(
        """SELECT sha256 FROM release_part WHERE site_id = %s AND gallery_id = %s
           AND release_id = %s""", scope,
    ).fetchall()
    for part in parts:
        # This includes initiations never acknowledged by the database.
        key = UploadScope(*scope, part["sha256"], "").key
        for upload in list(matching_uploads(client, bucket, key)):
            try:
                client.abort_multipart_upload(Bucket=bucket, Key=key, UploadId=upload["UploadId"])
            except ClientError as error:
                if not missing(error):
                    raise
        if next(matching_uploads(client, bucket, key), None) is not None:
            raise InvalidObject("Multipart abort has not settled")
        if head(client, bucket, key) is not None:
            client.delete_object(Bucket=bucket, Key=key)
