"""AuraSonic Studio — Free Public Music Workstation API (no login, no tokens, no admin, no payments)."""

from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
from typing import Any

from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response as RawResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend import audio, models, storage
from backend.config import COOKIE_NAME, MAX_UPLOAD_BYTES, WEB_DIST
from backend.jobs import JobCancelled, jobs

app = FastAPI(title="AuraSonic Studio — Free Public Workstation", version="3.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"https?://.*",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Audio-Metrics", "X-Export-Filename"],
)

FORMATS = ["wav", "mp3", "flac", "ogg", "m4a"]


# --------------------------------------------------------------------------- #
# Isolated random guest workspace (no authentication anywhere)
# --------------------------------------------------------------------------- #

def get_workspace(request: Request, response: Response) -> str:
    ws_id = request.cookies.get(COOKIE_NAME)
    if ws_id:
        try:
            storage.workspace_path(ws_id)
            return ws_id
        except Exception:
            pass
    ws_id = storage.create_workspace()
    response.set_cookie(COOKIE_NAME, ws_id, httponly=True, samesite="lax",
                        max_age=365 * 86400, path="/")
    return ws_id


async def _read_upload(file: UploadFile) -> bytes:
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "Audio file exceeds 120 MB limit")
    if not data:
        raise HTTPException(400, "Empty upload")
    return data


class SaveProjectBody(BaseModel):
    manifest: dict[str, Any]
    autosave: bool = False


class RenderBody(BaseModel):
    manifest: dict[str, Any]
    format: str = "wav"
    filename: str = "AuraSonic_Mix"


class AssetRefBody(BaseModel):
    asset_id: str | None = None
    project_id: str | None = None


class TranscribeBody(BaseModel):
    asset_id: str | None = None
    project_id: str | None = None
    bpm: float = 120.0
    beats_per_bar: int = 4


class VocalAnalyzeBody(BaseModel):
    asset_id: str
    project_id: str
    target_midi: list[float] | None = None


class VocalProcessBody(BaseModel):
    asset_id: str
    project_id: str
    strength: float = 0.8
    pitch_shift_semitones: float = 0.0
    time_stretch: float = 1.0
    timing_align: bool = False
    bpm: float = 120.0
    target_midi: list[float] | None = None
    name: str = "Vocal Processed"


class StemBody(BaseModel):
    asset_id: str
    project_id: str
    engine: str = "dsp_hpss"  # dsp_hpss | demucs
    model: str = "htdemucs"


# --------------------------------------------------------------------------- #
# Health / catalog / workspace
# --------------------------------------------------------------------------- #

@app.get("/api/health")
@app.get("/health")
def health():
    return {"ok": True, "name": "AuraSonic Studio", "version": "3.0.0",
            "mode": "public-free", "login_required": False, "admin_exists": False}


@app.get("/api/catalog")
@app.get("/instruments")
def catalog():
    return {
        "mode": "public-free",
        "engines": [models.DSP_ENGINE],
        "models": models.model_status(),
        "packages": models.installed_packages(),
        "hardware": models.hardware_info(),
        "formats": FORMATS,
        "features": ["multitrack", "recording", "pitch_correction", "stem_separation", "mixing", "mastering"],
    }


@app.get("/api/workspace")
def workspace_info(ws_id: str = Depends(get_workspace)):
    return {
        "workspace_id": ws_id,
        "guest_mode": True,
        "login_required": False,
        "projects": storage.list_projects(ws_id),
        "catalog": catalog(),
        "jobs": jobs.list(ws_id),
    }


@app.post("/api/workspace/reset")
def reset_workspace(response: Response, ws_id: str = Depends(get_workspace)):
    """Clear only this browser's isolated workspace data, then assign a fresh random ID."""
    import shutil
    shutil.rmtree(storage.workspace_path(ws_id))
    new_id = storage.create_workspace()
    response.set_cookie(COOKIE_NAME, new_id, httponly=True, samesite="lax",
                        max_age=365 * 86400, path="/")
    return {"workspace_id": new_id}


# --------------------------------------------------------------------------- #
# Projects (manifest JSON + WAV assets)
# --------------------------------------------------------------------------- #

@app.get("/api/projects")
def list_projects(ws_id: str = Depends(get_workspace)):
    return {"projects": storage.list_projects(ws_id)}


