// Browser-side local storage & audio engine (IndexedDB + WebAudio).
// Lets the static Vercel build import MP3/WAV, record mic, edit and export without a backend.
import type { Asset, Project, ProjectSummary } from "./types";

const DB = "aurasonic_local_v3";
const STORE = "kv";

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function kvSet(key: string, value: any): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

async function kvGet<T>(key: string): Promise<T | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const r = tx.objectStore(STORE).get(key);
    r.onsuccess = () => { db.close(); resolve((r.result as T) ?? null); };
    r.onerror = () => { db.close(); reject(r.error); };
  });
}

export function makeWavBlob(audio: Float32Array[], sampleRate: number): Blob {
  const ch = audio.length, len = audio[0]?.length || 0;
  const bytes = 44 + len * ch * 2;
  const buf = new ArrayBuffer(bytes);
  const dv = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); dv.setUint32(4, bytes - 8, true); str(8, "WAVE");
  str(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, ch, true); dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * ch * 2, true); dv.setUint16(32, ch * 2, true);
  dv.setUint16(34, 16, true); str(36, "data"); dv.setUint32(40, len * ch * 2, true);
  let off = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, audio[c][i]));
      dv.setInt16(off, v < 0 ? v * 0x8000 : v * 0x7FFF, true);
      off += 2;
    }
  }
  return new Blob([buf], { type: "audio/wav" });
}

export function peaksFromBuffer(buffer: AudioBuffer, buckets = 1000): { min: number; max: number }[] {
  const ch0 = buffer.getChannelData(0), ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const out: { min: number; max: number }[] = [];
  const step = Math.max(1, Math.floor(ch0.length / buckets));
  for (let i = 0; i < ch0.length; i += step) {
    let mn = 1, mx = -1;
    for (let j = i; j < Math.min(ch0.length, i + step); j += Math.max(1, Math.floor(step / 64))) {
      const v = Math.max(ch0[j], ch1[j]); mn = Math.min(mn, v); mx = Math.max(mx, v);
    }
    out.push({ min: Number(mn.toFixed(4)), max: Number(mx.toFixed(4)) });
  }
  return out;
}

let sharedCtx: AudioContext | null = null;
function ctx(): AudioContext {
  if (!sharedCtx) sharedCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
  if (sharedCtx.state === "suspended") void sharedCtx.resume();
  return sharedCtx;
}

export async function decodeToWav(file: Blob, filename: string, kind = "audio"): Promise<{ asset: Asset; blob: Blob }> {
  const ab = await file.arrayBuffer();
  const buffer = await ctx().decodeAudioData(ab.slice(0));
  if (!buffer.length) throw new Error("File không chứa âm thanh hợp lệ");
  const channels: Float32Array[] = [];
  for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) channels.push(buffer.getChannelData(c));
  if (channels.length === 1) channels.push(channels[0].slice());
  const blob = makeWavBlob(channels, buffer.sampleRate);
  const id = crypto.randomUUID?.().replace(/-/g, "") || Math.random().toString(16).slice(2) + Date.now().toString(16);
  const asset: Asset = {
    id, name: filename.slice(0, 160), kind,
    duration_s: Number(buffer.duration.toFixed(3)), sample_rate: buffer.sampleRate,
    channels: 2, size_bytes: blob.size, created_at: new Date().toISOString(),
    peaks: peaksFromBuffer(buffer),
  };
  await kvSet(`asset:${id}`, blob);
  return { asset, blob };
}

export async function getAssetBlob(assetId: string): Promise<Blob | null> {
  return kvGet<Blob>(`asset:${assetId}`);
}

function defaultProject(name: string): Project {
  return {
    id: crypto.randomUUID?.().replace(/-/g, "") || Math.random().toString(16).slice(2) + Date.now().toString(16),
    name, bpm: 120, beats_per_bar: 4, musical_key: "G / Em",
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    notes: [], chords: [], lyrics: [],
    tracks: [
      { id: "t1", name: "Vocals", color: "#ff5b7a", volume: 0.9, pan: 0, mute: false, solo: false, eq_low: 0, eq_high: 1, reverb: 0.12, delay: 0, instrument: "piano" },
      { id: "t2", name: "Drums", color: "#38bdf8", volume: 0.85, pan: 0, mute: false, solo: false, eq_low: 0, eq_high: 0, reverb: 0, delay: 0, instrument: "drums" },
      { id: "t3", name: "Bass", color: "#4ad295", volume: 0.85, pan: 0, mute: false, solo: false, eq_low: 1, eq_high: -1, reverb: 0, delay: 0, instrument: "bass" },
      { id: "t4", name: "Instruments", color: "#f5b942", volume: 0.8, pan: 0, mute: false, solo: false, eq_low: 0, eq_high: 0, reverb: 0.15, delay: 0.04, instrument: "epiano" },
    ],
    clips: [],
    master: { volume: 0.9, eq_low: 0, eq_mid: 0, eq_high: 0, compression: 0.25, reverb: 0.05,
              normalize: false, target_lufs: -14, ceiling_db: -1, preset: "Studio Clean", swing: 0,
              threshold_db: -16, ratio: 3, attack_ms: 4, release_ms: 120, knee_db: 10 },
    assets: [],
  };
}

