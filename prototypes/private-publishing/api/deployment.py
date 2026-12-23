"""The installation chooses its mode. Clients cannot select server policy."""
import os
from fastapi import HTTPException


def mode():
    value = os.getenv("FRAYO_MODE", "self-hosted")
    if value not in ("hosted", "self-hosted"):
        raise RuntimeError("Unknown FRAYO_MODE")
    return value


def require_hosted():
    if mode() != "hosted":
        raise HTTPException(404, "Hosted unavailable")