@app.post("/api/projects")
def create_project(body: dict[str, Any] | None = None, ws_id: str = Depends(get_workspace)):
    name = (body or {}).get("name") or "Untitled Session"
    return storage.create_project(ws_id, str(name)[:120])


@app.get("/api/projects/{project_id}")
def load_project(project_id: str, recover: bool = False, ws_id: str = Depends(get_workspace)):
    try:
        return storage.get_project(ws_id, project_id, recover=recover)
    except FileNotFoundError:
        raise HTTPException(404, "Project not found")
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.put("/api/projects/{project_id}")
def save_project(project_id: str, body: SaveProjectBody, ws_id: str = Depends(get_workspace)):
    try:
        m = storage.save_project(ws_id, project_id, body.manifest, autosave=body.autosave)
        return {"ok": True, "updated_at": m["updated_at"], "name": m.get("name")}
    except FileNotFoundError:
        raise HTTPException(404, "Project not found")
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.delete("/api/projects/{project_id}")
def delete_project(project_id: str, ws_id: str = Depends(get_workspace)):
    try:
        storage.delete_project(ws_id, project_id)
        return {"ok": True}
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, "Project not found")


@app.post("/api/projects/{project_id}/assets")
async def upload_asset(project_id: str, file: UploadFile = File(...),
                       kind: str = Form("audio"), ws_id: str = Depends(get_workspace)):
    try:
        data = await _read_upload(file)
        meta = storage.save_asset(ws_id, project_id, data, file.filename or "audio.wav", kind)
        return {"asset": meta}
    except FileNotFoundError:
        raise HTTPException(404, "Project not found")
    except Exception as e:
        raise HTTPException(400, f"Cannot decode audio: {e}")


@app.get("/api/projects/{project_id}/assets/{asset_id}")
def get_asset(project_id: str, asset_id: str, ws_id: str = Depends(get_workspace)):
    try:
        p = storage._asset_wav(storage.project_dir(ws_id, project_id), asset_id)
        if not p.exists():
            raise HTTPException(404, "Asset not found")
        return FileResponse(p, media_type="audio/wav", filename=f"{asset_id}.wav")
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, "Asset not found")


@app.get("/api/projects/{project_id}/assets/{asset_id}/peaks")
def get_asset_peaks(project_id: str, asset_id: str, buckets: int = 1000,
                    ws_id: str = Depends(get_workspace)):
    try:
        meta = storage.get_asset_meta(ws_id, project_id, asset_id)
        arr = storage.load_asset(ws_id, project_id, asset_id)
        if meta is None or arr is None:
            raise HTTPException(404, "Asset not found")
        return {"asset_id": asset_id, "duration_s": meta["duration_s"],
                "peaks": audio.waveform_peaks(arr, min(4000, max(50, buckets)))}
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, "Asset not found")


@app.delete("/api/projects/{project_id}/assets/{asset_id}")
def delete_asset(project_id: str, asset_id: str, ws_id: str = Depends(get_workspace)):
    try:
        storage.delete_asset(ws_id, project_id, asset_id)
        return {"ok": True}
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, "Project not found")


# --------------------------------------------------------------------------- #
# Offline render / export with real validation
# --------------------------------------------------------------------------- #

@app.post("/api/projects/{project_id}/render")
def render_project(project_id: str, body: RenderBody, ws_id: str = Depends(get_workspace)):
    try:
        pdir = storage.project_dir(ws_id, project_id)
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, "Project not found")
    fmt = body.format.lower().lstrip(".")
    if fmt not in FORMATS:
        raise HTTPException(400, f"Unsupported format. Use one of: {', '.join(FORMATS)}")
    manifest = body.manifest
    try:
        mixed = audio.mix_clips(
            manifest.get("clips", []), manifest.get("tracks", []),
            manifest.get("master", {}),
            lambda aid: storage.load_asset(ws_id, project_id, aid),
            duration_s=manifest.get("duration_s"),
            notes=manifest.get("notes", []),
            chords=manifest.get("chords", []),
            bpm=manifest.get("bpm", 120.0),
        )
    except Exception as e:
        raise HTTPException(400, f"Render failed: {e}")
    if len(mixed) == 0:
        raise HTTPException(400, "Nothing to render: add at least one audio clip")
    data = audio.encode_audio(mixed, fmt)
    metrics = audio.audio_metrics(audio.decode_audio(data))
    if not metrics["valid"] or metrics["duration_s"] < 0.05 or len(data) < 256:
        raise HTTPException(500, "Render validation failed: empty or invalid audio")
    safe_name = "".join(c if c.isalnum() or c in "-_ " else "_" for c in body.filename).strip()[:100] or "AuraSonic_Mix"
    filename = f"{safe_name}.{fmt}"
    (pdir / "renders").mkdir(exist_ok=True)
    (pdir / "renders" / filename).write_bytes(data)
    return RawResponse(
        content=data, media_type=f"audio/{'mpeg' if fmt == 'mp3' else fmt}",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Audio-Metrics": json.dumps(metrics),
            "X-Export-Filename": filename,
            "Access-Control-Expose-Headers": "X-Audio-Metrics,X-Export-Filename",
        },
    )


