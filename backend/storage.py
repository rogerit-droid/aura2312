"""Local-first workspace storage: JSON manifests + WAV assets (no database, no audio blobs in SQLite)."""

from __future__ import annotations

import json
import os
import re
import shutil
import time
import uuid
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf

from backend import audio
from backend.config import SAMPLE_RATE, WORKSPACES_DIR, ensure_dirs

UUID_RE = re.compile(r"^[0-9a-f]{32}$")


def now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _uid() -> str:
    return uuid.uuid4().hex


def _atomic_write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def create_workspace() -> str:
    ensure_dirs()
    ws_id = _uid()
    ws = WORKSPACES_DIR / ws_id
    ws.mkdir(parents=True, exist_ok=True)
    (ws / "projects").mkdir(exist_ok=True)
    (ws / "models").mkdir(exist_ok=True)
    _atomic_write_json(ws / "workspace.json", {"id": ws_id, "created_at": now(), "version": 3})
    return ws_id


def workspace_path(ws_id: str) -> Path:
    if not ws_id or not UUID_RE.fullmatch(ws_id):
        raise ValueError("Invalid workspace id")
    path = WORKSPACES_DIR / ws_id
    if not path.is_dir():
        raise FileNotFoundError("Workspace not found")
    return path


def default_manifest(name: str = "Untitled Session") -> dict[str, Any]:
    return {
        "id": _uid(),
        "name": name,
        "bpm": 120.0,
        "beats_per_bar": 4,
        "musical_key": "C",
        "created_at": now(),
        "updated_at": now(),
        "tracks": [
            {"id": "t1", "name": "Vocals", "color": "#ff5b7a", "volume": 0.9,
             "pan": 0.0, "mute": False, "solo": False, "eq_low": 0, "eq_high": 1,
             "reverb": 0.12, "delay": 0.0},
            {"id": "t2", "name": "Drums", "color": "#38bdf8", "volume": 0.85,
             "pan": 0.0, "mute": False, "solo": False, "eq_low": 0, "eq_high": 0,
             "reverb": 0.0, "delay": 0.0},
            {"id": "t3", "name": "Bass", "color": "#4ad295", "volume": 0.85,
             "pan": 0.0, "mute": False, "solo": False, "eq_low": 1, "eq_high": -1,
             "reverb": 0.0, "delay": 0.0},
            {"id": "t4", "name": "Instruments", "color": "#f5b942", "volume": 0.8,
             "pan": 0.0, "mute": False, "solo": False, "eq_low": 0, "eq_high": 0,
             "reverb": 0.16, "delay": 0.04},
        ],
        "clips": [],
        "notes": [],
        "master": {"volume": 0.9, "eq_low": 0, "eq_mid": 0, "eq_high": 0,
                   "compression": 0.25, "reverb": 0.05, "normalize": True,
                   "target_lufs": -14.0, "ceiling_db": -1.0},
    }


def project_dir(ws_id: str, project_id: str) -> Path:
    if not re.fullmatch(r"[0-9a-f]{32}", project_id):
        raise ValueError("Invalid project id")
    path = workspace_path(ws_id) / "projects" / project_id
    if not path.is_dir():
        raise FileNotFoundError("Project not found")
    return path


def list_projects(ws_id: str) -> list[dict[str, Any]]:
    root = workspace_path(ws_id) / "projects"
    out = []
    for p in sorted(root.glob("*/manifest.json"), key=lambda x: x.stat().st_mtime, reverse=True):
        try:
            m = json.loads(p.read_text(encoding="utf-8"))
            out.append({
                "id": m["id"], "name": m.get("name", "Untitled"),
                "bpm": m.get("bpm", 120), "updated_at": m.get("updated_at"),
                "clips": len(m.get("clips", [])), "tracks": len(m.get("tracks", [])),
                "duration_s": round(max((c.get("start", 0) + c.get("duration", 0)
                                         for c in m.get("clips", [])), default=0.0), 2),
                "has_autosave": (p.parent / "autosave.json").exists(),
            })
        except Exception:
            continue
    return out


def get_project(ws_id: str, project_id: str, *, recover: bool = False) -> dict[str, Any]:
    pdir = project_dir(ws_id, project_id)
    autosave = pdir / "autosave.json"
    manifest = pdir / "manifest.json"
    if recover and autosave.exists() and (not manifest.exists() or autosave.stat().st_mtime > manifest.stat().st_mtime):
        m = json.loads(autosave.read_text(encoding="utf-8"))
    else:
        m = json.loads(manifest.read_text(encoding="utf-8"))
    m["assets"] = list_assets(ws_id, project_id)
    return m