export async function localListProjects(): Promise<ProjectSummary[]> {
  const db = await openDB();
  const keys = await new Promise<string[]>((resolve, reject) => {
    const r = db.transaction(STORE, "readonly").objectStore(STORE).getAllKeys();
    r.onsuccess = () => { db.close(); resolve((r.result || []).map(String)); };
    r.onerror = () => { db.close(); reject(r.error); };
  });
  const out: ProjectSummary[] = [];
  for (const k of keys) {
    if (!k.startsWith("project:")) continue;
    const p = await kvGet<Project>(k);
    if (!p) continue;
    const assets = await localListAssets(p.id);
    const clips = Array.isArray(p.clips) ? p.clips : [];
    const tracks = Array.isArray(p.tracks) ? p.tracks : [];
    out.push({ id: p.id, name: p.name || "Local Session", bpm: p.bpm || 120, updated_at: p.updated_at,
      clips: clips.length, tracks: tracks.length,
      duration_s: Math.round(Math.max(0, ...clips.map((c) => c.start + c.duration)) * 100) / 100,
      has_autosave: false });
    p.assets = assets;
  }
  return out.sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));
}

export async function localCreateProject(name: string): Promise<Project> {
  const p = defaultProject(name);
  await localSaveProject(p);
  return p;
}

export async function localSaveProject(project: Project): Promise<void> {
  const p = { ...project, assets: undefined, updated_at: new Date().toISOString() };
  await kvSet(`project:${project.id}`, p);
}

export async function localLoadProject(id: string): Promise<Project> {
  const p = await kvGet<Project>(`project:${id}`);
  if (!p) throw new Error("Project not found");
  p.assets = await localListAssets(id);
  return p;
}

export async function localDeleteProject(id: string): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(`project:${id}`);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export async function localListAssets(projectId: string): Promise<Asset[]> {
  const db = await openDB();
  const prefix = `project:${projectId}:asset:`;
  const keys = await new Promise<string[]>((resolve, reject) => {
    const r = db.transaction(STORE, "readonly").objectStore(STORE).getAllKeys();
    r.onsuccess = () => { db.close(); resolve((r.result || []).map(String).filter((k) => k.startsWith(prefix))); };
    r.onerror = () => { db.close(); reject(r.error); };
  });
  const out: Asset[] = [];
  for (const k of keys) {
    const a = await kvGet<Asset>(k);
    if (a) out.push(a);
  }
  return out;
}

export async function localSaveAsset(projectId: string, file: Blob, filename: string, kind = "audio"): Promise<Asset> {
  void projectId;
  const { asset } = await decodeToWav(file, filename, kind);
  await kvSet(`project:${projectId}:asset:${asset.id}`, asset);
  return asset;
}

async function loadAudioBuffer(_projectId: string, assetId: string): Promise<AudioBuffer | null> {
  const blob = (await getAssetBlob(assetId)) || null;
  if (!blob) return null;
  return ctx().decodeAudioData(await blob.arrayBuffer());
}

