// Browser-side quick music analysis (no server required): BPM, key, chord chart, notes.
// Honest heuristic DSP: onset-flux BPM + chroma chord estimation, bounded to 180s.
import type { RollNote } from "./types";

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const MAJOR = [0, 4, 7], MINOR = [0, 3, 7];

export interface SongAnalysis {
  bpm: number;
  musical_key: string;
  chords: { name: string; start: number; end: number }[];
  notes: RollNote[];
  engine: string;
}

export function analyzeAudioBuffer(buffer: AudioBuffer, beatsPerBar = 4): SongAnalysis {
  const sr = buffer.sampleRate;
  const maxSec = Math.min(buffer.duration, 180);
  const hop = Math.max(512, Math.floor(sr / 30)); // ~30 fps analysis
  const n = Math.min(buffer.length, Math.floor(maxSec * sr));
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const hopSec = hop / sr;
  const frames = Math.max(1, Math.floor(n / hop));

  // Energy envelope + onset flux
  const energy = new Float32Array(frames);
  const flux = new Float32Array(frames);
  let prevE = 0;
  for (let i = 0; i < frames; i++) {
    const s = i * hop;
    let sum = 0;
    for (let j = s; j < Math.min(n, s + hop); j += 8) {
      const v = (ch0[j] + ch1[j]) * 0.5;
      sum += v * v;
    }
    energy[i] = Math.sqrt(sum / Math.max(1, Math.ceil(hop / 8)));
    flux[i] = Math.max(0, energy[i] - prevE);
    prevE = energy[i];
  }

  // BPM via autocorrelation of onset flux (60..200 BPM)
  const rates = new Float32Array(frames);
  let mean = 0; for (let i = 0; i < frames; i++) mean += flux[i]; mean /= frames;
  for (let i = 0; i < frames; i++) rates[i] = flux[i] - mean;
  let bestBpm = 120, bestScore = -Infinity;
  for (let bpm = 60; bpm <= 200; bpm += 1) {
    const lag = Math.round((60 / bpm) / hopSec);
    if (lag < 2 || lag >= frames / 2) continue;
    let s = 0;
    for (let i = 0; i < frames - lag; i++) s += rates[i] * rates[i + lag];
    const score = s / (frames - lag);
    if (score > bestScore) { bestScore = score; bestBpm = bpm; }
  }
  const beat = 60 / bestBpm;
  const bar = beat * beatsPerBar;

  // Chroma per bar via Goertzel on 12 pitch classes (C2..B5) for chord estimation
  const freqs = Array.from({ length: 48 }, (_, k) => 440 * Math.pow(2, (k + 24 - 69) / 12)); // C2..B5
  const barCount = Math.max(1, Math.ceil(maxSec / bar));
  const chroma = new Float32Array(12);
  const chords: { name: string; start: number; end: number }[] = [];

  for (let b = 0; b < barCount; b++) {
    chroma.fill(0);
    const step = 2; // analyze ~15 windows per bar
    const barStart = b * bar;
    const winLen = Math.min(4096, Math.floor(sr * 0.12));
    const windows = Math.min(24, Math.max(4, Math.floor(bar / (step * 0.12))));
    for (let w = 0; w < windows; w++) {
      const start = Math.floor((barStart + (w / windows) * bar) * sr);
      if (start + winLen >= n) break;
      const win = new Float32Array(winLen);
      for (let i = 0; i < winLen; i++) {
        const x = start + i;
        win[i] = (ch0[x] + ch1[x]) * 0.5 * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (winLen - 1)));
      }
      for (let k = 0; k < freqs.length; k++) {
        const omega = 2 * Math.PI * freqs[k] / sr;
        const coeff = 2 * Math.cos(omega);
        let q0 = 0, q1 = 0, q2 = 0;
        for (let i = 0; i < winLen; i += 2) {
          q0 = win[i] + coeff * q1 - q2; q2 = q1; q1 = q0;
        }
        const power = q1 * q1 + q2 * q2 - coeff * q1 * q2;
        chroma[k % 12] += Math.max(0, power) * (1 / (1 + (k / 48))); // favor mid range
      }
    }
    let root = 0, best = -1;
    for (let c = 0; c < 12; c++) {
      const maj = chroma[(c + MAJOR[0]) % 12] + chroma[(c + MAJOR[1]) % 12] + chroma[(c + MAJOR[2]) % 12];
      const min = chroma[(c + MINOR[0]) % 12] + chroma[(c + MINOR[1]) % 12] + chroma[(c + MINOR[2]) % 12];
      if (Math.max(maj, min) > best) { best = Math.max(maj, min); root = c; }
    }
    const majScore = chroma[(root + 4) % 12] + chroma[(root + 7) % 12];
    const minScore = chroma[(root + 3) % 12] + chroma[(root + 7) % 12];
    const name = NAMES[root] + (majScore >= minScore ? "" : "m");
    chords.push({ name, start: Number(barStart.toFixed(3)), end: Number((barStart + bar).toFixed(3)) });
  }

  // Estimate overall key from chroma sum of first chords
  const keyCount = new Array(12).fill(0);
  for (const c of chords) {
    const idx = NAMES.indexOf(c.name.replace("m", ""));
    if (idx >= 0) keyCount[idx] += c.name.endsWith("m") ? 1.3 : 1;
  }
  const keyRoot = keyCount.indexOf(Math.max(...keyCount));
  const musical_key = `${NAMES[keyRoot]} / ${NAMES[(keyRoot + 9) % 12]}m`;

  // Simple bass + chord pad notes from detected chord chart (editable in Piano Roll)
  const notes: RollNote[] = [];
  chords.forEach((c, i) => {
    const idx = NAMES.indexOf(c.name.replace("m", ""));
    if (idx < 0) return;
    const minor = c.name.endsWith("m");
    const rootMidi = 48 + idx;
    const dur = c.end - c.start;
    notes.push({ id: `an_bass_${i}`, pitch: rootMidi - 12, start: c.start,
      end: c.start + dur * 0.9, velocity: 88, instrument: "bass" });
    [0, minor ? 3 : 4, 7].forEach((iv, j) => {
      notes.push({ id: `an_pad_${i}_${j}`, pitch: rootMidi + iv, start: c.start + j * 0.02,
        end: c.start + dur * 0.85, velocity: 72, instrument: "epiano" });
    });
  });

  return { bpm: bestBpm, musical_key, chords, notes,
    engine: "Browser DSP (onset-flux BPM + chroma chords, ước lượng)" };
}

