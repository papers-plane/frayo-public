"""Encode the Worker’s normalized JPEG thumbnail for the Gallery."""
from base64 import b64encode
from pathlib import Path

from PIL import Image
from thumbhash import rgba_to_thumb_hash


def encode_thumbhash(path: str | Path) -> str:
    """Return the RFC 4648 Base64 encoding of a ThumbHash v1 byte sequence."""
    with Image.open(path, formats=["JPEG"]) as image:
        image.thumbnail((100, 100), Image.Resampling.LANCZOS)
        with image.convert("RGBA") as rgba:
            digest = rgba_to_thumb_hash(rgba.width, rgba.height, rgba.tobytes())
    return b64encode(bytes(digest)).decode("ascii")
