from api.creative import Creative
from datetime import date
import json
from hashlib import sha256
from hmac import compare_digest
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

MAX_MANIFEST_BYTES = 256 * 1024
MAX_PART_BYTES = 50 * 1024 * 1024
MAX_ITEMS = 100
MAX_PIXELS = 4_000_000

Digest = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]


class ManifestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Renditions(ManifestModel):
    display: Digest
    thumbnail: Digest | None = None
    full: Digest | None = None

    def digests(self):
        return {self.display, self.thumbnail, self.full} - {None}


class ApprovedCapture(ManifestModel):
    camera: str | None = Field(default=None, min_length=1, max_length=120)
    lens: str | None = Field(default=None, min_length=1, max_length=120)
    focalLengthMm: float | None = Field(default=None, gt=0, le=5000)
    aperture: float | None = Field(default=None, gt=0, le=256)
    shutterSeconds: str | None = Field(default=None, pattern=r"^[0-9]{1,6}(?:/[1-9][0-9]{0,5}|\.[0-9]{1,6})?$")
    iso: int | None = Field(default=None, ge=1, le=10_000_000)
    captureDate: date | None = None


class Item(ManifestModel):
    id: UUID
    libraryBindingId: UUID
    caption: str = Field(max_length=1000)
    tags: list[Annotated[str, StringConstraints(min_length=1, max_length=80)]] = Field(
        max_length=32
    )
    renditions: Renditions
    approvedCapture: ApprovedCapture | None = None


class Part(ManifestModel):
    sha256: Digest
    bytes: int = Field(gt=0, le=MAX_PART_BYTES)
    mime: Literal["image/jpeg"]
    width: int = Field(gt=0, le=MAX_PIXELS)
    height: int = Field(gt=0, le=MAX_PIXELS)


class PublicationPage(ManifestModel):
    title: str = Field(min_length=1, max_length=120, pattern=r"\S")
    description: str = Field(max_length=2000)
    templateId: Literal["Grid", "Masonry", "Editorial", "Story", "Justified"]
    rendererVersion: Literal[1]
    coverPhotoId: UUID
    columns: int = Field(ge=2, le=5)
    gap: int = Field(ge=2, le=36)
    focus: list[Annotated[int, Field(ge=0, le=100)]] = Field(max_length=MAX_ITEMS)
    wide: list[bool] = Field(max_length=MAX_ITEMS)


class Manifest(ManifestModel):
    page: PublicationPage | None = None
    creative: Creative | None = None
    schemaVersion: Literal[1, 2, 3, 4, 5]
    audience: Literal["public", "friends"] | None = None
    clientReleaseId: UUID
    siteId: UUID
    galleryId: UUID
    expectedGalleryRevision: int = Field(ge=0, le=2**63 - 1)
    items: list[Item] = Field(min_length=1, max_length=MAX_ITEMS)
    parts: list[Part] = Field(min_length=1, max_length=3 * MAX_ITEMS)

    @model_validator(mode="after")
    def check_parts(self):
        if len({item.id for item in self.items}) != len(self.items):
            raise ValueError("Duplicate item IDs")
        if (self.schemaVersion == 4) != (self.page is not None):
            raise ValueError("Only v4 requires a publication page")
        if (self.schemaVersion == 5) != (self.creative is not None):
            raise ValueError("Only v5 accepts a creative site")
        if self.creative and {m.id for m in self.creative.media} != {i.id for i in self.items}:
            raise ValueError("Creative images must belong to this release")
        if self.page:
            if self.page.coverPhotoId not in {i.id for i in self.items}:
                raise ValueError("Cover must belong to this version")
            if len(self.items) != len(self.page.focus) or len(self.items) != len(self.page.wide):
                raise ValueError("Missing per-photo display settings")
        declared = {part.sha256 for part in self.parts}
        if len(declared) != len(self.parts):
            raise ValueError("Duplicate part digests")
        if declared != set().union(*(item.renditions.digests() for item in self.items)):
            raise ValueError("Parts must exactly match the display renditions")
        if self.schemaVersion < 3 and any(item.approvedCapture is not None for item in self.items):
            raise ValueError("Use manifest v3 to approve capture fields")
        if self.schemaVersion == 1:
            if self.audience or any(i.renditions.full or i.renditions.thumbnail for i in self.items):
                raise ValueError("Use manifest v2 for multiple renditions")
            if any(part.width * part.height > MAX_PIXELS for part in self.parts):
                raise ValueError("Image exceeds the pixel limit")
        else:
            if not self.audience:
                raise ValueError("A confirmed audience is required")
            parts = {part.sha256: part for part in self.parts}
            for item in self.items:
                for role, limit in (("thumbnail", 480), ("display", 1280), ("full", 2560)):
                    part = parts.get(getattr(item.renditions, role))
                    if part is None or max(part.width, part.height) > limit:
                        raise ValueError("Missing rendition or invalid dimensions")
        return self


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON key")
        result[key] = value
    return result


def parse_manifest(raw: bytes, supplied_digest: str) -> tuple[Manifest, str]:
    digest = sha256(raw).hexdigest()
    if not supplied_digest.isascii() or not compare_digest(digest, supplied_digest):
        raise ValueError("Manifest digest mismatch")
    json.loads(raw.decode("utf-8"), object_pairs_hook=unique_keys)
    return Manifest.model_validate_json(raw), digest