export async function localRender(project: Project, _format: string, filename: string): Promise<{ blob: Blob; filename: string }> {
  const duration = Math.max(0.5, ...project.clips.map((c) => c.start + c.duration),
    ...(project.notes || []).map((n) => n.end));
  const sr = 44100;
  const oac = new OfflineAudioContext(2, Math.ceil(duration * sr), sr);
  const master = oac.createGain(); master.gain.value = project.master.volume ?? 0.9;
  const comp = oac.createDynamicsCompressor();
  comp.threshold.value = project.master.threshold_db ?? -16;
  comp.ratio.value = project.master.ratio ?? 3;
  comp.attack.value = (project.master.attack_ms ?? 4) / 1000;
  comp.release.value = (project.master.release_ms ?? 120) / 1000;
  comp.knee.value = project.master.knee_db ?? 10;
  master.connect(comp); comp.connect(oac.destination);

  const solo = project.tracks.some((t) => t.solo);
  for (const clip of project.clips) {
    const t = project.tracks.find((x) => x.id === clip.track_id);
    if (!t || t.mute || (solo && !t.solo)) continue;
    const buf = await loadAudioBuffer(project.id, clip.asset_id);
    if (!buf) continue;
    const src = oac.createBufferSource(); src.buffer = buf;
    const g = oac.createGain(); g.gain.value = (clip.gain ?? 1) * t.volume;
    const when = Math.max(0, clip.start), dur = Math.min(buf.duration - clip.offset, clip.duration);
    if (dur <= 0.01) continue;
    if (clip.fade_in > 0) {
      g.gain.setValueAtTime(0.0001, when);
      g.gain.linearRampToValueAtTime((clip.gain ?? 1) * t.volume, when + Math.min(clip.fade_in, dur));
    }
    if (clip.fade_out > 0) {
      g.gain.setValueAtTime((clip.gain ?? 1) * t.volume, when + Math.max(0, dur - clip.fade_out));
      g.gain.linearRampToValueAtTime(0.0001, when + dur);
    }
    const pan = oac.createStereoPanner(); pan.pan.value = t.pan ?? 0;
    src.connect(g); g.connect(pan); pan.connect(master);
    src.start(when, Math.max(0, clip.offset), dur);
  }
  for (const n of project.notes || []) {
    const when = Math.max(0, n.start), dur = Math.max(0.03, n.end - n.start);
    const osc = oac.createOscillator();
    osc.type = n.instrument === "bass" ? "square" : n.instrument === "guitar" ? "sawtooth" : "triangle";
    osc.frequency.value = 440 * Math.pow(2, (n.pitch - 69) / 12);
    const g = oac.createGain();
    const peak = (n.velocity ?? 90) / 127 * 0.16;
    g.gain.setValueAtTime(0.0001, when);
    g.gain.linearRampToValueAtTime(peak, when + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    osc.connect(g); g.connect(master);
    osc.start(when); osc.stop(when + dur + 0.02);
  }
  const rendered = await oac.startRendering();
  const chans: Float32Array[] = [];
  for (let c = 0; c < rendered.numberOfChannels; c++) chans.push(rendered.getChannelData(c));
  const wav = makeWavBlob(chans, sr);
  // Only WAV can be encoded without ffmpeg; other formats fall back to WAV with clear feedback
  const safe = filename.replace(/[^\p{L}\p{N} _-]/gu, "_").trim().slice(0, 80) || "AuraSonic_Mix";
  return { blob: wav, filename: `${safe}.wav` };
}

// Cross-device sync bundle: single portable file (manifest + WAV assets as base64).
// No account, no cloud token; transfer via AirDrop / Drive / USB / email.
export async function makeSyncBundle(project: Project, assetBlobs: Map<string, Blob>): Promise<Blob> {
  const assets: Record<string, string> = {};
  for (const [id, blob] of assetBlobs) {
    const arr = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < arr.length; i += 8192)
      bin += String.fromCharCode(...arr.subarray(i, i + 8192));
    assets[id] = btoa(bin);
  }
  const payload = { format: "aurasonic-sync-v1", exported_at: new Date().toISOString(),
    project: { ...project, assets: undefined }, assets };
  return new Blob([JSON.stringify(payload)], { type: "application/json" });
}

export async function readSyncBundle(file: Blob): Promise<{ project: Project; assets: Map<string, Blob> }> {
  const data = JSON.parse(await file.text());
  if (data.format !== "aurasonic-sync-v1" || !data.project?.id)
    throw new Error("File đồng bộ không hợp lệ (cần .aurasonic.json từ AuraSonic Studio)");
  const assets = new Map<string, Blob>();
  for (const [id, b64] of Object.entries(data.assets || {})) {
    const bin = atob(String(b64));
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    assets.set(id, new Blob([arr], { type: "audio/wav" }));
  }
  return { project: data.project as Project, assets };
}

export function localExportMidi(project: Project, _filename: string): Blob {
  const tpq = 480, bpm = Math.max(40, project.bpm || 120);
  const vlq = (v: number) => { const o = [v & 0x7f]; v >>= 7; while (v) { o.push((v & 0x7f) | 0x80); v >>= 7; } return o.reverse(); };
  const tick = (s: number) => Math.round(s * bpm / 60 * tpq);
  const meta = (t: number, type: number, payload: number[]) => [...vlq(t), 0xff, type, ...vlq(payload.length), ...payload];
  const ev: { t: number; p: number; d: number[] }[] = [];
  const tempo = Math.round(60_000_000 / bpm);
  ev.push({ t: 0, p: 0, d: meta(0, 0x51, [(tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255]) });
  ev.push({ t: 0, p: 0, d: meta(0, 0x58, [project.beats_per_bar || 4, 2, 24, 8]) });
  for (const n of project.notes || []) {
    const s = tick(n.start), e = Math.max(s + 1, tick(n.end));
    const pitch = Math.max(0, Math.min(127, Math.round(n.pitch)));
    const vel = Math.max(1, Math.min(127, Math.round(n.velocity ?? 90)));
    ev.push({ t: s, p: 1, d: [0x90, pitch, vel] });
    ev.push({ t: e, p: 0, d: [0x80, pitch, 0] });
  }
  for (const l of project.lyrics || []) {
    ev.push({ t: tick(l.start), p: 2, d: meta(0, 0x05, Array.from(new TextEncoder().encode(l.text))) });
  }
  ev.sort((a, b) => a.t - b.t || a.p - b.p);
  const body = ev.flatMap((x) => [...vlq(x.t), ...x.d]);
  const len = body.length + 4;
  const bytes = new Uint8Array(14 + 8 + len);
  const dv = new DataView(bytes.buffer);
  const put = (o: number, s: string) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  put(0, "MThd"); dv.setUint32(4, 6); dv.setUint16(8, 0); dv.setUint16(10, 1); dv.setUint16(12, tpq);
  put(14, "MTrk"); dv.setUint32(18, len); bytes.set(body, 22);
  bytes.set([0, 0xff, 0x2f, 0], 22 + body.length);
  return new Blob([bytes], { type: "audio/midi" });
}
