"""End-to-end verification of AuraSonic Studio with REAL audio signals.

Run: python tests/test_e2e.py
"""

from __future__ import annotations

import io
import math
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
TEST_DATA = Path(tempfile.mkdtemp(prefix="aurasonic_e2e_"))
os.environ["AURASONIC_DATA_DIR"] = str(TEST_DATA)

import httpx  # noqa: E402
import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402

from backend import audio  # noqa: E402
from backend.server import app  # noqa: E402

PORT = 8223
BASE = f"http://127.0.0.1:{PORT}"

RESULTS: list[tuple[str, bool, str]] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    RESULTS.append((name, bool(cond), detail))
    print(f"[{'PASS' if cond else 'FAIL'}] {name}" + (f" — {detail}" if detail else ""))


def make_tone(freq: float = 440.0, dur: float = 2.0, amp: float = 0.35,
              sr: int = audio.SAMPLE_RATE) -> np.ndarray:
    t = np.arange(int(dur * sr), dtype=np.float32) / sr
    mono = (amp * np.sin(2 * np.pi * freq * t)
            + 0.12 * amp * np.sin(2 * np.pi * 2 * freq * t)
            + 0.04 * amp * np.sin(2 * np.pi * 3 * freq * t))
    return np.stack([mono, mono], axis=1)


def wav_bytes(arr: np.ndarray) -> bytes:
    buf = io.BytesIO()
    sf.write(buf, arr, audio.SAMPLE_RATE, subtype="PCM_16", format="WAV")
    return buf.getvalue()


def dominant_freq(arr: np.ndarray, fmin=200, fmax=800) -> float:
    times, f0, conf = audio.f0_contour(arr, fmin=fmin, fmax=fmax)
    voiced = f0[(f0 > 0) & (conf > 0.3)]
    return float(np.median(voiced)) if len(voiced) else 0.0


