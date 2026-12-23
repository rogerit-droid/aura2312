import { useState } from "react";
import { BookOpen, Download, FileMusic, Music4, Plus, Upload } from "lucide-react";
import { api, downloadBlob, isLocalMode } from "../api";
import { parseChordText, parseMidiNotes } from "../analyze";
import type { Project, RollNote } from "../types";

const CHORD_DEFS: Record<string, { root: number; tones: number[] }> = {
  Em: { root: 40, tones: [52, 55, 59] },
  Em7: { root: 40, tones: [52, 55, 59, 62] },
  G: { root: 43, tones: [55, 59, 62] },
  Am: { root: 45, tones: [57, 60, 64] },
  Am7: { root: 45, tones: [57, 60, 64, 67] },
  D: { root: 50, tones: [54, 57, 62] },
  B7: { root: 47, tones: [51, 54, 57, 59] },
  Bm: { root: 47, tones: [50, 54, 59] },
  "F#m7b5": { root: 42, tones: [49, 52, 54, 57] },
  C: { root: 48, tones: [52, 55, 60] },
  Bm7: { root: 47, tones: [50, 54, 57, 62] },
  F: { root: 41, tones: [53, 57, 60] },
  "F#m": { root: 42, tones: [54, 57, 61] },
  G7: { root: 43, tones: [55, 59, 62, 65] },
  A7: { root: 45, tones: [57, 61, 64, 67] },
};

function makeAccompaniment(chords: string[], start: number, barSec: number): RollNote[] {
  const out: RollNote[] = [];
  chords.forEach((name, i) => {
    const c = CHORD_DEFS[name];
    if (!c) return;
    const s = start + i * barSec;
    const e = s + barSec * 0.92;
    out.push({ id: `bass_${i}_${Date.now()}`, pitch: c.root, start: s, end: e, velocity: 92, instrument: "bass" });
    const step = barSec / 6;
    [0, 2, 4].forEach((k, j) => {
      const p = c.tones[(k + j) % c.tones.length];
      out.push({ id: `pad_${i}_${j}_${Date.now()}`, pitch: p, start: s + k * step,
        end: s + (k + 1.6) * step, velocity: 74, instrument: "epiano" });
    });
  });
  return out;
}

