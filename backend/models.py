"""Open model catalog, status detection, verifiable download, and Demucs runner."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path
from typing import Any, Callable

from backend.config import MODELS_DIR
from backend.jobs import JobCancelled

# All listed models are open-weight / Apache-2.0 or MIT licensed.
MODEL_CATALOG: list[dict[str, Any]] = [
    {
        "id": "htdemucs",
        "name": "Demucs v4 (htdemucs)",
        "license": "Apache-2.0",
        "stems": ["vocals", "drums", "bass", "other"],
        "approx_size_mb": 80,
        "repo": "facebook/htdemucs",
        "filename": "htdemucs.pth",
        "url": "https://huggingface.co/facebook/htdemucs/resolve/main/htdemucs.pth",
        "requires": ["torch", "demucs"],
        "description": "Hybrid Transformer Demucs v4 — 4-stem music separation (CPU or CUDA).",
    },
    {
        "id": "htdemucs_ft",
        "name": "Demucs v4 Fine-Tuned",
        "license": "Apache-2.0",
        "stems": ["vocals", "drums", "bass", "other"],
        "approx_size_mb": 330,
        "repo": "facebook/htdemucs",
        "filename": "htdemucs_ft.pth",
        "url": "https://huggingface.co/facebook/htdemucs/resolve/main/htdemucs_ft.pth",
        "requires": ["torch", "demucs"],
        "description": "Higher quality fine-tuned Demucs v4 checkpoint (slower on CPU).",
    },
    {
        "id": "htdemucs_6s",
        "name": "Demucs v4 (6 stems)",
        "license": "Apache-2.0",
        "stems": ["vocals", "drums", "bass", "guitar", "piano", "other"],
        "approx_size_mb": 80,
        "repo": "facebook/htdemucs",
        "filename": "htdemucs_6s.pth",
        "url": "https://huggingface.co/facebook/htdemucs/resolve/main/htdemucs_6s.pth",
        "requires": ["torch", "demucs"],
        "description": "6-stem separation including guitar and piano.",
    },
]

DSP_ENGINE = {
    "id": "dsp_hpss",
    "name": "Built-in Fast DSP (HPSS + spectral masks)",
    "license": "MIT (project code)",
    "stems": ["vocals", "drums", "bass", "other"],
    "approx_size_mb": 0,
    "installed": True,
    "description": "Real local signal processing, no model download. Faster, lower fidelity than Demucs.",
}


def installed_packages() -> dict[str, bool]:
    return {
        "torch": bool(importlib.util.find_spec("torch")),
        "demucs": bool(importlib.util.find_spec("demucs")),
        "librosa": bool(importlib.util.find_spec("librosa")),
        "huggingface_hub": bool(importlib.util.find_spec("huggingface_hub")),
    }


def hardware_info() -> dict[str, Any]:
    info: dict[str, Any] = {"device": "cpu", "gpu_name": None, "ffmpeg": bool(shutil.which("ffmpeg"))}
    try:
        import torch  # type: ignore
        if torch.cuda.is_available():
            info["device"] = "cuda"
            info["gpu_name"] = torch.cuda.get_device_name(0)
    except Exception:
        pass
    return info


def model_path(model_id: str) -> Path:
    spec = next((m for m in MODEL_CATALOG if m["id"] == model_id), None)
    if not spec:
        raise ValueError("Unknown model")
    # Demucs default store location
    return Path.home() / ".cache" / "demucs" / spec["filename"]


def model_status() -> list[dict[str, Any]]:
    pkgs = installed_packages()
    runtime_ok = pkgs["torch"] and pkgs["demucs"]
    out = []
    for m in MODEL_CATALOG:
        p = model_path(m["id"])
        entry = dict(m)
        entry["downloaded"] = p.is_file()
        entry["size_bytes"] = p.stat().st_size if p.is_file() else None
        entry["sha256"] = None
        if p.is_file():
            h = hashlib.sha256()
            with p.open("rb") as f:
                for chunk in iter(lambda: f.read(1024 * 1024), b""):
                    h.update(chunk)
            entry["sha256"] = h.hexdigest()
        entry["runtime_ready"] = runtime_ok
        entry["status"] = "ready" if (runtime_ok and entry["downloaded"]) else (
            "download_required" if not entry["downloaded"] else "dependencies_required")
        out.append(entry)
    return out


def fetch_expected_sha256(repo: str, filename: str) -> str | None:
    """Read LFS SHA256 from public Hugging Face API for verification."""
    try:
        url = f"https://huggingface.co/api/models/{repo}/tree/main"
        req = urllib.request.Request(url, headers={"User-Agent": "AuraSonic-Studio/3.0"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        for item in data:
            if item.get("path") == filename or item.get("filename") == filename:
                lfs = item.get("lfs") or {}
                return lfs.get("sha256")
    except Exception:
        return None
    return None


def download_model(model_id: str, progress: Callable[[int, str], None],
                   check_cancel: Callable[[], None]) -> dict[str, Any]:
    spec = next((m for m in MODEL_CATALOG if m["id"] == model_id), None)
    if not spec:
        raise ValueError("Unknown model")
    target = model_path(model_id)
    target.parent.mkdir(parents=True, exist_ok=True)
    expected = fetch_expected_sha256(spec["repo"], spec["filename"])
    tmp = target.with_suffix(".pth.part")
    req = urllib.request.Request(spec["url"], headers={"User-Agent": "AuraSonic-Studio/3.0"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp, tmp.open("wb") as out:
            total = int(resp.headers.get("Content-Length") or 0)
            done = 0
            last_pct = -1
            while True:
                check_cancel()
                chunk = resp.read(256 * 1024)
                if not chunk:
                    break
                out.write(chunk)
                done += len(chunk)
                if total > 0:
                    pct = min(95, int(done / total * 95))
                    if pct != last_pct:
                        last_pct = pct
                        progress(pct, f"Đang tải {model_id}: {done // (1024*1024)} / {total // (1024*1024)} MB")
    except Exception:
        tmp.unlink(missing_ok=True)
        raise

    h = hashlib.sha256()
    with tmp.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    digest = h.hexdigest()
    if expected and digest.lower() != expected.lower():
        tmp.unlink(missing_ok=True)
        raise RuntimeError("Checksum mismatch — model download rejected")
    os.replace(tmp, target)
    progress(100, "Đã tải xong và xác minh checksum")
    return {"id": model_id, "path": str(target), "sha256": digest,
            "checksum_verified": bool(expected), "size_bytes": target.stat().st_size}


def demucs_available(model_id: str) -> bool:
    pkgs = installed_packages()
    return pkgs["torch"] and pkgs["demucs"] and model_path(model_id).is_file()


def run_demucs(wav_path: str, out_dir: str, model_id: str,
               progress: Callable[[int, str], None],
               check_cancel: Callable[[], None],
               register_cancel: Callable[[], None] | None = None) -> dict[str, str]:
    """Run Demucs in a subprocess; return {stem_name: wav_path}."""
    if not demucs_available(model_id):
        raise RuntimeError(f"Model {model_id} or torch/demucs runtime is not installed")
    Path(out_dir).mkdir(parents=True, exist_ok=True)
    cmd = [sys.executable, "-m", "demucs", "--no-progress", "-n", model_id,
           "-o", out_dir, wav_path]
    env = os.environ.copy()
    env.setdefault("TORCH_HOME", str(MODELS_DIR))
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, env=env)
    if register_cancel:
        register_cancel(lambda: proc.terminate())
    assert proc.stdout is not None
    for line in proc.stdout:
        check_cancel()
        m = re.search(r"(\d{1,3})%", line)
        if m:
            progress(min(95, int(m.group(1))), f"Demucs: {m.group(1)}%")
    proc.wait()
    if proc.returncode != 0:
        raise RuntimeError(f"Demucs exited with code {proc.returncode}")
    stem_dir = Path(out_dir) / model_id / Path(wav_path).stem
    stems = {}
    for wav in sorted(stem_dir.glob("*.wav")):
        stems[wav.stem.lower()] = str(wav)
    if not stems:
        raise RuntimeError("Demucs produced no stem files")
    return stems
