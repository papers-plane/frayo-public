"""Bounded JPEG decoding and derivatives for the media worker subprocess."""
import json
import os
import re
import sys
from contextlib import closing, contextmanager, nullcontext
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from time import perf_counter

from botocore.exceptions import ClientError, ConnectionError, HTTPClientError
from PIL import Image, ImageCms, ImageFile

from api.media_jobs import MEDIA_PROFILE
from api.storage import CHUNK_BYTES, missing, storage_client
from media_worker.thumbhash_codec import encode_thumbhash

SOI = b"\xff\xd8"
MARKER = re.compile(rb"\xff+([^\xff])")


class InvalidMedia(ValueError):
    pass


def check_jpeg_stream(data):
    """Check JPEG segment bounds and accept exactly one image ending at EOI."""
    if not data.startswith(SOI):
        raise InvalidMedia("input_format")
    offset, scan, saw_scan = 2, False, False
    while offset < len(data):
        marker = MARKER.search(data, offset) if scan else MARKER.match(data, offset)
        if marker is None:
            break
        code = marker[1][0]
        offset = marker.end()
        if scan and (code == 0 or 0xD0 <= code <= 0xD7):
            continue
        if code == 0xD9 and saw_scan and offset == len(data):
            return
        if code in {0, 0xD8, 0xD9} or 0xD0 <= code <= 0xD7 or offset + 2 > len(data):
            break
        length = int.from_bytes(data[offset:offset + 2], "big")
        if length < 2 or offset + length > len(data):
            break
        offset += length
        scan = code == 0xDA
        saw_scan = saw_scan or scan
    raise InvalidMedia("invalid_jpeg_stream")


@contextmanager
def measure(timings, phase):
    if timings is None:
        yield
        return
    start = perf_counter()
    try:
        yield
    finally:
        timings[phase] = timings.get(phase, 0.0) + (perf_counter() - start) * 1000


@contextmanager
def checked_jpeg(path, *, max_bytes, max_edge, expected=None, sanitized=False, timings=None):
    with measure(timings, "jpeg_structure_and_digest"):
        byte_count = path.stat().st_size
        if not 0 < byte_count <= max_bytes:
            raise InvalidMedia("byte_limit")
        data = path.read_bytes()
        check_jpeg_stream(data)
        digest = sha256(data).hexdigest()
        del data
    ImageFile.LOAD_TRUNCATED_IMAGES = False
    try:
        picture = Image.open(path, formats=["JPEG"])
    except (OSError, Image.DecompressionBombError, SyntaxError):
        raise InvalidMedia("invalid_jpeg") from None
    try:
        try:
            width, height = picture.size
            if max(width, height) > max_edge or width * height > MEDIA_PROFILE["maxInputPixels"]:
                raise InvalidMedia("pixel_limit")
            if expected is not None and picture.size != expected:
                raise InvalidMedia("dimensions_mismatch")
            allowed_markers = {"APP0", "APP14"} if sanitized else {"APP0", "APP2", "APP14"}
            if any(marker not in allowed_markers for marker, _ in picture.applist) or picture.info.get("comment"):
                raise InvalidMedia("disallowed_metadata")
            icc = picture.info.get("icc_profile")
            if picture.mode not in {"L", "RGB", "CMYK"}:
                raise InvalidMedia("unsupported_color")
            if picture.mode == "CMYK" and not icc:
                raise InvalidMedia("cmyk_requires_icc")
            if any(marker == "APP2" for marker, _ in picture.applist) and not icc:
                raise InvalidMedia("invalid_icc")
            if icc:
                try:
                    profile = ImageCms.getOpenProfile(BytesIO(icc))
                    if profile.profile.xcolor_space.strip() != {"L": "GRAY", "RGB": "RGB", "CMYK": "CMYK"}[picture.mode]:
                        raise InvalidMedia("invalid_icc")
                except ImageCms.PyCMSError:
                    raise InvalidMedia("invalid_icc") from None
            with measure(timings, "jpeg_decode"):
                picture.load()
        except (OSError, Image.DecompressionBombError, SyntaxError):
            raise InvalidMedia("invalid_jpeg") from None
        yield picture, {"byte_count": byte_count, "width": width, "height": height, "sha256": digest}, icc
    finally:
        picture.close()


def check_jpeg(path, **options):
    with checked_jpeg(path, **options) as (_, details, icc):
        return details, bool(icc)


def download(source, path):
    if source["mime"] != "image/jpeg" or not 0 < source["byte_count"] <= MEDIA_PROFILE["maxInputBytes"]:
        raise InvalidMedia("input_limit")
    client, bucket = storage_client()
    response = client.get_object(Bucket=bucket, Key=source["object_key"], IfMatch=source["verified_etag"])
    body = response["Body"]
    try:
        if response.get("ContentType") != "image/jpeg" or response.get("ContentLength") != source["byte_count"]:
            raise InvalidMedia("object_headers")
        length = 0
        with path.open("xb") as output:
            for chunk in body.iter_chunks(CHUNK_BYTES):
                length += len(chunk)
                if length > source["byte_count"]:
                    raise InvalidMedia("byte_limit")
                output.write(chunk)
        if length != source["byte_count"]:
            raise InvalidMedia("length_mismatch")
    finally:
        body.close()
        client.close()


