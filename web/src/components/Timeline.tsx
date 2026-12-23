import { memo, useEffect, useRef, useState } from "react";
import { Plus, Scissors, Trash2 } from "lucide-react";
import type { Clip, Project, Track } from "../types";

interface Props {
  project: Project;
  position: number;
  zoom: number;
  selectedClipId: string | null;
  onSelectClip: (id: string | null) => void;
  onUpdateClip: (id: string, patch: Partial<Clip>) => void;
  onSplitAtPlayhead: () => void;
  onDeleteClip: (id: string) => void;
  onSeek: (t: number) => void;
  onUpdateTrack: (id: string, patch: Partial<Track>) => void;
  onAddTrack: () => void;
}

type DragMode = "move" | "trim-right" | "trim-left";

const Waveform = memo(function Waveform({ peaks, offset, duration, totalDuration, color }: {
  peaks?: { min: number; max: number }[]; offset: number; duration: number;
  totalDuration: number; color: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const rect = cv.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.floor(rect.width * dpr);
    cv.height = Math.floor(rect.height * dpr);
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, rect.width, rect.height);
    ctx.fillStyle = "rgba(255,255,255,0.03)";
    ctx.fillRect(0, 0, rect.width, rect.height);
    const mid = rect.height / 2;
    if (!peaks?.length || totalDuration <= 0) {
      ctx.strokeStyle = "rgba(255,255,255,0.25)";
      ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(rect.width, mid); ctx.stroke();
      return;
    }
    const a = Math.floor((offset / totalDuration) * peaks.length);
    const b = Math.max(a + 1, Math.ceil(((offset + duration) / totalDuration) * peaks.length));
    const slice = peaks.slice(a, b);
    const barW = Math.max(1, rect.width / Math.max(1, slice.length));
    ctx.fillStyle = color;
    slice.forEach((p, i) => {
      const h1 = mid - p.max * (mid - 2);
      const h2 = mid - p.min * (mid - 2);
      ctx.fillRect(i * barW, h1, Math.max(0.8, barW - 0.4), Math.max(1, h2 - h1));
    });
  }, [peaks, offset, duration, totalDuration, color]);
  return <canvas ref={ref} className="w-full h-full block pointer-events-none" />;
});

