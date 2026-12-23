import os
import tempfile
from functools import lru_cache
from hashlib import sha256
from threading import Lock
from urllib.parse import urlsplit

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError
from PIL import Image, UnidentifiedImageError

from api.manifest import MAX_PART_BYTES, MAX_PIXELS

PART_BYTES = 5 * 1024 * 1024
CHUNK_BYTES = 128 * 1024


class InvalidObject(ValueError):
    pass


def storage_settings():
    endpoint = urlsplit(os.environ["FRAYO_PROTO_S3_ENDPOINT"])
    compose_storage = (
        os.environ.get("FRAYO_PROTO_DB_NETWORK") == "staging-compose"
        and endpoint.hostname == "seaweed" and endpoint.port == 8333
    )
    if (
        endpoint.scheme != "http" or (endpoint.hostname != "127.0.0.1" and not compose_storage)
        or endpoint.username or endpoint.password or endpoint.path not in {"", "/"}
        or endpoint.query or endpoint.fragment or not endpoint.port
    ):
        raise ValueError("Use a loopback HTTP endpoint for the disposable S3 prototype")
    bucket = os.environ["FRAYO_PROTO_S3_BUCKET"]
    if not bucket.startswith("frayo-proto-"):
        raise ValueError("Use a dedicated frayo-proto- bucket")
    return endpoint.geturl(), bucket, os.environ["FRAYO_PROTO_S3_ACCESS_KEY"], os.environ["FRAYO_PROTO_S3_SECRET_KEY"]


def open_storage(endpoint, bucket, access_key, secret_key, *, factory=boto3.client):
    client = factory(
        "s3", endpoint_url=endpoint, region_name="us-east-1",
        aws_access_key_id=access_key, aws_secret_access_key=secret_key,
        config=Config(
            signature_version="s3v4", s3={"addressing_style": "path"},
            connect_timeout=3, read_timeout=10, retries={"total_max_attempts": 1},
            proxies={}, request_checksum_calculation="when_required",
            response_checksum_validation="when_required",
        ),
    )
    return client, bucket


def storage_client():
    return open_storage(*storage_settings())


_visitor_storage_lock = Lock()


@lru_cache(maxsize=1)
def pooled_storage(endpoint, bucket, access_key, secret_key):
    return open_storage(endpoint, bucket, access_key, secret_key, factory=boto3.session.Session().client)


def visitor_storage_client():
    with _visitor_storage_lock:
        return pooled_storage(*storage_settings())


def missing(error: ClientError):
    return error.response["Error"]["Code"] in {"404", "NoSuchKey", "NoSuchUpload", "NotFound"}


def head(client, bucket, key):
    try:
        return client.head_object(Bucket=bucket, Key=key)
    except ClientError as error:
        if missing(error):
            return None
        raise


def list_parts(client, bucket, upload):
    result = client.list_parts(
        Bucket=bucket, Key=upload["object_key"], UploadId=upload["s3_upload_id"],
        MaxParts=(MAX_PART_BYTES + PART_BYTES - 1) // PART_BYTES + 1,
    )
    if result.get("IsTruncated"):
        raise InvalidObject("Too many uploaded parts")
    return result.get("Parts", [])


def verify_bytes(client, bucket, key, metadata, part):
    if not 0 < part["byte_count"] <= MAX_PART_BYTES or part["mime"] != "image/jpeg":
        raise InvalidObject("Invalid JPEG manifest")
    if min(part["width"], part["height"]) < 1 or part["width"] * part["height"] > MAX_PIXELS:
        raise InvalidObject("Invalid pixel budget")
    if metadata["ContentLength"] != part["byte_count"]:
        raise InvalidObject("File length mismatch")
    if metadata.get("ContentType") != part["mime"]:
        raise InvalidObject("Object content type mismatch")
    response = client.get_object(Bucket=bucket, Key=key, IfMatch=metadata["ETag"])
    body = response["Body"]
    digest = sha256()
    length = 0
    try:
        with tempfile.TemporaryFile(mode="w+b") as file:
            for chunk in body.iter_chunks(CHUNK_BYTES):
                length += len(chunk)
                if length > part["byte_count"]:
                    raise InvalidObject("File length exceeds the manifest")
                digest.update(chunk)
                file.write(chunk)
            if length != part["byte_count"]:
                raise InvalidObject("File length mismatch")
            if digest.hexdigest() != part["sha256"]:
                raise InvalidObject("File SHA-256 mismatch")
            file.seek(0)
            try:
                with Image.open(file, formats=["JPEG"]) as picture:
                    if picture.format != "JPEG" or picture.size != (part["width"], part["height"]):
                        raise InvalidObject("Decoded image type or dimensions differ from manifest")
                    if picture.info.get("exif") or picture.info.get("comment") or any(
                        marker not in {"APP0", "APP14"} for marker, _ in picture.applist
                    ):
                        raise InvalidObject("JPEG contains disallowed metadata")
                    picture.load()
            except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
                raise InvalidObject("Invalid JPEG content") from None
    finally:
        body.close()
