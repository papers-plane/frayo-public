"""Publication theme selection and immutable snapshots. No package code is executed."""
import json
from hashlib import sha256
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from psycopg.types.json import Jsonb

from api.admin_auth import PREFIX, check_browser, current_actor
from api.db import connect
from api.policy import audit, lock_policy
from api.theme_catalog import DEFINITIONS


GALLERY = "/sites/{site_id}/galleries/{gallery_id}"
SETTINGS = GALLERY + "/publication-theme"
CHAPTERS = GALLERY + "/releases/{release_id}/theme-chapters"
router = APIRouter(prefix=PREFIX, dependencies=[Depends(check_browser)])
CATALOG = {(entry["id"], entry["version"]): entry for entry in DEFINITIONS}


def theme_digest(definition):
    canonical = json.dumps(definition, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return sha256(canonical.encode()).hexdigest()


# Retain reviewed definitions for old publications when adding new versions.
REVIEWED_DIGESTS = frozenset(theme_digest(entry) for entry in DEFINITIONS if entry["apiMajor"] in (1, 2))


class Selection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(max_length=64)
    version: str = Field(max_length=32)


class Chapter(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=120, pattern=r"\S")
    text: str = Field(default="", max_length=500)
    layout: Literal["Grid", "Masonry", "Editorial", "Story", "Justified"]
    coverId: UUID | None = None
    itemIds: list[UUID] = Field(min_length=1, max_length=100)


class Chapters(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chapters: list[Chapter] = Field(max_length=100)


def settings_row(db, site_id, gallery_id):
    return db.execute("""SELECT theme_id AS id, version FROM gallery_publication_theme
        WHERE (site_id,gallery_id)=(%s,%s)""", (site_id, gallery_id)).fetchone()


def settings_payload(db, site_id, gallery_id):
    return {"selection": settings_row(db, site_id, gallery_id), "catalog": [
        {key: entry[key] for key in ("id", "version", "apiMajor", "name")} for entry in DEFINITIONS
    ]}


@router.get(SETTINGS)
def settings(request: Request, site_id: UUID, gallery_id: UUID):
    from api.editorial import get_gallery

    with connect() as db:
        current_actor(db, request, site_id, ("owner",))
        get_gallery(db, site_id, gallery_id)
        return settings_payload(db, site_id, gallery_id)


class ThemeDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    selection: Selection | None


@router.put(SETTINGS)
def choose_theme(request: Request, site_id: UUID, gallery_id: UUID, data: ThemeDraft):
    from api.editorial import get_gallery

    with connect() as db:
        lock_policy(db)
        actor = current_actor(db, request, site_id, ("owner",))
        get_gallery(db, site_id, gallery_id, lock=True)
        if data.selection is None:
            db.execute("DELETE FROM gallery_publication_theme WHERE (site_id,gallery_id)=(%s,%s)", (site_id, gallery_id))
        else:
            identity = data.selection.id, data.selection.version
            if identity not in CATALOG:
                raise HTTPException(422, "未知主题版本")
            db.execute("""INSERT INTO gallery_publication_theme VALUES (%s,%s,%s,%s)
                ON CONFLICT (site_id,gallery_id) DO UPDATE SET theme_id=excluded.theme_id,version=excluded.version""",
                (site_id, gallery_id, *identity))
        audit(db, site_id, actor["id"], "publication.theme.draft", gallery_id)
        return settings_payload(db, site_id, gallery_id)


def capture_theme(db, site_id, gallery_id, release_id):
    selected = settings_row(db, site_id, gallery_id)
    if selected is None:
        return
    definition = CATALOG.get((selected["id"], selected["version"]))
    if definition is None:
        raise HTTPException(409, "选中的主题版本不可用，请重新选择")
    db.execute("""INSERT INTO release_theme(site_id,gallery_id,release_id,definition,digest)
        VALUES (%s,%s,%s,%s,%s)""", (site_id, gallery_id, release_id, Jsonb(definition), theme_digest(definition)))


def release_theme(db, site_id, gallery_id, release_id):
    return db.execute("""SELECT definition,digest,chapters,sealed FROM release_theme
        WHERE (site_id,gallery_id,release_id)=(%s,%s,%s)""", (site_id, gallery_id, release_id)).fetchone()


def seal_theme(db, site_id, gallery_id, release_id):
    db.execute("""UPDATE release_theme SET sealed=true
        WHERE (site_id,gallery_id,release_id)=(%s,%s,%s) AND NOT sealed""", (site_id, gallery_id, release_id))


@router.get(CHAPTERS)
def inspect_chapters(request: Request, site_id: UUID, gallery_id: UUID, release_id: UUID):
    from api.editorial import get_release

    with connect() as db:
        current_actor(db, request, site_id, ("owner",))
        get_release(db, site_id, gallery_id, release_id)
        return {"theme": release_theme(db, site_id, gallery_id, release_id)}


@router.put(CHAPTERS)
def edit_chapters(request: Request, site_id: UUID, gallery_id: UUID, release_id: UUID, data: Chapters):
    from api.editorial import get_gallery, get_release

    scope = site_id, gallery_id, release_id
    with connect() as db:
        lock_policy(db)
        actor = current_actor(db, request, site_id, ("owner",))
        get_gallery(db, site_id, gallery_id, lock=True)
        release = get_release(db, *scope)
        theme = release_theme(db, *scope)
        if not theme or theme["definition"]["apiMajor"] != 2 or theme["sealed"] or release["state"] not in {"pending_review", "approved"}:
            raise HTTPException(409, "仅可编辑未发布的 API 2.0 版本章节")
        if db.execute("SELECT 1 FROM release_withdrawal WHERE (site_id,gallery_id,release_id)=(%s,%s,%s)", scope).fetchone():
            raise HTTPException(409, "版本已撤回")
        item_ids = [r["id"] for r in db.execute("""SELECT id FROM release_item
            WHERE (site_id,gallery_id,release_id)=(%s,%s,%s) ORDER BY position""", scope)]
        if data.chapters and [item for chapter in data.chapters for item in chapter.itemIds] != item_ids:
            raise HTTPException(422, "章节须按发布顺序完整分配照片，每张仅能出现一次")
        if any(chapter.coverId and chapter.coverId not in chapter.itemIds for chapter in data.chapters):
            raise HTTPException(422, "章节封面必须属于当前章节")
        chapters = data.model_dump(mode="json")["chapters"]
        db.execute("UPDATE release_theme SET chapters=%s WHERE (site_id,gallery_id,release_id)=(%s,%s,%s)",
                   (Jsonb(chapters), *scope))
        audit(db, site_id, actor["id"], "publication.theme.chapters", release_id)
        return {"theme": {**theme, "chapters": chapters}}


def visible_theme(db, site_id, gallery_id, release_id, visible_items):
    row = release_theme(db, site_id, gallery_id, release_id)
    if not row or not row["sealed"] or row["digest"] not in REVIEWED_DIGESTS:
        return None
    if theme_digest(row["definition"]) != row["digest"]:
        return None
    try:
        chapters = Chapters.model_validate({"chapters": row["chapters"]}).model_dump(mode="json")["chapters"]
    except ValidationError:
        return None
    visible = {str(item.id) for item in visible_items}
    chapters = [{**chapter, "itemIds": [item for item in chapter["itemIds"] if item in visible],
                 "coverId": chapter["coverId"] if chapter["coverId"] in visible else None} for chapter in chapters]
    return {"definition": row["definition"], "digest": row["digest"],
            "chapters": [chapter for chapter in chapters if chapter["itemIds"]]}