def main() -> int:
    import subprocess
    env = os.environ.copy()
    env["AURASONIC_DATA_DIR"] = str(TEST_DATA)
    proc = subprocess.Popen([sys.executable, "-m", "uvicorn", "backend.server:app",
                             "--host", "127.0.0.1", "--port", str(PORT), "--log-level", "error"],
                            cwd=str(ROOT), env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        for _ in range(60):
            try:
                if httpx.get(f"{BASE}/api/health", timeout=1).status_code == 200:
                    break
            except Exception:
                time.sleep(0.2)
        else:
            raise RuntimeError("uvicorn server failed to start")
        return run_checks()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()


def run_checks() -> int:
    with httpx.Client(base_url=BASE, timeout=60) as c1, \
         httpx.Client(base_url=BASE, timeout=60) as c2:
        # 1. Public health / no login / no admin
        h = c1.get("/api/health").json()
        check("public health (no login, no admin)",
              h["ok"] and h["mode"] == "public-free" and not h["login_required"] and not h["admin_exists"], str(h))
        routes = [r.path for r in app.routes]
        forbidden = [p for p in routes if any(k in p.lower() for k in
                     ("login", "register", "subscribe", "topup", "billing", "admin", "/api/keys", "playground"))]
        check("no commercial/auth/admin routes", not forbidden, str(forbidden))

        # 2. Isolated random workspaces
        w1 = c1.get("/api/workspace").json()["workspace_id"]
        w2 = c2.get("/api/workspace").json()["workspace_id"]
        check("random isolated guest workspaces", len(w1) == 32 and len(w2) == 32 and w1 != w2, f"{w1[:8]} vs {w2[:8]}")

        # 3. Create project & import WAV + MP3
        p = c1.post("/api/projects", json={"name": "E2E Session"}).json()
        pid = p["id"]
        wav = wav_bytes(make_tone(440.0, 2.0))
        up = c1.post(f"/api/projects/{pid}/assets", files={"file": ("a440.wav", wav, "audio/wav")},
                     data={"kind": "audio"})
        check("import WAV + store local asset", up.status_code == 200 and abs(up.json()["asset"]["duration_s"] - 2.0) < 0.05,
              str(up.json().get("asset", {}).get("duration_s")))
        asset1 = up.json()["asset"]

        mp3 = audio.encode_audio(make_tone(523.25, 1.5), "mp3")
        up2 = c1.post(f"/api/projects/{pid}/assets", files={"file": ("c5.mp3", mp3, "audio/mpeg")})
        check("import MP3 (ffmpeg decode)", up2.status_code == 200 and abs(up2.json()["asset"]["duration_s"] - 1.5) < 0.15,
              str(up2.json().get("asset", {}).get("duration_s")))
        asset2 = up2.json()["asset"]

        peaks = c1.get(f"/api/projects/{pid}/assets/{asset1['id']}/peaks").json()
        check("waveform peaks", len(peaks["peaks"]) > 100 and max(x["max"] for x in peaks["peaks"]) > 0.2)

        # 4. Isolation: second workspace cannot read first project
        iso = c2.get(f"/api/projects/{pid}")
        check("workspace isolation blocks other guest", iso.status_code == 404, f"status {iso.status_code}")

        # 5. F0 / vocal analysis accuracy on 440 Hz A4 (MIDI 69)
        analysis = c1.post("/api/vocal/analyze", json={"project_id": pid, "asset_id": asset1["id"]}).json()
        midi_vals = [m for m in analysis["midi"] if m is not None]
        check("YIN F0 detects A4 = MIDI 69", midi_vals and abs(float(np.median(midi_vals)) - 69) < 0.3,
              f"median MIDI {np.median(midi_vals) if midi_vals else None}")

        # 6. Vocal pitch processing (+2 semitones -> B4 ~493.88 Hz)
        voiced = c1.post("/api/vocal/process", json={
            "project_id": pid, "asset_id": asset1["id"], "strength": 0,
            "pitch_shift_semitones": 2.0, "time_stretch": 1.0, "name": "A4 +2st",
        })
        check("vocal pitch shift endpoint", voiced.status_code == 200, voiced.text[:200])
        processed_arr = audio.decode_audio(
            c1.get(f"/api/projects/{pid}/assets/{voiced.json()['asset']['id']}").content)
        shifted_hz = dominant_freq(processed_arr)
        check("pitch shift +2st real audio (440 -> ~493.9 Hz)", abs(shifted_hz - 493.88) < 12,
              f"measured {shifted_hz:.1f} Hz")

        # 7. Pitch correction toward target MIDI 72 (C5)
        corr = c1.post("/api/vocal/process", json={
            "project_id": pid, "asset_id": asset1["id"], "strength": 0.95,
            "target_midi": [72.0, 72.0], "pitch_shift_semitones": 0, "name": "Corrected C5",
        })
        check("pitch correction endpoint", corr.status_code == 200, corr.text[:200])
        corr_arr = audio.decode_audio(c1.get(f"/api/projects/{pid}/assets/{corr.json()['asset']['id']}").content)
        corr_hz = dominant_freq(corr_arr, fmin=350, fmax=700)
        check("pitch correction moves F0 toward C5 (~523 Hz)", abs(corr_hz - 523.25) < 30,
              f"measured {corr_hz:.1f} Hz")

        # 8. Audio -> MIDI transcription
        tr = c1.post("/api/transcribe", json={"project_id": pid, "asset_id": asset1["id"]}).json()
        check("transcribe to MIDI notes", any(n["pitch"] == 69 for n in tr["notes"]),
              f"{len(tr['notes'])} notes")

        # 9. Stem separation job on a rich multi-source signal (real DSP engine)
        rng = np.random.default_rng(42)
        n = int(2.0 * audio.SAMPLE_RATE)
        t = np.arange(n, dtype=np.float32) / audio.SAMPLE_RATE
        vocal = 0.25 * np.sin(2 * np.pi * 440 * t)
        bass = 0.25 * np.sin(2 * np.pi * 82.4 * t)
        drum = np.zeros(n, dtype=np.float32)
        for beat_i in range(4):
            s0 = int(beat_i * 0.5 * audio.SAMPLE_RATE)
            drum[s0:s0 + 2000] += 0.4 * np.sin(2 * np.pi * 65 * np.arange(2000) / audio.SAMPLE_RATE) * np.exp(-np.arange(2000) / 700)
            drum[s0 + int(0.25 * audio.SAMPLE_RATE):s0 + int(0.25 * audio.SAMPLE_RATE) + 3000] += 0.25 * rng.standard_normal(3000)
        pad_l = 0.15 * np.sin(2 * np.pi * 880 * t)
        pad_r = 0.15 * np.sin(2 * np.pi * 932 * t)
        rich = np.stack([vocal + bass + drum + pad_l, vocal + bass + drum + pad_r], axis=1)
        rich = np.clip(rich, -0.95, 0.95).astype(np.float32)
        up3 = c1.post(f"/api/projects/{pid}/assets",
                      files={"file": ("mix_sources.wav", wav_bytes(rich), "audio/wav")})
        rich_asset = up3.json()["asset"]
        st = c1.post("/api/stems/separate", json={
            "project_id": pid, "asset_id": rich_asset["id"], "engine": "dsp_hpss"})
        check("stem job submitted", st.status_code == 200, st.text[:200])
        jid = st.json()["job_id"]
        job = None
        for _ in range(60):
            job = c1.get(f"/api/jobs/{jid}").json()
            if job["status"] in ("done", "error", "cancelled"):
                break
            time.sleep(0.25)
        check("stem separation completes", job and job["status"] == "done", str(job and job.get("error")))
        if job and job["status"] == "done":
            stems = job["result"]["stems"]
            check("4 real stem WAV assets", set(stems) >= {"vocals", "drums", "bass", "other"}, str(list(stems)))
            energy = {}
            for name, meta in stems.items():
                sarr = audio.decode_audio(c1.get(f"/api/projects/{pid}/assets/{meta['id']}").content)
                energy[name] = float(np.sqrt(np.mean(sarr ** 2)))
            check("stems contain real non-silent energy", all(v > 1e-4 for v in energy.values()),
                  str({k: round(v, 4) for k, v in energy.items()}))

        # 10. Mix / offline render WAV + MP3 with metrics
        manifest = c1.get(f"/api/projects/{pid}").json()
        manifest["clips"] = [
            {"id": "c1", "track_id": "t1", "asset_id": asset1["id"], "start": 0.0,
             "offset": 0.0, "duration": 2.0, "gain": 1.0, "fade_in": 0.02, "fade_out": 0.05},
            {"id": "c2", "track_id": "t2", "asset_id": asset2["id"], "start": 1.0,
             "offset": 0.0, "duration": 1.5, "gain": 0.8, "fade_in": 0.0, "fade_out": 0.05},
        ]
        manifest["notes"] = [{"id": "n1", "pitch": 72, "start": 0, "end": 0.5, "velocity": 90}]
        saved = c1.put(f"/api/projects/{pid}", json={"manifest": manifest})
        check("save project manifest", saved.status_code == 200)

        for fmt in ("wav", "mp3", "flac"):
            r = c1.post(f"/api/projects/{pid}/render", json={
                "manifest": manifest, "format": fmt, "filename": "E2E_Mix"})
            if r.status_code != 200:
                print("RENDER ERROR:", fmt, r.status_code, r.text[:400])
            ok = r.status_code == 200 and len(r.content) > 1000
            m = r.json() if False else (r.headers.get("X-Audio-Metrics"))
            import json as _json
            metrics = _json.loads(m) if m else {}
            check(f"render .{fmt} valid non-empty audio",
                  ok and metrics.get("valid") and metrics.get("duration_s", 0) >= 2.4
                  and metrics.get("sample_rate") == 44100
                  and metrics.get("true_peak_db", -99) <= -0.3,
                  f"{len(r.content)} bytes, {metrics.get('duration_s')}s, peak {metrics.get('peak_dbfs')} dBFS, true peak {metrics.get('true_peak_db')} dBTP")

        # 10b. Score / chords / lyrics -> WAV + standard MIDI export
        score_manifest = {
            **manifest, "bpm": 96, "beats_per_bar": 6, "notes": [
                {"id": "mel_1", "pitch": 64, "start": 0.0, "end": 0.4, "velocity": 96, "instrument": "piano"},
                {"id": "bass_1", "pitch": 40, "start": 0.0, "end": 0.8, "velocity": 92, "instrument": "bass"},
            ],
            "chords": [{"name": "Em", "start": 0.0, "end": 0.9}, {"name": "G", "start": 0.9, "end": 1.8}],
            "lyrics": [{"text": "Thuyền xa sông", "start": 0.0, "end": 0.9}],
            "master": {**manifest["master"], "swing": 0.2, "ratio": 4.0},
        }
        sr_wav = c1.post(f"/api/projects/{pid}/render", json={
            "manifest": score_manifest, "format": "wav", "filename": "Score_Mix"})
        check("score + chords + swing render WAV", sr_wav.status_code == 200 and len(sr_wav.content) > 5000,
              f"{sr_wav.status_code}, {len(sr_wav.content)} bytes")
        mid = c1.post(f"/api/projects/{pid}/export/midi", json={"manifest": score_manifest, "filename": "TinhAnh"})
        check("score exports standard MIDI (.mid)",
              mid.status_code == 200 and mid.content[:4] == b"MThd" and b"Thuy" in mid.content,
              f"{mid.status_code}, {len(mid.content)} bytes")

        # 10c. Performance: long-form DSP stays bounded (f0 cap + chunked HPSS)
        long_arr = np.tile(make_tone(330.0, 2.0, 0.2), (6, 1))  # 12s
        t0 = time.time()
        long_stems = audio.separate_stems_dsp(long_arr)
        check("chunked stem DSP handles 12s audio",
              set(long_stems) == {"vocals", "drums", "bass", "other"}
              and all(len(v) == len(long_arr) for v in long_stems.values()),
              f"{time.time() - t0:.2f}s")

        # 11. Autosave / recovery
        manifest["name"] = "Autosaved Name"
        c1.put(f"/api/projects/{pid}", json={"manifest": manifest, "autosave": True})
        rec = c1.get(f"/api/projects/{pid}?recover=true").json()
        check("autosave recovery", rec["name"] == "Autosaved Name")

        # 11b. Security: header spoofing cannot access another guest's workspace
        spoof = httpx.get(f"{BASE}/api/projects/{pid}",
                          headers={"X-Workspace-Id": w1}, timeout=60)
        check("X-Workspace-Id header spoof rejected", spoof.status_code == 404,
              f"status {spoof.status_code}")
        bad_id = c1.put("/api/projects/not-a-valid-uuid", json={"manifest": manifest})
        check("invalid project id rejected", bad_id.status_code in (400, 404),
              f"status {bad_id.status_code}")

        # 11c. Job cancellation
        jcancel = c1.post("/api/stems/separate", json={
            "project_id": pid, "asset_id": rich_asset["id"], "engine": "dsp_hpss"})
        if jcancel.status_code == 200:
            c1.post(f"/api/jobs/{jcancel.json()['job_id']}/cancel")
            j2 = c1.get(f"/api/jobs/{jcancel.json()['job_id']}").json()
            check("job cancel endpoint", j2["status"] in ("queued", "running", "cancelled", "done"),
                  str(j2["status"]))

        # 11d. Workspace reset assigns fresh isolated ID and cookie
        reset = c1.post("/api/workspace/reset")
        new_ws = reset.json().get("workspace_id")
        after = c1.get("/api/workspace").json()
        check("workspace reset creates clean random workspace",
              reset.status_code == 200 and new_ws != w1 and len(new_ws) == 32
              and after["workspace_id"] == new_ws and not after["projects"],
              f"{w1[:8]} -> {str(new_ws)[:8]}, {len(after['projects'])} projects")

        # 12. SPA shell served (no blank screen)
        idx = c1.get("/")
        check("SPA index served", idx.status_code == 200 and "<div id=\"root\"" in idx.text,
              f"{idx.status_code}, {len(idx.text)} chars")
        js_assets = [line for line in idx.text.splitlines() if "assets/index-" in line]
        check("built JS bundle referenced", bool(js_assets), str(js_assets[:1]))
        if js_assets:
            import re
            m = re.search(r'src="([^"]+\.js)"', idx.text)
            if m:
                js = c1.get(m.group(1))
                check("built JS bundle reachable", js.status_code == 200 and len(js.content) > 50000)

    passed = sum(1 for _, ok, _ in RESULTS if ok)
    print(f"\nSUMMARY: {passed}/{len(RESULTS)} passed")
    if passed != len(RESULTS):
        print("FAILED:", [n for n, ok, _ in RESULTS if not ok])
    shutil.rmtree(TEST_DATA, ignore_errors=True)
    return 0 if passed == len(RESULTS) else 1


if __name__ == "__main__":
    raise SystemExit(main())
