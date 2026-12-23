"""Exercise the shared Desktop and web draft upload boundary with synthetic inputs."""
from hashlib import sha256
from io import BytesIO
from unittest.mock import Mock, patch

import pytest
from PIL import Image

from api.manifest import MAX_PART_BYTES, MAX_PIXELS
from api.storage import InvalidObject, verify_bytes


def sample(fmt="JPEG", **options):
    buf = BytesIO()
    Image.new("RGB", (12, 8), "green").save(buf, fmt, **options)
    return buf.getvalue()


def validate(raw, **overrides):
    client, body = Mock(), Mock()
    body.iter_chunks.return_value = [raw[:10], raw[10:]]
    client.get_object.return_value = {"Body": body}
    part = dict(width=12, height=8, mime="image/jpeg", sha256=sha256(raw).hexdigest(), byte_count=len(raw))
    part.update(overrides)
    meta = dict(ContentLength=part["byte_count"], ContentType=part["mime"], ETag="test")
    try:
        verify_bytes(client, "synthetic", "image", meta, part)
    finally:
        if client.get_object.called:
            body.close.assert_called_once()


def test_only_jpeg_decoder():
    raw = sample()
    with patch("api.storage.Image.open", wraps=Image.open) as loader:
        validate(raw)
        assert loader.call_args.kwargs["formats"] == ["JPEG"]


@pytest.mark.parametrize("raw", [
    sample("PNG"), sample("GIF"), sample()[:-16], b"not a photo",
    sample(comment=b"synthetic"), sample(exif=b"Exif\x00\x00synthetic"),
])
def test_reject_content(raw):
    with pytest.raises(InvalidObject):
        validate(raw)


@pytest.mark.parametrize("overrides", [
    dict(width=13), dict(width=MAX_PIXELS), dict(height=0),
    dict(sha256="0"*64), dict(byte_count=MAX_PART_BYTES+1),
    dict(byte_count=1), dict(byte_count=1024), dict(mime="image/png"),
])
def test_reject_manifest(overrides):
    with pytest.raises(InvalidObject):
        validate(sample(), **overrides)
