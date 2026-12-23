from base64 import b64decode

import pytest
from PIL import Image, UnidentifiedImageError

from media_worker.thumbhash_codec import encode_thumbhash


def test_encode_thumbhash_matches_the_browser_fixture(tmp_path):
    path = tmp_path / "thumbnail.jpg"
    with Image.new("RGB", (128, 96), "red") as image:
        image.save(path)
    original = path.read_bytes()

    encoded = encode_thumbhash(path)
    assert encoded == "1fsDBYCHh4iId4dwd3h4h4eHcHgI"
    assert len(b64decode(encoded, validate=True)) == 21
    assert path.read_bytes() == original


def test_encode_thumbhash_rejects_non_jpeg(tmp_path):
    path = tmp_path / "thumbnail.jpg"
    with Image.new("RGB", (128, 96), "red") as image:
        image.save(path, format="PNG")

    with pytest.raises(UnidentifiedImageError):
        encode_thumbhash(path)
