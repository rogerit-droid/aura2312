import { Download, Layers, Pause, Play, Scissors, Upload } from "lucide-react";
import type { Project } from "../types";

const LANES = [
  { trackId: "t1", key: "vocals", label: "Vocals", color: "#a78bfa" },
  { trackId: "t2", key: "drums", label: "Drums", color: "#38bdf8" },
  { trackId: "t3", key: "bass", label: "Bass", color: "#4ad295" },
  { trackId: "t4", key: "other", label: "Other", color: "#f5b942" },
];

function LaneWave({ peaks, color }: { peaks?: { min: number; max: number }[]; color: string }) {
  if (!peaks?.length) return <div className="w-full h-full opacity-25" style={{ background: `linear-gradient(90deg, ${color}22, ${color}08)` }} />;
  return (
    <svg viewBox={`0 0 ${peaks.length} 100`} preserveAspectRatio="none" className="w-full h-full block">
      {peaks.map((p, i) => (
        <rect key={i} x={i} y={(1 - p.max) * 50} width={1} height={Math.max(1, (p.max - p.min) * 50)}
          fill={color} opacity={0.9} />
      ))}
    </svg>
  );
}

export function StemMixer({ project, position, playing, onTogglePlay, onImport, onSeparate, onUpdateTrack, onExport }: {
  project: Project;
  position: number;
  playing: boolean;
  onTogglePlay: () => void;
  onImport: (files: FileList) => void;
  onSeparate: () => void;
  onUpdateTrack: (id: string, patch: any) => void;
  onExport: () => void;
}) {
  const maxDur = Math.max(20, ...project.clips.map((c) => c.start + c.duration));
  const pct = Math.min(100, position / maxDur * 100);

  return (
    <div className="studio-card overflow-hidden">
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-white/10 flex-wrap">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Layers className="w-4 h-4 text-[#a78bfa]" /> Stem Mixer — 4 lớp âm thanh
          <span className="text-[11px] font-normal text-[#676a78]">Import MP3/WAV → tách & phối lại</span>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <label className="cursor-pointer px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs flex items-center gap-1.5">
            <Upload className="w-3.5 h-3.5" /> Import Audio
            <input type="file" accept="audio/*,.mp3,.wav,.flac,.ogg,.m4a" multiple className="hidden"
              onChange={(e) => { if (e.target.files?.length) onImport(e.target.files); e.target.value = ""; }} />
          </label>
          <button type="button" onClick={onSeparate}
            className="px-3 py-1.5 rounded-lg bg-[#a78bfa]/20 border border-[#a78bfa]/40 text-[#c4b5fd] text-xs flex items-center gap-1.5">
            <Scissors className="w-3.5 h-3.5" /> Tách 4 Stem
          </button>
          <button type="button" onClick={onExport}
            className="px-3 py-1.5 rounded-lg bg-gradient-to-r from-[#a78bfa] to-[#38bdf8] text-black text-xs font-semibold flex items-center gap-1.5">
            <Download className="w-3.5 h-3.5" /> Export
          </button>
        </div>
      </div>

      <div className="flex">
        {/* left stem controls */}
        <div className="w-56 shrink-0 bg-[#121319] border-r border-white/10">
          {LANES.map((lane) => {
            const t = project.tracks.find((x) => x.id === lane.trackId);
            return (
              <div key={lane.key} className="h-28 border-b border-white/5 p-3 flex flex-col justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-8 h-8 rounded-lg flex items-center justify-center text-sm"
                    style={{ background: `${lane.color}25`, color: lane.color }}>
                    {lane.key === "vocals" ? "🎤" : lane.key === "drums" ? "🥁" : lane.key === "bass" ? "🎸" : "🎹"}
                  </span>
                  <span className="text-xs font-semibold flex-1">{lane.label}</span>
                  <button type="button" onClick={() => t && onUpdateTrack(t.id, { mute: !t.mute })}
                    className={`w-6 h-6 rounded text-[10px] font-bold ${t?.mute ? "bg-[#ff5b7a] text-white" : "bg-white/10 text-[#aaacb9]"}`}>M</button>
                  <button type="button" onClick={() => t && onUpdateTrack(t.id, { solo: !t.solo })}
                    className={`w-6 h-6 rounded text-[10px] font-bold ${t?.solo ? "bg-[#f5b942] text-black" : "bg-white/10 text-[#aaacb9]"}`}>S</button>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[9px] text-[#676a78]">VOL</span>
                  <input type="range" min={0} max={1.4} step={0.01} value={t?.volume ?? 0.85}
                    onChange={(e) => t && onUpdateTrack(t.id, { volume: Number(e.target.value) })}
                    className="flex-1 h-1 accent-current" style={{ color: lane.color }} />
                </div>
              </div>
            );
          })}
        </div>

        {/* colored stem waveforms */}
        <div className="flex-1 relative overflow-hidden">
          <div className="h-7 border-b border-white/10 bg-[#14151d] flex items-center text-[9px] text-[#676a78] px-2">
            {[0, 0.25, 0.5, 0.75, 1].map((f) => (
              <span key={f} className="absolute" style={{ left: `${f * 85}%` }}>
                {Math.floor(maxDur * f / 60)}:{String(Math.floor(maxDur * f % 60)).padStart(2, "0")}
              </span>
            ))}
          </div>
          {LANES.map((lane) => {
            const trackClips = project.clips.filter((c) => c.track_id === lane.trackId);
            const asset = trackClips.length ? project.assets?.find((a) => a.id === trackClips[0].asset_id) : null;
            return (
              <div key={lane.key} className="h-28 border-b border-white/5 relative bg-[#0f1016]">
                {trackClips.map((clip) => {
                  const a = project.assets?.find((x) => x.id === clip.asset_id);
                  return (
                    <div key={clip.id} className="absolute top-2 bottom-2 rounded"
                      style={{ left: `${clip.start / maxDur * 100}%`, width: `${Math.max(1, clip.duration / maxDur * 100)}%`, background: `${lane.color}14` }}>
                      <LaneWave peaks={a?.peaks} color={lane.color} />
                    </div>
                  );
                })}
                {!asset && <div className="absolute inset-0 flex items-center justify-center text-[10px] text-[#454856]">
                  Import MP3 hoặc bấm “Tách 4 Stem” để tạo lớp {lane.label}
                </div>}
              </div>
            );
          })}
          <div className="absolute top-7 bottom-0 w-[2px] bg-white/85 pointer-events-none z-10" style={{ left: `${pct}%` }} />
        </div>
      </div>

      {/* DropCue style big transport */}
      <div className="px-4 py-3 border-t border-white/10 bg-[#121319] flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <button type="button" onClick={onTogglePlay}
            className="w-12 h-12 rounded-full bg-[#a78bfa] hover:bg-[#c4b5fd] text-black flex items-center justify-center shadow-lg">
            {playing ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5" />}
          </button>
          <div>
            <div className="text-xs font-semibold">{project.name}</div>
            <div className="text-[10px] text-[#676a78] font-mono">{position.toFixed(1)}s / {maxDur.toFixed(1)}s</div>
          </div>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <span className="px-2.5 py-1 rounded-lg bg-[#181922] border border-white/10">{project.bpm} BPM</span>
          <span className="px-2.5 py-1 rounded-lg bg-[#181922] border border-white/10">{project.musical_key || "G"}</span>
          <span className="text-[10px] text-[#676a78]">M: Mute · S: Solo · kéo VOL để phối</span>
        </div>
      </div>
    </div>
  );
}