export function ScorePanel({ project, onUpdateProject, onLoadSong, notify }: {
  project: Project;
  onUpdateProject: (patch: Partial<Project>) => void;
  onLoadSong: (file: File) => Promise<void>;
  notify: (msg: string) => void;
}) {
  const [chord, setChord] = useState("Em");
  const [lyric, setLyric] = useState("");
  const [chordText, setChordText] = useState("");
  const [busy, setBusy] = useState(false);
  const barSec = (60 / (project.bpm || 120)) * (project.beats_per_bar || 4);

  const handleFile = async (file: File) => {
    setBusy(true);
    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith(".mid") || lower.endsWith(".midi")) {
        const notes = parseMidiNotes(await file.arrayBuffer());
        if (!notes.length) throw new Error("File MIDI không có nốt nào");
        onUpdateProject({ notes, name: file.name.replace(/\.(mid|midi)$/i, "") });
        notify(`Đã nạp MIDI "${file.name}" với ${notes.length} nốt vào Piano Roll`);
      } else if (lower.endsWith(".txt") || lower.endsWith(".json")) {
        const parsed = parseChordText(await file.text(), barSec);
        onUpdateProject({ chords: parsed.chords, lyrics: parsed.lyrics });
        notify(`Đã nạp ${parsed.chords.length} hợp âm, ${parsed.lyrics.length} dòng lời từ "${file.name}"`);
      } else {
        await onLoadSong(file);
      }
    } catch (e) { notify(`Lỗi nạp bản nhạc: ${(e as Error).message}`); }
    finally { setBusy(false); }
  };

  const addChord = () => {
    const chords = [...(project.chords || []), { name: chord, start: (project.chords?.length || 0) * barSec,
      end: ((project.chords?.length || 0) + 1) * barSec }];
    onUpdateProject({ chords });
  };

  const generateAccompaniment = () => {
    const chords = project.chords?.length ? project.chords.map((c) => c.name) : ["Em", "G", "Am", "D"];
    const acc = makeAccompaniment(chords, 0, barSec);
    const others = (project.notes || []).filter((n) => !n.id.startsWith("bass_") && !n.id.startsWith("pad_") && !n.id.startsWith("an_"));
    onUpdateProject({ notes: [...others, ...acc], chords: chords.map((name, i) => ({ name, start: i * barSec, end: (i + 1) * barSec })) });
    notify(`Đã tạo ${acc.length} nốt đệm (Bass + EP) từ ${chords.length} hợp âm`);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      <div className="lg:col-span-5 space-y-4">
        <div className="studio-card p-5 space-y-3">
          <div className="text-sm font-semibold flex items-center gap-2"><BookOpen className="w-4 h-4 text-[#f5b942]" /> Khóa / Nhịp / Nạp bản nhạc</div>
          <div className="flex gap-2 flex-wrap">
            <label className="text-xs text-[#aaacb9]">Khóa
              <select value={project.musical_key || "G / Em"} onChange={(e) => onUpdateProject({ musical_key: e.target.value })}
                className="ml-1 rounded bg-[#121319] border border-white/15 px-2 py-1 text-xs">
                {["C / Am", "G / Em", "D / Bm", "F / Dm", "A / F#m", "E / C#m"].map((k) => <option key={k}>{k}</option>)}
              </select>
            </label>
            <label className="text-xs text-[#aaacb9]">Nhịp
              <select value={project.beats_per_bar} onChange={(e) => onUpdateProject({ beats_per_bar: Number(e.target.value) })}
                className="ml-1 rounded bg-[#121319] border border-white/15 px-2 py-1 text-xs">
                {[3, 4, 6, 8].map((n) => <option key={n} value={n}>{n}/8</option>)}
              </select>
            </label>
            <label className="text-xs text-[#aaacb9]">BPM
              <input type="number" min={40} max={240} value={project.bpm}
                onChange={(e) => onUpdateProject({ bpm: Number(e.target.value) || 120 })}
                className="ml-1 w-14 rounded bg-[#121319] border border-white/15 px-2 py-1 font-mono text-xs" />
            </label>
          </div>
          <label className="block cursor-pointer w-full py-3 rounded-xl bg-gradient-to-r from-[#38bdf8] to-[#4ad295] text-black text-xs font-bold text-center flex items-center justify-center gap-2">
            <Upload className="w-4 h-4" /> {busy ? "Đang nạp & phân tích..." : "Nạp bản nhạc bất kỳ (MP3 / WAV / MIDI / TXT)"}
            <input type="file" accept="audio/*,.mp3,.wav,.flac,.ogg,.m4a,.mid,.midi,.txt,.json" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void handleFile(f); }} />
          </label>
          <div className="text-[10px] text-[#676a78]">
            Hỗ trợ: <b>MP3/WAV…</b> → import vào timeline + ước lượng BPM/hợp âm/nốt đệm; <b>.MID</b> → nốt vào Piano Roll; <b>.TXT/.JSON</b> → hợp âm & lời hát.
          </div>
          <div className="space-y-1.5 pt-1">
            <textarea value={chordText} onChange={(e) => setChordText(e.target.value)}
              placeholder="Hoặc dán hợp âm / lời hát vào đây&#10;Ví dụ:&#10;Em G Am D&#10;Thuyền xa sông..." rows={3}
              className="w-full rounded-lg bg-[#121319] border border-white/15 px-2.5 py-2 text-xs" />
            <button type="button" onClick={() => {
              const p = parseChordText(chordText, barSec);
              if (!p.chords.length && !p.lyrics.length) { notify("Chưa có nội dung để phân tích"); return; }
              onUpdateProject({ chords: p.chords, lyrics: p.lyrics });
              notify(`Đã áp dụng ${p.chords.length} hợp âm, ${p.lyrics.length} dòng lời`);
            }} className="px-3 py-1.5 rounded-lg bg-white/10 text-xs flex items-center gap-1">
              <Music4 className="w-3.5 h-3.5" /> Áp dụng hợp âm / lời
            </button>
          </div>
        </div>

        <div className="studio-card p-5 space-y-3">
          <div className="text-sm font-semibold">Lời hát (Lyrics)</div>
          <div className="flex gap-2">
            <input value={lyric} onChange={(e) => setLyric(e.target.value)} placeholder="Nhập câu hát..."
              className="flex-1 rounded-lg bg-[#121319] border border-white/15 px-2.5 py-1.5 text-xs" />
            <button type="button" onClick={() => {
              if (!lyric.trim()) return;
              const start = (project.lyrics?.length || 0) * barSec * 2;
              onUpdateProject({ lyrics: [...(project.lyrics || []), { text: lyric.trim(), start, end: start + barSec * 2 }] });
              setLyric("");
            }} className="px-2.5 py-1.5 rounded-lg bg-white/10 text-xs flex items-center gap-1"><Plus className="w-3 h-3" /> Thêm</button>
          </div>
          <div className="max-h-44 overflow-y-auto space-y-1 text-xs text-[#aaacb9]">
            {(project.lyrics || []).map((l, i) => (
              <div key={i} className="flex justify-between gap-2 rounded bg-[#121319] px-2 py-1">
                <span>{l.text}</span><span className="text-[9px] font-mono text-[#676a78]">{l.start.toFixed(1)}s</span>
              </div>
            ))}
            {!project.lyrics?.length && <div className="text-[#676a78] text-center py-3">Chưa có lời hát</div>}
          </div>
        </div>
      </div>

      <div className="lg:col-span-7 space-y-4">
        <div className="studio-card p-5 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="text-sm font-semibold">Hợp âm (Chord Chart)</span>
            <button type="button" onClick={generateAccompaniment}
              className="px-3 py-1.5 rounded-lg bg-[#4ad295]/20 border border-[#4ad295]/40 text-[#4ad295] text-xs font-semibold">
              Tạo đệm Bass + EP vào Piano Roll
            </button>
          </div>
          <div className="flex gap-1.5 flex-wrap">
            {Object.keys(CHORD_DEFS).map((c) => (
              <button key={c} type="button" onClick={() => setChord(c)}
                className={`px-2.5 py-1 rounded-lg text-xs border ${chord === c ? "bg-[#f5b942] text-black border-[#f5b942]" : "bg-[#121319] border-white/10 text-[#aaacb9] hover:bg-white/10"}`}>
                {c}
              </button>
            ))}
          </div>
          <button type="button" onClick={addChord} className="px-3 py-1.5 rounded-lg bg-white/10 text-xs">+ Thêm hợp âm {chord}</button>
          <div className="flex gap-1.5 flex-wrap pt-1">
            {(project.chords || []).map((c, i) => (
              <span key={i} className="px-2 py-1 rounded bg-[#f5b942]/15 border border-[#f5b942]/30 text-[#f5b942] text-[11px] font-mono">{c.name}</span>
            ))}
            {!project.chords?.length && <span className="text-xs text-[#676a78]">Chưa có hợp âm — nạp bản nhạc hoặc thêm từng hợp âm</span>}
          </div>
          <div className="pt-3 border-t border-white/10 flex gap-2 flex-wrap items-center">
            <span className="text-[11px] text-[#8e92a4] mr-auto">Export bản nhạc sau khi import & chỉnh sửa:</span>
            <button type="button" onClick={async () => {
              try {
                const r = await api.render(project.id, project, isLocalMode() ? "wav" : "mp3", `${project.name}_Score`);
                downloadBlob(r.blob, r.filename);
                notify(`Đã export ${r.filename} (${(r.blob.size / 1024).toFixed(0)} KB)`);
              } catch (e) { notify((e as Error).message); }
            }} className="px-3 py-2 rounded-xl bg-gradient-to-r from-[#4ad295] to-[#38bdf8] text-black text-xs font-semibold flex items-center gap-1.5">
              <Download className="w-3.5 h-3.5" /> Export {isLocalMode() ? "WAV" : "MP3"} bản nhạc
            </button>
            <button type="button" onClick={async () => {
              try {
                const r = await api.exportMidi(project.id, project, `${project.name}_Score`);
                downloadBlob(r.blob, r.filename);
                notify(`Đã export ${r.filename}`);
              } catch (e) { notify((e as Error).message); }
            }} className="px-3 py-2 rounded-xl bg-white/10 text-xs flex items-center gap-1.5">
              <FileMusic className="w-3.5 h-3.5" /> Export MIDI
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