def derive(source, staging, *, input_path=None, engine="pyvips", timings=None):
    if engine not in {"pillow", "pyvips"}:
        raise InvalidMedia("unsupported_engine")
    if input_path is None:
        input_path = staging / "input.jpg"
        with measure(timings, "object_storage_read"):
            download(source, input_path)
    guard = checked_jpeg(input_path, max_bytes=MEDIA_PROFILE["maxInputBytes"],
                         max_edge=MEDIA_PROFILE["maxInputEdge"],
                         expected=(source["width"], source["height"]), timings=timings)
    with guard as (picture, details, embedded_icc):
        if details["sha256"] != source["sha256"]:
            raise InvalidMedia("digest_mismatch")
        if engine == "pillow":
            render_pillow(picture, embedded_icc, staging, timings)
    if engine == "pyvips":
        render_pyvips(input_path, embedded_icc, staging, timings)
    renditions = {}
    for role, edge in MEDIA_PROFILE["roles"].items():
        with measure(timings, "output_validation"):
            result, _ = check_jpeg(staging / f"{role}.jpg", max_bytes=MEDIA_PROFILE["maxOutputBytes"],
                                   max_edge=edge, sanitized=True)
        renditions[role] = result
    with measure(timings, "thumbhash"):
        thumb_hash = encode_thumbhash(staging / "thumbnail.jpg")
    return {"renditions": renditions, "thumb_hash": thumb_hash}


def render_pillow(picture, embedded_icc, staging, timings):
    with measure(timings, "icc_cmyk"):
        if embedded_icc:
            try:
                source_profile = ImageCms.getOpenProfile(BytesIO(embedded_icc))
                converted = ImageCms.profileToProfile(picture, source_profile,
                                                       ImageCms.createProfile("sRGB"), outputMode="RGB")
            except ImageCms.PyCMSError:
                raise InvalidMedia("icc_conversion_failed") from None
        else:
            converted = None if picture.mode == "RGB" else picture.convert("RGB")
    with closing(converted) if converted is not None else nullcontext(picture) as original:
        # Pillow's JPEG writer also reads metadata from image.info for some fields.
        original.info.clear()
        for role, edge in MEDIA_PROFILE["roles"].items():
            with measure(timings, "resize"):
                width, height = original.size
                scale = min(1, edge / max(width, height))
                size = max(1, round(width * scale)), max(1, round(height * scale))
                resized = original.resize(size, Image.Resampling.LANCZOS, reducing_gap=2.0) if size != original.size else None
            with closing(resized) if resized is not None else nullcontext(original) as image:
                with measure(timings, "encode"):
                    image.save(staging / f"{role}.jpg", "JPEG", quality=MEDIA_PROFILE["jpegQuality"],
                               subsampling=2)


def render_pyvips(input_path, embedded_icc, staging, timings):

    # Keep native setup local to this process. Cgroup limits cap total Worker memory.
    os.environ["VIPS_CONCURRENCY"] = "1"
    dll = None
    prior_path = os.environ.get("PATH", "")
    if sys.platform == "win32" and os.environ.get("FRAYO_VIPS_BIN"):
        vips_bin = os.environ["FRAYO_VIPS_BIN"]
        os.environ["PATH"] = vips_bin + os.pathsep + prior_path
        dll = os.add_dll_directory(vips_bin)
    try:
        with measure(timings, "engine_initialization"):
            import pyvips

        pyvips.cache_set_max(0)
        pyvips.cache_set_max_mem(32 * 1024 * 1024)
        pyvips.cache_set_max_files(0)
        for role, edge in MEDIA_PROFILE["roles"].items():
            image = pyvips.Image.thumbnail(str(input_path), edge, height=edge, size="down", fail_on="warning")
            if embedded_icc:
                try:
                    image = image.icc_transform("srgb", embedded=True)
                except pyvips.Error:
                    raise InvalidMedia("icc_conversion_failed") from None
            image = image.colourspace("srgb")
            # libvips evaluates decode, shrink, color and encode as one demand-driven graph.
            with measure(timings, "lazy_decode_resize_color_encode"):
                image.jpegsave(str(staging / f"{role}.jpg"), Q=MEDIA_PROFILE["jpegQuality"],
                               strip=True, subsample_mode="on")
    finally:
        if dll is not None:
            dll.close()
            os.environ["PATH"] = prior_path


def main(staging):
    directory = Path(staging)
    try:
        source = json.loads((directory / "source.json").read_text(encoding="utf-8"))
        if source.get("cached"):
            result = {"renditions": source["cached"], "thumb_hash": encode_thumbhash(Path(source["thumbnail"]))}
        else:
            result = derive(source, directory, engine=source.get("engine", "pyvips"))
    except InvalidMedia as error:
        result = {"invalid": str(error)}
    except ClientError as error:
        status = error.response.get("ResponseMetadata", {}).get("HTTPStatusCode", 0)
        if status == 412:
            result = {"invalid": "source_changed"}
        elif missing(error):
            result = {"invalid": "object_missing"}
        elif status in {408, 429} or status >= 500:
            result = {"transient": "storage_unavailable"}
        else:
            result = {"invalid": "storage_access"}
    except (ConnectionError, HTTPClientError):
        result = {"transient": "storage_unavailable"}
    (directory / "result.json").write_text(json.dumps(result), encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1])