@app.post("/api/projects/{project_id}/export/midi")
def export_midi(project_id: str, body: dict[str, Any], ws_id: str = Depends(get_workspace)):
    """Export score/chords/lyrics as a standard .mid file (no external deps)."""
    try:
        storage.project_dir(ws_id, project_id)
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, "Project not found")
    manifest = body.get("manifest") or body
    data = audio.export_midi(
        manifest.get("notes", []), manifest.get("chords", []),
        manifest.get("lyrics", []), float(manifest.get("bpm", 120.0)),
        int(manifest.get("beats_per_bar", 4)),
    )
    filename = "".join(c if c.isalnum() or c in "-_ " else "_"
                       for c in str(body.get("filename", "AuraSonic_Score"))).strip()[:80] or "AuraSonic_Score"
    return RawResponse(content=data, media_type="audio/midi",
                       headers={"Content-Disposition": f'attachment; filename="{filename}.mid"',
                                "X-Export-Filename": f"{filename}.mid",
                                "Access-Control-Expose-Headers": "X-Export-Filename"})


@app.get("/api/projects/{project_id}/renders/{filename}")
def download_render(project_id: str, filename: str, ws_id: str = Depends(get_workspace)):
    try:
        p = storage.project_dir(ws_id, project_id) / "renders" / Path(filename).name
        if not p.is_file():
            raise HTTPException(404, "Render not found")
        return FileResponse(p, filename=p.name)
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, "Render not found")


# --------------------------------------------------------------------------- #
# Transcription (audio -> MIDI + beat grid)
# --------------------------------------------------------------------------- #

@app.post("/api/transcribe")
@app.post("/transcribe")
async def transcribe(body: TranscribeBody, ws_id: str = Depends(get_workspace)):
    try:
        if not (body.asset_id and body.project_id):
            raise HTTPException(400, "Provide asset_id + project_id")
        arr = storage.load_asset(ws_id, body.project_id, body.asset_id)
        if arr is None:
            raise HTTPException(404, "Asset not found")
        return audio.transcribe_notes(arr, bpm=body.bpm, beats_per_bar=body.beats_per_bar)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(400, f"Transcription failed: {e}")


@app.post("/api/transcribe/upload")
async def transcribe_upload(file: UploadFile = File(...), bpm: float = Form(120.0),
                            ws_id: str = Depends(get_workspace)):
    try:
        arr = audio.decode_audio(await _read_upload(file))
        return audio.transcribe_notes(arr, bpm=bpm)
    except Exception as e:
        raise HTTPException(400, f"Transcription failed: {e}")


# --------------------------------------------------------------------------- #
# Vocal engine: F0 contour, pitch correction, timing alignment, A/B
# --------------------------------------------------------------------------- #

@app.post("/api/vocal/analyze")
def vocal_analyze(body: VocalAnalyzeBody, ws_id: str = Depends(get_workspace)):
    arr = storage.load_asset(ws_id, body.project_id, body.asset_id)
    if arr is None:
        raise HTTPException(404, "Asset not found")
    times, f0, conf = audio.f0_contour(arr)
    grid = audio.detect_beat_grid(arr)
    midi = [round(audio.hz_to_midi(f), 2) if f > 0 else None for f in f0]
    return {
        "times": times.tolist(), "f0_hz": f0.tolist(), "confidence": conf.tolist(),
        "midi": midi, "beat_grid": grid,
        "duration_s": round(len(arr) / audio.SAMPLE_RATE, 3),
        "engine": "YIN (numpy/scipy, local CPU)",
    }