def save_project(ws_id: str, project_id: str, manifest: dict[str, Any],
                 *, autosave: bool = False) -> dict[str, Any]:
    if not re.fullmatch(r"[0-9a-f]{32}", project_id):
        raise ValueError("Invalid project id")
    pdir = workspace_path(ws_id) / "projects" / project_id
    (pdir / "assets").mkdir(parents=True, exist_ok=True)
    (pdir / "renders").mkdir(parents=True, exist_ok=True)
    manifest = dict(manifest)
    manifest["id"] = project_id
    manifest["updated_at"] = now()
    target = pdir / ("autosave.json" if autosave else "manifest.json")
    if not autosave and (pdir / "manifest.json").exists():
        shutil.copy2(pdir / "manifest.json", pdir / "manifest.bak.json")
    _atomic_write_json(target, manifest)
    return manifest


def create_project(ws_id: str, name: str = "Untitled Session") -> dict[str, Any]:
    m = default_manifest(name)
    save_project(ws_id, m["id"], m)
    return get_project(ws_id, m["id"])


def delete_project(ws_id: str, project_id: str) -> None:
    shutil.rmtree(project_dir(ws_id, project_id))


def _asset_json(pdir: Path, asset_id: str) -> Path:
    return pdir / "assets" / f"{asset_id}.json"


def _asset_wav(pdir: Path, asset_id: str) -> Path:
    return pdir / "assets" / f"{asset_id}.wav"


def save_asset(ws_id: str, project_id: str, data: bytes, name: str,
               kind: str = "audio") -> dict[str, Any]:
    pdir = project_dir(ws_id, project_id)
    (pdir / "assets").mkdir(exist_ok=True)
    decoded = audio.decode_audio(data)
    asset_id = _uid()
    wav_path = _asset_wav(pdir, asset_id)
    sf.write(wav_path, decoded, SAMPLE_RATE, subtype="PCM_16", format="WAV")
    meta = {
        "id": asset_id,
        "name": Path(name or "audio.wav").name[:160],
        "kind": kind,
        "duration_s": round(len(decoded) / SAMPLE_RATE, 3),
        "sample_rate": SAMPLE_RATE,
        "channels": 2,
        "size_bytes": wav_path.stat().st_size,
        "created_at": now(),
        "peaks": audio.waveform_peaks(decoded, 1000),
    }
    _atomic_write_json(_asset_json(pdir, asset_id), meta)
    return meta


def save_asset_array(ws_id: str, project_id: str, array: np.ndarray, name: str,
                     kind: str = "stem") -> dict[str, Any]:
    buf = __import__("io").BytesIO()
    sf.write(buf, np.clip(array, -1, 1), SAMPLE_RATE, subtype="PCM_16", format="WAV")
    return save_asset(ws_id, project_id, buf.getvalue(), name, kind)


def load_asset(ws_id: str, project_id: str, asset_id: str) -> np.ndarray | None:
    try:
        pdir = project_dir(ws_id, project_id)
        if not re.fullmatch(r"[0-9a-f]{32}", asset_id):
            return None
        p = _asset_wav(pdir, asset_id)
        if not p.exists():
            return None
        arr, _ = sf.read(p, dtype="float32", always_2d=True)
        return np.asarray(arr, dtype=np.float32)
    except Exception:
        return None


def load_asset_by_id(ws_id: str, asset_id: str, project_ids: list[str] | None = None) -> Path | None:
    root = workspace_path(ws_id) / "projects"
    for p in (root / project_ids if project_ids else root.iterdir()):
        wav = _asset_wav(p, asset_id)
        if wav.exists():
            return wav
    return None


def get_asset_meta(ws_id: str, project_id: str, asset_id: str) -> dict[str, Any] | None:
    pdir = project_dir(ws_id, project_id)
    if not re.fullmatch(r"[0-9a-f]{32}", asset_id):
        return None
    p = _asset_json(pdir, asset_id)
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None


def list_assets(ws_id: str, project_id: str) -> list[dict[str, Any]]:
    pdir = project_dir(ws_id, project_id)
    out = []
    for p in sorted((pdir / "assets").glob("*.json")):
        try:
            out.append(json.loads(p.read_text(encoding="utf-8")))
        except Exception:
            continue
    return out


def delete_asset(ws_id: str, project_id: str, asset_id: str) -> None:
    pdir = project_dir(ws_id, project_id)
    _asset_wav(pdir, asset_id).unlink(missing_ok=True)
    _asset_json(pdir, asset_id).unlink(missing_ok=True)
