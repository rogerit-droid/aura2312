"""Paths and runtime configuration for the local-first public workstation."""

from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("AURASONIC_DATA_DIR", str(ROOT / "data"))).resolve()
WORKSPACES_DIR = DATA_DIR / "workspaces"
MODELS_DIR = DATA_DIR / "models"
CACHE_DIR = DATA_DIR / "cache"
WEB_DIST = ROOT / "web" / "dist"
COOKIE_NAME = "aurasonic_workspace"
SAMPLE_RATE = 44100
MAX_UPLOAD_BYTES = 120 * 1024 * 1024  # 120 MB per audio asset


def ensure_dirs() -> None:
    for path in (DATA_DIR, WORKSPACES_DIR, MODELS_DIR, CACHE_DIR):
        path.mkdir(parents=True, exist_ok=True)