@app.post("/api/vocal/process")
def vocal_process(body: VocalProcessBody, ws_id: str = Depends(get_workspace)):
    arr = storage.load_asset(ws_id, body.project_id, body.asset_id)
    if arr is None:
        raise HTTPException(404, "Asset not found")
    try:
        out = arr.copy()
        # Pitch / time global adjustments
        if abs(body.pitch_shift_semitones) > 0.01:
            out = audio.pitch_shift(out, body.pitch_shift_semitones)
        if abs(body.time_stretch - 1.0) > 0.005:
            out = audio.time_stretch(out, body.time_stretch)
        # Pitch correction toward target MIDI contour
        strength = float(max(0.0, min(1.0, body.strength)))
        if strength > 0.01:
            times, f0, conf = audio.f0_contour(out)
            if body.target_midi and len(body.target_midi) > 1:
                target = np_interp(body.target_midi, times, len(out))
            else:
                # Snap each voiced frame to nearest semitone (chromatic autotune)
                target = np.array([round(audio.hz_to_midi(f)) if f > 0 and c > 0.3 else 0.0
                                   for f, c in zip(f0, conf)])
            diff = np.zeros(len(times), dtype="float32")
            valid = (f0 > 0) & (target > 0) & (conf > 0.25)
            diff[valid] = (target[valid] - audio.hz_to_midi(f0[valid])) * strength
            diff = np.clip(diff, -12, 12)
            # smooth correction curve to avoid zipper artifacts
            if len(diff) > 5:
                k = np.hanning(7); k /= k.sum()
                diff = np.convolve(np.pad(diff, (3, 3), mode="edge"), k, mode="valid")[:len(diff)]
            out = audio.granular_pitch_curve(out, diff)
        if body.timing_align:
            times, f0, conf = audio.f0_contour(out)
            beat = 60.0 / max(40.0, body.bpm)
            grid_step = beat / 2
            # Quantize voiced phrase onsets to nearest 1/8 beat (non-destructive local stretch)
            onsets = [float(times[i]) for i in range(1, len(times))
                      if f0[i] > 0 and f0[i - 1] <= 0 and conf[i] > 0.25]
            shifts = [round(t / grid_step) * grid_step - t for t in onsets]
            if shifts:
                avg = float(np.clip(np.mean(shifts), -0.15, 0.15))
                if abs(avg) > 0.008:
                    out = audio.time_stretch(out, 1.0 / (1.0 + avg / max(0.5, len(out) / audio.SAMPLE_RATE)))
        out = audio.safe_limiter(out)
        meta = storage.save_asset_array(ws_id, body.project_id, out,
                                        body.name or "Vocal Processed", "vocal_processed")
        return {"asset": meta, "metrics": audio.audio_metrics(out)}
    except Exception as e:
        raise HTTPException(400, f"Vocal processing failed: {e}")


def np_interp(values: list[float], times: list[float], n_samples: int):
    import numpy as np
    x = np.linspace(0, len(values) - 1, max(2, len(times)))
    xp = np.arange(len(values))
    v = np.interp(x, xp, values)
    return np.asarray(v, dtype="float32")


# --------------------------------------------------------------------------- #
# Stem separation + model manager + job queue
# --------------------------------------------------------------------------- #

@app.get("/api/models")
def get_models():
    return {"engines": [models.DSP_ENGINE], "models": models.model_status(),
            "packages": models.installed_packages(), "hardware": models.hardware_info()}


@app.post("/api/models/{model_id}/download")
def download_model(model_id: str, ws_id: str = Depends(get_workspace)):
    if model_id not in {m["id"] for m in models.MODEL_CATALOG}:
        raise HTTPException(404, "Unknown model")
    jid = jobs.submit(ws_id, "model_download", f"Tải model {model_id}",
                      lambda p, c: models.download_model(model_id, p, c))
    return {"job_id": jid}


@app.post("/api/stems/separate")
async def separate_stems(body: StemBody, ws_id: str = Depends(get_workspace)):
    return _start_separation(ws_id, body.project_id, body.asset_id,
                             body.asset_id, body.engine, body.model)


