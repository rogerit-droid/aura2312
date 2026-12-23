# AuraSonic Studio — v3.5.0 (Free Public Release)

This is a **clean, standalone new codebase**, unrelated to previous projects and deployments. It contains no login, no admin account, no token/credit/wallet/subscription/billing/payment logic, and no required paid external API.

## What changed from the audited source

- Removed the entire commercial layer (token accounts, pricing/charges, admin endpoints, OAuth/login routes, SQLite credit transactions) from both frontend and backend.
- Replaced shared default guest/user identity with random 32-hex per-browser workspaces stored via an HttpOnly SameSite cookie; path/UUID validation and header-spoof rejection prevent cross-workspace access.
- Replaced SQLite audio blobs with folder-based projects: `manifest.json`, `autosave.json`, `manifest.bak.json`, and `assets/<uuid>.wav` + `<uuid>.json` (with waveform peaks).
- Rewrote frontend around a production React/Vite/TypeScript app: DAW timeline, mixer, piano roll, vocal editor, stems/model manager, projects/export.
- Rewrote backend DSP (`backend/audio.py`): decode/encode, RBJ shelf EQ, reverb/delay/compression/safe limiter, K-weighted LUFS~, phase-vocoder time stretch, granular pitch curve, YIN F0, beat grid, transcription, HPSS 4-stem separation, offline mix render with validation.
- Added real threaded job queue with progress/cancellation and a Demucs catalog/model manager with SHA256 verification.

## Verified (2026-12-22)

- `npm run build`: TypeScript + Vite production bundle builds cleanly.
- `python tests/test_e2e.py`: **29/29 PASS** with real generated audio signals.
  - WAV + MP3 import, waveform peaks, isolated guest workspaces, injection/spoof rejection.
  - YIN F0 A4 → MIDI 69.02; +2 semitones → 492.2 Hz (target 493.9 Hz); correction toward C5 → 518.7 Hz (target 523.3 Hz).
  - Audio → MIDI transcription (A4 → pitch 69).
  - `dsp_hpss` stem separation → 4 non-silent WAV stems.
  - Offline render `.wav`, `.mp3`, `.flac` → non-empty, 44.1 kHz, ~2.5 s, true peak ≤ -0.3 dBTP.
  - Autosave/recovery, job cancellation, workspace reset, SPA index + reachable JS bundle.
- Headless Chrome CDP smoke test: app boots without blank screen, all 4 tabs render, **0 JS exceptions**.

## v3.2.0 — UI/feature upgrade based on 6 reference screenshots

- **MP3 import fix**: functional state update on asset+clip insertion, detailed error reporting, CORS `allow_origin_regex` + exposed metrics headers. Verified: real MP3 upload → 200, rendered WAV valid.
- **DropCue-style Stem Mixer**: 4 colored waveform lanes (Vocals/Drums/Bass/Other), per-stem M/S + volume, prominent Import Audio and transport.
- **Ozone/AuraSonic-style mastering & analysis**: live FFT Spectrum Analyzer, 4 mastering presets, compressor threshold/ratio/attack/release/knee, swing, per-track virtual instrument selector.
- **Virtual Instruments tab**: playable Piano (A–L), Guitar fretboard, Drum pads, Bass, E-Piano, Synth Pad; note capture into Piano Roll.
- **Score/Chords tab (from “TÌNH ANH” sheet)**: key & 6/8 time signature, chord chart, auto bass+EP accompaniment, lyrics editor, and a reference transcription of “TÌNH ANH — Đình Dũng”.
- **Deliberately NOT implemented**: AI voice cloning / pre-made celebrity voice libraries from the ACE Studio screenshot (requires consent/licensing). Vocal F0 contour + pitch/timing correction remain local and consent-safe.

## v3.3.0 — Overall audit: import, mobile mic, score export, performance

