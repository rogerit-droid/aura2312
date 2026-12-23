#!/usr/bin/env python3
"""Launch AuraSonic Studio — Free Public Music Workstation.

Usage:
    python run.py                     # serves backend + built frontend on :8222
    python run.py --port 9000         # custom port
    python run.py --host 0.0.0.0      # allow LAN access
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from backend import models  # noqa: E402
from backend.config import WEB_DIST, ensure_dirs  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="AuraSonic Studio (free public workstation)")
    parser.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8222")))
    args = parser.parse_args()

    ensure_dirs()
    if not (WEB_DIST / "index.html").is_file():
        print("Frontend bundle missing — run: cd web && npm install && npm run build", file=sys.stderr)
        raise SystemExit(1)

    import uvicorn

    pkgs = models.installed_packages()
    hw = models.hardware_info()
    print("=" * 68)
    print("  AuraSonic Studio v3.0.0 — Free Public Music Workstation")
    print("  No login · No admin · No tokens · No payments · Local-first")
    print(f"  URL: http://{args.host}:{args.port}")
    print(f"  Runtime: {hw['device']} | ffmpeg={hw['ffmpeg']} | "
          f"torch={pkgs['torch']} | demucs={pkgs['demucs']}")
    print("=" * 68)
    uvicorn.run("backend.server:app", host=args.host, port=args.port)


if __name__ == "__main__":
    main()
