"""Creative Site v1 in release v5. URLs and dimensions are exclusively server generated."""
import os
from pathlib import Path
import re
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Key = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,128}$")]
Text = Annotated[str, StringConstraints(max_length=2000)]
Template = Literal["Minimal Portfolio", "Editorial Magazine", "Darkroom", "Modern Portfolio",
                   "Photo Journal", "Model Showcase", "Minimal Blog", "Editorial Blog",
                   "Photo Journal Blog", "Technical Tutorial"]


def reader_dir():
    path = Path(os.environ.get("FRAYO_CREATIVE_READER_DIR", ""))
    if path.is_absolute() and (path/"index.html").is_file() and (path/"assets").is_dir():
        return path


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class Style(Strict):
    ratio: str | None = Field(None, pattern=r"^(original|auto|[0-9.]{1,6}([:/][0-9.]{1,6})?)$")
    fit: Literal["contain","cover"] | None = None
    align: Literal["left","center","right"] | None = None
    x: float | None = Field(None, ge=0, le=100)
    y: float | None = Field(None, ge=0, le=100)
    columns: int | None = Field(None, ge=1, le=24)
    color: str | None = Field(None, pattern=r"^#[a-fA-F0-9]{6}$")
    background: str | None = Field(None, pattern=r"^#[a-fA-F0-9]{6}$")
    hidden: bool | None = None
    reverse: bool | None = None
    size: float | None = Field(None, ge=0, le=512)
    weight: float | None = Field(None, ge=0, le=1000)
    gap: float | None = Field(None, ge=0, le=512)
    margin: float | None = Field(None, ge=0, le=1024)
    line: float | None = Field(None, ge=0, le=10)
    width: float | None = Field(None, ge=0, le=8192)
    height: float | None = Field(None, ge=0, le=8192)
    radius: float | None = Field(None, ge=0, le=1024)


class Styled(Strict):
    style: Style | None = None
    tablet: Style | None = None
    mobile: Style | None = None


class Shot(Styled):
    id: UUID
    caption: Text | None = None


def check_node(node, depth=0):
    if depth > 32 or not isinstance(node, dict) or node.keys() - {"type","attrs","text","marks","content"}:
        raise ValueError("Invalid rich document")
    kind = node.get("type")
    if kind not in ("doc","paragraph","heading","blockquote","bulletList","orderedList","listItem",
                    "table","tableRow","tableCell","tableHeader","hardBreak","horizontalRule","codeBlock","text"):
        raise ValueError("Unsupported rich node")
    if depth == 0 and kind != "doc":
        raise ValueError("Expected a rich document")
    attrs = node.get("attrs", {})
    allowed = {"heading":{"level"}, "orderedList":{"start","type"}, "codeBlock":{"language"},
               "tableCell":{"colspan","rowspan","colwidth","align"}, "tableHeader":{"colspan","rowspan","colwidth","align"}}
    if not isinstance(attrs,dict) or attrs.keys()-allowed.get(kind,set()) or any(
            x is not None and type(x) not in (int,str) for x in attrs.values()):
        raise ValueError("Unsupported node attributes")
    if kind == "heading" and attrs.get("level") not in (1,2,3,4):
        raise ValueError("Unsupported heading")
    if not isinstance(node.get("text",""),str) or not isinstance(node.get("marks",[]),list):
        raise ValueError("Invalid rich text")
    for mark in node.get("marks",[]):
        if not isinstance(mark,dict) or mark.keys()-{"type","attrs"} or not isinstance(mark.get("attrs",{}),dict):
            raise ValueError("Invalid mark")
        name, cfg = mark.get("type"), mark.get("attrs",{})
        if name == "link":
            link = cfg.get("href")
            if cfg.keys()-{"href","target","rel","class","title"} or not isinstance(link,str) or not re.fullmatch(
                    r"https://[^\s\\]+",link) or not urlsplit(link).hostname or "@" in urlsplit(link).netloc:
                raise ValueError("Unsafe link")
            mark["attrs"]={"href":link}
        elif name == "textStyle":
            if cfg.keys()!={"color"} or not re.fullmatch(r"#[a-fA-F0-9]{6}",str(cfg.get("color"))):
                raise ValueError("Invalid color")
        elif name not in ("bold","italic","underline","strike","code","highlight") or cfg:
            raise ValueError("Invalid mark")
    if not isinstance(node.get("content",[]),list):
        raise ValueError("Malformed rich content")
    for child in node.get("content",[]):
        check_node(child,depth+1)


class Block(Styled):
    id: Key
    version: Literal[1]
    kind: Literal["heading","text","photos","compare","quote","divider","space","chapter","parameters","related","toc"]
    text: str | None = Field(None,max_length=65536)
    rich: dict | None = None
    layout: Literal["Masonry","Justified","Grid","Aspect Grid","Magazine","Full Width","Split","Editorial",
                    "Carousel","Slideshow","Mosaic","Mixed"] | None = None
    shots: list[Shot] = Field(default_factory=list,max_length=100)
    target: Key | None = None


class Page(Styled):
    id: Key
    title: Text
    mode: Literal["Blog","Gallery","Story"]
    template: Template
    blocks: list[Block] = Field(max_length=500)
    slug: str = Field(pattern=r"^[\p{L}0-9_-]{1,128}$")
    seoTitle: Text | None = None
    published: bool | None = None
    archived: bool | None = None
    pinned: bool | None = None
    draft: Literal[False] = False
    nav: bool | None = None
    blogIndex: bool | None = None
    description: Text | None = None
    author: Text | None = None
    date: Text | None = None
    category: Text | None = None
    tags: list[Text] = Field(default_factory=list,max_length=64)
    cover: UUID | None = None


class Medium(Strict):
    id: UUID
    alt: Text


class Creative(Strict):
    version: Literal[1]
    id: Key
    title: Text
    pages: list[Page] = Field(min_length=1,max_length=100)
    media: list[Medium] = Field(min_length=1,max_length=100)
    home: Key | None = None
    description: Text | None = None
    logo: UUID | None = None
    cover: UUID | None = None
    defaultTemplate: Template | None = None

    @model_validator(mode="after")
    def closed_scope(self):
        pages = {p.id for p in self.pages}
        if len(pages)!=len(self.pages) or len({p.slug.casefold() for p in self.pages})!=len(pages):
            raise ValueError("Duplicate creative page")
        if self.home and self.home not in pages:
            raise ValueError("Unpublished homepage")
        media = {self.logo,self.cover}
        for p in self.pages:
            if p.mode=="Blog" and not p.published:
                raise ValueError("Unpublished page")
            if len({b.id for b in p.blocks})!=len(p.blocks):
                raise ValueError("Duplicate block")
            media.add(p.cover)
            for b in p.blocks:
                if (b.target or b.kind=="related") and b.target not in pages:
                    raise ValueError("External reference")
                if b.rich is not None:
                    check_node(b.rich)
                media.update(s.id for s in b.shots)
        media.discard(None)
        if len(media)!=len(self.media) or media!={m.id for m in self.media}:
            raise ValueError("Missing or unused media")
        return self