export function Timeline(props: Props) {
  const { project, position, zoom, selectedClipId } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [snap, setSnap] = useState(true);
  const dragRef = useRef<{ id: string; mode: DragMode; x0: number; clip: Clip } | null>(null);
  const duration = Math.max(12, ...project.clips.map((c) => c.start + c.duration));
  const totalW = Math.ceil(duration + 8) * zoom;
  const beat = 60 / (project.bpm || 120);

  const snapT = (t: number) => snap ? Math.max(0, Math.round(t / (beat / 2)) * (beat / 2)) : Math.max(0, t);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dt = (e.clientX - d.x0) / zoom;
      const c = d.clip;
      if (d.mode === "move") {
        props.onUpdateClip(d.id, { start: snapT(c.start + dt) });
      } else if (d.mode === "trim-right") {
        props.onUpdateClip(d.id, { duration: Math.max(0.05, snapT(c.duration + dt)) });
      } else if (d.mode === "trim-left") {
        const delta = Math.max(-c.offset, Math.min(c.duration - 0.05, snapT(dt)));
        props.onUpdateClip(d.id, { start: c.start + delta, offset: c.offset + delta,
                                   duration: c.duration - delta });
      }
    };
    const onUp = () => { dragRef.current = null; };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => { window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", onUp); };
  }, [zoom, snap, beat]);

  const startDrag = (e: React.PointerEvent, clip: Clip, mode: DragMode) => {
    e.stopPropagation();
    props.onSelectClip(clip.id);
    dragRef.current = { id: clip.id, mode, x0: e.clientX, clip: { ...clip } };
  };

  const rulerTicks: number[] = [];
  const step = zoom >= 120 ? beat / 2 : zoom >= 60 ? beat : 1;
  for (let t = 0; t <= duration + 8; t += step) rulerTicks.push(t);

  return (
    <div className="studio-card overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/10 gap-2 flex-wrap">
        <div className="flex items-center gap-2 text-xs font-semibold text-white/90">
          <span>Timeline đa track</span>
          <span className="text-[#8e92a4] font-normal">{project.clips.length} clips · {project.bpm} BPM</span>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => setSnap((s) => !s)}
            className={`px-2 py-1 rounded text-[11px] border ${snap ? "border-[#4ad295]/60 text-[#4ad295] bg-[#4ad295]/10" : "border-white/15 text-[#aaacb9]"}`}>
            Snap 1/8
          </button>
          <button type="button" onClick={props.onSplitAtPlayhead} title="Cắt clip tại playhead"
            className="p-1.5 rounded bg-white/5 hover:bg-white/10 text-[#aaacb9]" disabled={!selectedClipId}>
            <Scissors className="w-3.5 h-3.5" />
          </button>
          <button type="button" onClick={() => selectedClipId && props.onDeleteClip(selectedClipId)}
            title="Xóa clip" className="p-1.5 rounded bg-white/5 hover:bg-white/10 text-[#ff9aac]" disabled={!selectedClipId}>
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button type="button" onClick={props.onAddTrack}
            className="px-2 py-1 rounded bg-white/5 hover:bg-white/10 text-[11px] flex items-center gap-1">
            <Plus className="w-3 h-3" /> Track
          </button>
        </div>
      </div>

      <div className="flex overflow-hidden" style={{ maxHeight: 420 }}>
        {/* Track headers */}
        <div className="w-40 shrink-0 bg-[#121319] border-r border-white/10 overflow-y-auto">
          <div className="h-8 border-b border-white/10 px-3 flex items-center text-[10px] uppercase tracking-wider text-[#676a78]">
            Track / Mix
          </div>
          {project.tracks.map((t) => (
            <div key={t.id} className="h-24 border-b border-white/5 px-2.5 py-2 flex flex-col justify-between">
              <div className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full" style={{ background: t.color }} />
                <span className="text-xs font-medium truncate flex-1">{t.name}</span>
                <button type="button" onClick={() => props.onUpdateTrack(t.id, { mute: !t.mute })}
                  className={`w-5 h-5 rounded text-[10px] font-bold ${t.mute ? "bg-[#ff5b7a] text-white" : "bg-white/10 text-[#aaacb9]"}`}>M</button>
                <button type="button" onClick={() => props.onUpdateTrack(t.id, { solo: !t.solo })}
                  className={`w-5 h-5 rounded text-[10px] font-bold ${t.solo ? "bg-[#f5b942] text-black" : "bg-white/10 text-[#aaacb9]"}`}>S</button>
              </div>
              <div className="flex items-center gap-1">
                <span className="text-[9px] text-[#676a78] w-6">VOL</span>
                <input type="range" min={0} max={1.4} step={0.01} value={t.volume}
                  onChange={(e) => props.onUpdateTrack(t.id, { volume: Number(e.target.value) })}
                  className="w-full accent-[#ff5b7a] h-1" />
              </div>
              <div className="flex items-center gap-1">
                <span className="text-[9px] text-[#676a78] w-6">PAN</span>
                <input type="range" min={-1} max={1} step={0.02} value={t.pan}
                  onChange={(e) => props.onUpdateTrack(t.id, { pan: Number(e.target.value) })}
                  className="w-full accent-[#38bdf8] h-1" />
              </div>
            </div>
          ))}
        </div>

        {/* Timeline area */}
        <div ref={scrollRef} className="flex-1 overflow-auto relative">
          <div style={{ width: totalW, minWidth: "100%" }}>
            <div className="h-8 border-b border-white/10 relative bg-[#14151d]"
              onPointerDown={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                props.onSeek(Math.max(0, (e.clientX - rect.left) / zoom));
              }}>
              {rulerTicks.map((t, i) => (
                <div key={i} className="absolute top-0 h-full border-l border-white/10 pl-1 text-[9px] text-[#676a78]"
                  style={{ left: t * zoom }}>
                  {Number.isInteger(t) ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}` : ""}
                </div>
              ))}
            </div>

            <div className="relative" onPointerDown={() => props.onSelectClip(null)}>
              {project.tracks.map((t) => (
                <div key={t.id} className="h-24 border-b border-white/5 relative"
                  style={{ backgroundImage: `repeating-linear-gradient(90deg, rgba(255,255,255,0.03) 0, rgba(255,255,255,0.03) 1px, transparent 1px, transparent ${zoom * beat}px)` }}>
                  {project.clips.filter((c) => c.track_id === t.id).map((clip) => {
                    const asset = project.assets?.find((a) => a.id === clip.asset_id);
                    const selected = clip.id === selectedClipId;
                    return (
                      <div key={clip.id}
                        onPointerDown={(e) => startDrag(e, clip, "move")}
                        className={`absolute top-2 bottom-2 rounded-lg overflow-hidden cursor-grab active:cursor-grabbing border ${selected ? "border-white shadow-[0_0_0_1px_#fff]" : "border-white/15"}`}
                        style={{ left: clip.start * zoom, width: Math.max(12, clip.duration * zoom),
                                 background: `${t.color}22` }}>
                        <Waveform peaks={asset?.peaks} offset={clip.offset} duration={clip.duration}
                          totalDuration={asset?.duration_s || clip.duration} color={t.color} />
                        <div className="absolute top-0 left-0 right-0 h-4 px-1.5 flex items-center text-[9px] text-white/90 bg-black/35 pointer-events-none truncate">
                          {clip.name || asset?.name || "Clip"}
                        </div>
                        <div onPointerDown={(e) => startDrag(e, clip, "trim-left")}
                          className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize bg-white/10 hover:bg-white/30" />
                        <div onPointerDown={(e) => startDrag(e, clip, "trim-right")}
                          className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize bg-white/10 hover:bg-white/30" />
                      </div>
                    );
                  })}
                </div>
              ))}
              <div className="absolute top-0 bottom-0 w-[2px] bg-[#ff5b7a] pointer-events-none z-20"
                style={{ left: position * zoom }}>
                <div className="w-3 h-3 -ml-[5px] -mt-1 rounded-sm bg-[#ff5b7a]" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