// Minimal MIDI file parser (type 0/1) -> piano roll notes, no external dependency.
export function parseMidiNotes(data: ArrayBuffer): RollNote[] {
  const b = new Uint8Array(data), dv = new DataView(data);
  if (String.fromCharCode(...b.slice(0, 4)) !== "MThd") throw new Error("Không phải file MIDI hợp lệ");
  const tracks = dv.getUint16(10);
  let off = 14;
  const out: RollNote[] = [];
  const active = new Map<string, { pitch: number; start: number; velocity: number }>();
  for (let t = 0; t < tracks && off + 8 <= b.length; t++) {
    if (String.fromCharCode(...b.slice(off, off + 4)) !== "MTrk") break;
    const len = dv.getUint32(off + 4);
    const end = off + 8 + len;
    let p = off + 8, tick = 0, running = 0;
    while (p < end) {
      let v = 0;
      for (let k = 0; k < 4; k++) { const c = b[p++]; v = (v << 7) | (c & 0x7f); if (!(c & 0x80)) break; }
      tick += v;
      let status = b[p];
      if (status & 0x80) { p++; running = status; } else status = running;
      if (status === 0xff) { const type = b[p++]; let l = 0; for (let k = 0; k < 4; k++) { const c = b[p++]; l = (l << 7) | (c & 0x7f); if (!(c & 0x80)) break; } p += l; void type; continue; }
      if (status === 0xf0 || status === 0xf7) { let l = 0; for (let k = 0; k < 4; k++) { const c = b[p++]; l = (l << 7) | (c & 0x7f); if (!(c & 0x80)) break; } p += l; continue; }
      const cmd = status & 0xf0;
      const d1 = b[p++] ?? 0, d2 = b[p++] ?? 0;
      if (cmd === 0x90 && d2 > 0) active.set(`${status}:${d1}`, { pitch: d1, start: tick, velocity: d2 });
      else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) {
        const key = `${(status & 0x0f) | 0x90}:${d1}`;
        const n = active.get(key);
        if (n) { out.push({ id: `midi_${out.length}`, pitch: n.pitch,
          start: Number((n.start / 480).toFixed(4)), end: Number((tick / 480).toFixed(4)),
          velocity: n.velocity, instrument: "piano" }); active.delete(key); }
      }
    }
    off = end;
  }
  return out;
}

// Parse simple chord/lyric text: chord tokens on a line or "Em G Am D", lyric lines otherwise.
export function parseChordText(text: string, barSec: number) {
  const CHORDS = new Set(["C","C#","Cm","D","D#","Dm","E","Em","Em7","F","F#","F#m","F#m7b5","G","Gm","G7","A","Am","Am7","A7","B","Bm","Bm7","B7","Bb","Dm7","Cmaj7","Gmaj7","E7"]);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const chords: { name: string; start: number; end: number }[] = [];
  const lyrics: { text: string; start: number; end: number }[] = [];
  let bar = 0;
  for (const line of lines) {
    const tokens = line.split(/\s+/).filter(Boolean);
    const recognized = tokens.filter((t) => CHORDS.has(t));
    if (recognized.length >= Math.ceil(tokens.length * 0.6)) {
      recognized.forEach((name, i) => {
        const s = (bar + i * 0.5) * barSec;
        chords.push({ name, start: Number(s.toFixed(3)), end: Number((s + barSec * 0.5).toFixed(3)) });
      });
      bar += recognized.length * 0.5;
    } else {
      const s = bar * barSec;
      lyrics.push({ text: line, start: Number(s.toFixed(3)), end: Number((s + barSec * 2).toFixed(3)) });
      bar += 2;
    }
  }
  return { chords, lyrics };
}
