"""Site-scoped, versioned theme configuration for the visitor renderer."""
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict
from psycopg.types.json import Jsonb

from api.admin_auth import PREFIX, check_browser, current_actor
from api.db import connect
from api.policy import audit

router = APIRouter(prefix=PREFIX, dependencies=[Depends(check_browser)])
ROUTE = "/sites/{site_id}/visitor-theme"


class ThemeConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    palette: Literal["paper", "charcoal"] = "paper"
    defaultLayout: Literal["masonry", "grid"] = "masonry"
    spacing: Literal["airy", "compact"] = "airy"


class Theme(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: Literal["portfolio", "contact-sheet"] = "portfolio"
    version: Literal["1.0.0"] = "1.0.0"
    config: ThemeConfig = ThemeConfig()


def get_theme(db, site_id):
    row = db.execute("SELECT theme_id AS id,version,config FROM gallery_site_theme WHERE site_id=%s",
                     (site_id,)).fetchone()
    return {**(row or Theme().model_dump()), "apiMajor":1}


@router.get(ROUTE)
def theme_settings(request: Request, site_id: UUID):
    with connect() as db:
        current_actor(db,request,site_id,("owner",))
        return get_theme(db,site_id)


@router.put(ROUTE)
def change_theme(request: Request, site_id: UUID, theme: Theme):
    with connect() as db:
        actor = current_actor(db,request,site_id,("owner",))
        db.execute("""INSERT INTO gallery_site_theme(site_id,theme_id,version,config) VALUES (%s,%s,%s,%s)
            ON CONFLICT(site_id) DO UPDATE SET theme_id=excluded.theme_id,version=excluded.version,config=excluded.config""",
                   (site_id,theme.id,theme.version,Jsonb(theme.config.model_dump())))
        audit(db,site_id,actor["id"],"visitor.theme.updated",site_id)
        return get_theme(db,site_id)
