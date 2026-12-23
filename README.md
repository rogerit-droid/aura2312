# AuraSonic Studio v3.5.0 — Free Public Music Workstation

A clean, independent, local-first AI music workstation. Open the web link and use **all** features immediately: **no account, no login, no admin, no tokens, no credits, no wallet, no subscription, no payment, no required API key**.

Every browser receives a random isolated workspace (HttpOnly cookie `aurasonic_workspace`). Projects, WAV assets, takes, stems, and MIDI notes live on the server under `data/workspaces/<uuid>/` as human-readable JSON manifests + WAV files — no SQLite blobs, no shared guest ID.

## Features

| Area | What works |
| --- | --- |
| **Multitrack DAW** | Canvas waveform timeline, drag/move/trim clips, split at playhead, snap to grid, mute/solo, volume/pan/EQ/reverb/delay, zoom, metronome, piano roll synth notes, multi-track WebAudio playback & metering |
| **Import & Recording** | Drag & drop or file picker for WAV/MP3/FLAC/OGG/M4A (soundfile + ffmpeg); MediaDevices microphone selection, optional monitoring, non-destructive take saving (each take is a separate WAV asset) |
| **Vocal Engine** | Local CPU YIN F0 contour + beat grid; pitch correction (snap-to-semitone or target MIDI contour), pitch shift, time stretch, timing align, A/B preview, undo (original asset never overwritten) |
| **Stem Separation** | Built-in `dsp_hpss` (HPSS + spectral masks, works out of the box) and optional **Demucs v4** (Apache-2.0) via subprocess job queue with honest runtime/model detection |
| **Model Manager** | Apache-2.0 Demucs catalog (`htdemucs`, `htdemucs_ft`, `htdemucs_6s`), license/size/SHA256 display, Hugging Face download with progress + cancel |
| **Virtual Instruments** | Piano / Electric Piano / Guitar fretboard / Bass / Drum pads / Synth Pad; computer keyboard A–L (drums Z X C V B N M), octave shift, note recording into Piano Roll, per-track instrument assignment |
| **Score & Chords** | Load **any song** (MP3/WAV → import + browser DSP BPM/key/chord/note estimation; `.mid` → piano roll; `.txt/.json` or pasted chord/lyrics text) — no hardcoded sample; chord chart, auto bass+EP accompaniment, lyrics editor, direct WAV/MP3 + MIDI export |
| **Stem Mixer** | DropCue-style 4 colored lanes (Vocals/Drums/Bass/Other) with waveforms, M/S, volume, prominent Import Audio + big transport |
| **Mix & Master** | Per-track + master EQ, mastering rack presets (Studio Clean / Warm Analog / Club Punch / Lo-Fi Tape), full compressor dynamics (threshold/ratio/attack/release/knee), swing, live FFT Spectrum Analyzer, peak/RMS/LUFS~ meters, -14 LUFS normalization, safe limiter -1 dBTP |
| **Export** | Offline backend render to WAV / MP3 / FLAC / OGG / M4A, decoded and validated for non-empty audio, duration, sample rate, peak and true peak (`X-Audio-Metrics` header shown in UI) |
| **Autosave / Recovery** | Debounced autosave to `autosave.json`, `manifest.bak.json` backup, "restore autosave" button in Projects |
| **Transcribe** | Audio → MIDI notes (pitch + quantized beat grid) into the Piano Roll |

## Quick start

Requirements: **Python 3.10+** and **Node.js 18+** (only to build the frontend once).

```bash
pip install -r requirements.txt
cd web && npm install && npm run build && cd ..
python run.py
```

Open <http://127.0.0.1:8222>. No login screen appears.

### Static / Vercel mode (no Python backend)
The static build automatically switches to **Browser-Local mode** when `/api/health` is unavailable:
- Import MP3/WAV/FLAC/OGG/M4A via `AudioContext.decodeAudioData()` → normalized WAV stored in IndexedDB.
- Mic recording via MediaRecorder (HTTPS required on phones), saved as a local take.
- Playback, timeline editing, virtual instruments, piano roll, score/chords/lyrics.
- Export **WAV** (`OfflineAudioContext`) and **MIDI (.mid)** directly in the browser.
- Projects persist in IndexedDB on that device/browser. AI Demucs stems, vocal F0 DSP, and MP3 export require the Python backend (`python run.py`).
- **Cross-device sync (no account/login)**: **Xuất đồng bộ** writes a single `.aurasonic.json` containing the manifest + all WAV audio; send it via AirDrop/Drive/email to an iPhone, Samsung, or laptop and press **Nhập đồng bộ** to continue editing with full audio. Works in both static and backend modes.

To allow other devices on your LAN: `python run.py --host 0.0.0.0 --port 8222`.

### Optional Demucs AI stems

```bash
pip install torch demucs
```

Then open **Stems & AI → Model Manager**, download a checkpoint (SHA256 verified), and choose engine **Demucs v4**. If torch/demucs or the checkpoint is absent, the UI states this honestly and the built-in `dsp_hpss` engine remains fully functional.

## Verification

```bash
python tests/test_e2e.py        # 32 real-signal API/DSP checks (WAV/MP3 import, F0, pitch, stems, score+chords, MIDI, render, isolation, autosave, SPA)
# With the server running on :8222 and Chrome headless with --remote-debugging-port=9222:
node tests/browser_smoke.mjs http://127.0.0.1:8222/   # backend mode
node tests/browser_smoke.mjs http://127.0.0.1:8230/   # static browser-local mode
```

## License / dependencies

Project code is released under MIT. Runtime dependencies are permissively licensed (FastAPI BSD, uvicorn BSD, numpy BSD, scipy BSD, soundfile BSD, React MIT, Vite MIT, Tailwind MIT, Demucs Apache-2.0). No proprietary or paywalled services are required.