@app.post("/api/stems/separate/upload")
async def separate_stems_upload(file: UploadFile = File(...),
                                project_id: str = Form(...),
                                engine: str = Form("dsp_hpss"),
                                ws_id: str = Depends(get_workspace)):
    try:
        meta = storage.save_asset(ws_id, project_id, await _read_upload(file),
                                  file.filename or "input.wav", "source")
    except FileNotFoundError:
        raise HTTPException(404, "Project not found")
    except Exception as e:
        raise HTTPException(400, f"Cannot decode audio: {e}")
    return _start_separation(ws_id, project_id, meta["id"],
                             Path(file.filename or "input").stem, engine, "htdemucs")


def _start_separation(ws_id: str, project_id: str, asset_id: str,
                      source_name: str, engine_used: str, model_id: str):
    try:
        pdir = storage.project_dir(ws_id, project_id)
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, "Project not found")
    src_path = storage._asset_wav(pdir, asset_id)
    if not src_path.is_file():
        raise HTTPException(404, "Asset not found")
    if engine_used == "demucs" and not models.demucs_available(model_id):
        raise HTTPException(400, "Demucs model/runtime not ready. Install torch+demucs and download the model in Model Manager, or use dsp_hpss.")
    if engine_used not in ("demucs", "dsp_hpss"):
        raise HTTPException(400, "Unknown separation engine")

    def worker(progress, check_cancel):
        check_cancel()
        arr = audio.decode_audio(src_path.read_bytes())
        progress(10, "Đã giải mã audio")
        if engine_used == "demucs":
            out_dir = str(pdir / "stems_tmp")
            stem_files = models.run_demucs(
                str(src_path), out_dir, model_id,
                lambda p, m: progress(10 + int(p * 0.8), m), check_cancel,
                lambda fn: jobs.register_current_cancel(fn),
            )
            stem_arrays = {k: audio.decode_audio(Path(v).read_bytes()) for k, v in stem_files.items()}
            import shutil
            shutil.rmtree(out_dir, ignore_errors=True)
        else:
            progress(25, "Đang tách phổ Harmonic/Percussive...")
            stem_arrays = audio.separate_stems_dsp(arr)
            progress(85, "Đang chuẩn hóa stem...")
        assets = {}
        for idx, (name, stem) in enumerate(stem_arrays.items()):
            check_cancel()
            m = storage.save_asset_array(ws_id, project_id, stem,
                                         f"{source_name}_{name}.wav", "stem")
            assets[name] = m
            progress(85 + int(15 * (idx + 1) / max(1, len(stem_arrays))), f"Đã lưu stem: {name}")
        return {"engine": engine_used, "model": model_id if engine_used == "demucs" else "dsp_hpss",
                "stems": assets}

    jid = jobs.submit(ws_id, "stem_separation", f"Tách stem ({engine_used})", worker)
    return {"job_id": jid, "engine": engine_used}


@app.get("/api/jobs")
def list_jobs(ws_id: str = Depends(get_workspace)):
    return {"jobs": jobs.list(ws_id)}


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str, ws_id: str = Depends(get_workspace)):
    job = jobs.get(job_id, ws_id)
    if not job:
        raise HTTPException(404, "Job not found")
    return job


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str, ws_id: str = Depends(get_workspace)):
    if not jobs.cancel(job_id, ws_id):
        raise HTTPException(400, "Job cannot be cancelled")
    return {"ok": True}


# --------------------------------------------------------------------------- #
# Serve built SPA (catch-all avoids blank screen on deep links)
# --------------------------------------------------------------------------- #

if (WEB_DIST / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=WEB_DIST / "assets"), name="assets")


@app.get("/{full_path:path}")
def serve_spa(full_path: str):
    if full_path.startswith("api/"):
        raise HTTPException(404, "API route not found")
    candidate = (WEB_DIST / full_path).resolve()
    if full_path and candidate.is_file() and str(candidate).startswith(str(WEB_DIST.resolve())):
        return FileResponse(candidate)
    index = WEB_DIST / "index.html"
    if index.is_file():
        return FileResponse(index, media_type="text/html")
    return JSONResponse({"message": "Frontend not built. Run: cd web && npm install && npm run build"}, status_code=200)