- **Root cause of failed import on the deployed link**: Vercel static rewrites sent `/api/*` to `index.html`, so JSON parsing failed and no upload happened. Added full **Browser-Local mode** (`web/src/localStore.ts`, IndexedDB + WebAudio): MP3/WAV import, mic takes, project autosave, WAV (`OfflineAudioContext`) and MIDI export work on the static link without any backend. Verified in headless Chrome: importing a real MP3 → `"Đã import smoke_song.mp3 (1.00s)"`, 0 JS exceptions.
- **Mobile microphone**: diagnostics banner for insecure HTTP (LAN), iOS/mobile-friendly MediaRecorder MIME selection (`audio/mp4` fallback), stale `deviceId` protection, clear Vietnamese permission/device errors, and a **Ghi âm** button in the main transport visible on every tab.
- **Score/chords export**: added direct **Export WAV/MP3 bản nhạc** and **Export MIDI (.mid)** buttons in the Score tab; backend `audio.export_midi` and `POST /api/projects/{id}/export/midi`; backend `mix_clips` now renders chord charts and per-instrument synth timbres when notes are absent.
- **Performance**: stripped heavy `assets.peaks` from autosave/save payloads (`cleanManifest`), throttled meter React re-renders to 100–150 ms while keeping 60 fps canvas, `React.memo` on waveform canvases, adaptive `hop` cap in YIN `f0_contour` for long audio, and 60 s chunked ISTFT in `separate_stems_dsp` to bound memory.
- Tests: `python tests/test_e2e.py` **32/32 PASS**; Chrome CDP smoke in both backend and static-local modes = **0 exceptions**.

## v3.4.0 — Universal mic + cross-device sync

- **Mic on iPhone / Samsung / laptop**: unified `Recorder` now uses MediaRecorder with mobile-friendly MIME (`audio/webm;codecs=opus` → `audio/webm` → `audio/mp4` → `audio/ogg`), plus a real **PCM/WAV fallback** (`ScriptProcessorNode` → `makeWavBlob`) for browsers without MediaRecorder; live input level meter, permission diagnostics (HTTPS/permission/mode), detailed Vietnamese guidance for iOS Safari settings, stale `deviceId` protection, and a **Ghi âm** button always visible in the main transport.
- **Sync across devices without login/admin/token**: **Xuất đồng bộ** / **Nhập đồng bộ** buttons produce and load a portable `.aurasonic.json` bundle containing the project manifest + all WAV assets (base64). Verified browser roundtrip: 44 KB bundle, WAV asset byte-for-byte identical (32,044 bytes), 0 JS exceptions. Transfer via AirDrop/Drive/email between iPhone, Samsung and laptop.
- No account, no cloud storage, no paid service — sync is user-controlled file transfer.

## v3.5.0 — Any song instead of hardcoded sample

- Removed the preloaded “TÌNH ANH — Đình Dũng” template and all its hardcoded chords/lyrics/melody.
- New **Nạp bản nhạc bất kỳ** button in Score/Chords tab:
  - **MP3/WAV/FLAC/OGG/M4A** → imports to timeline and runs browser-side heuristic analysis (`web/src/analyze.ts`: onset-flux BPM, 12-bin chroma chord chart, key estimate, bass+EP accompaniment notes), sets project name from file. Works identically on Vercel static and backend modes.
  - **.MID/.MIDI** → pure-JS MIDI parser loads notes into Piano Roll.
  - **.TXT/.JSON** or pasted chord/lyrics text → parses chord symbols and lyric lines.
  - Direct **Export WAV/MP3 bản nhạc** + **Export MIDI** after editing.
- Verified in headless Chrome static mode: arbitrary `my_new_song.mp3` → `"Đã nạp ... 172 BPM · 1 hợp âm ước lượng (Browser DSP...)"`, 0 exceptions, no hardcoded sample present.

## Honest limitations

- `torch`, `demucs`, and `librosa` are **not installed** in the verification environment, so Demucs checkpoint download/inference was not executed locally. The model manager reports this accurately; `dsp_hpss` is the working default CPU stem engine.
- Microphone recording and subjective listening were not automated; they require a real browser with mic permission and speakers/headphones. The recording pipeline uses standard MediaDevices + MediaRecorder and uploads the captured take as a WAV asset.
- Do not expose an unauthenticated public server on the open internet without a reverse proxy/limits: anyone with the workspace cookie owns that workspace; there is no account recovery.
