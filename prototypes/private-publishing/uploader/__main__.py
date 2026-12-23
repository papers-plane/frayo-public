"""Resume an upload using an exact manifest and local derivative files."""
import argparse
from hashlib import sha256
from http.client import HTTPConnection, HTTPSConnection
import json
import os
from pathlib import Path
from urllib.parse import urlsplit


CHUNK_BYTES = 128 * 1024


def chunks(path: Path, offset: int, length: int):
    with path.open("rb") as file:
        file.seek(offset)
        remaining = length
        while remaining:
            chunk = file.read(min(CHUNK_BYTES, remaining))
            if not chunk:
                raise ValueError("Derivative is shorter than declared")
            remaining -= len(chunk)
            yield chunk


def fetch(url, method, body=None, headers=None):
    endpoint = urlsplit(url)
    if (endpoint.scheme != "https" and not (endpoint.scheme == "http" and endpoint.hostname == "127.0.0.1" and endpoint.port)
            or endpoint.username or endpoint.password or endpoint.fragment):
        raise ValueError("Expected HTTPS or loopback HTTP")
    connection = (HTTPSConnection if endpoint.scheme == "https" else HTTPConnection)(endpoint.hostname, endpoint.port, timeout=30)
    try:
        path = endpoint.path + ("?" + endpoint.query if endpoint.query else "")
        connection.request(method, path, body, headers or {})
        response = connection.getresponse()
        reply = response.read(256 * 1024)
        if not 200 <= response.status < 300:
            raise RuntimeError(f"{method} failed with HTTP {response.status}")
        return reply
    finally:
        connection.close()


def run(api_origin, manifest_path, token):
    raw = manifest_path.read_bytes()
    manifest = json.loads(raw)
    auth = {"Authorization": f"Bearer {token}"}
    gallery = f"/api/v1/sites/{manifest['siteId']}/galleries/{manifest['galleryId']}"
    headers = {**auth, "Content-Type": "application/json", "X-Manifest-SHA256": sha256(raw).hexdigest()}
    release = json.loads(fetch(api_origin + gallery + "/releases", "POST", raw, headers))
    if release["state"] not in {"uploading", "pending_review"}:
        raise RuntimeError("Release is closed. Generate a new release manifest to retry.")
    release_url = api_origin + gallery + f"/releases/{release['id']}"
    missing = set(release["missingParts"])
    for part in manifest["parts"]:
        digest = part["sha256"]
        if digest not in missing:
            continue
        # The server has already validated every digest before the local lookup.
        path = manifest_path.parent / "parts" / digest
        if path.stat().st_size != part["bytes"]:
            raise ValueError("Local derivative length differs from the manifest")
        upload_url = release_url + f"/uploads/{digest}"
        fetch(upload_url, "POST", headers=auth)
        progress = json.loads(fetch(upload_url, "GET", headers=auth))
        received = set(progress["received"])
        for number in range(1, progress["partCount"] + 1):
            if number in received:
                continue
            offset = (number - 1) * progress["partBytes"]
            length = min(progress["partBytes"], part["bytes"] - offset)
            checksum = sha256()
            for chunk in chunks(path, offset, length):
                checksum.update(chunk)
            fetch(f"{upload_url}/parts/{number}", "PUT", chunks(path, offset, length),
                  {**auth, "Content-Length": str(length), "X-Part-SHA256": checksum.hexdigest()})
        release = json.loads(fetch(upload_url + "/complete", "POST", headers=auth))
    return release


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--api", default="http://127.0.0.1:8080")
    args = parser.parse_args()
    try:
        result = run(args.api.rstrip("/"), args.manifest, os.environ["FRAYO_PROTO_FIXTURE_TOKEN"])
    except (OSError, ValueError, RuntimeError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, indent=2))
