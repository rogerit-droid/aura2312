import { useRef } from "react";
import type { RollNote } from "../types";

const PITCHES = Array.from({ length: 37 }, (_, i) => 84 - i); // C6 -> C3
const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const pitchName = (p: number) => `${NAMES[p % 12]}${Math.floor(p / 12) - 1}`;

export function PianoRoll({ notes, bpm, beatsPerBar, onChange }: {
  notes: RollNote[];
  bpm: number;
  beatsPerBar: number;
  onChange: (notes: RollNote[]) => void;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const beat = 60 / (bpm || 120);
  const totalBeats = Math.max(8, beatsPerBar * 4, ...notes.map((n) => n.end / beat + 2));
  const cell = 28;
  const rowH = 16;
  const leftW = 44;
  const w = leftW + totalBeats * cell;
  const h = PITCHES.length * rowH;

  const addNote = (e: React.MouseEvent<SVGSVGElement>, clear: boolean) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = e.clientX - rect.left + (svgRef.current?.parentElement?.scrollLeft || 0);
    const y = e.clientY - rect.top + (svgRef.current?.parentElement?.scrollTop || 0);
    if (x < leftW) return;
    const step = beat / 2;
    const start = Math.floor(((x - leftW) / cell) * beat / step) * step;
    const pitch = PITCHES[Math.floor(y / rowH)];
    if (pitch === undefined) return;
    if (clear) {
      onChange(notes.filter((n) => !(Math.abs(n.pitch - pitch) < 0.5 && start >= n.start && start < n.end)));
      return;
    }
    const id = `n_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    onChange([...notes, { id, pitch, start: Number(start.toFixed(4)),
                          end: Number((start + step).toFixed(4)), velocity: 92 }]);
  };

  return (
    <div className="studio-card overflow-hidden">
      <div className="px-4 py-2 border-b border-white/10 flex items-center justify-between text-xs">
        <span className="font-semibold">Piano Roll — click để thêm nốt, click phải để xóa</span>
        <span className="text-[#676a78]">{notes.length} notes · synth tích hợp</span>
      </div>
      <div className="overflow-auto max-h-[360px]">
        <svg ref={svgRef} width={w} height={h} onMouseDown={(e) => addNote(e, e.button === 2)}
          onContextMenu={(e) => e.preventDefault()} className="block select-none cursor-crosshair">
          {PITCHES.map((p, r) => {
            const y = r * rowH;
            const black = [1, 3, 6, 8, 10].includes(p % 12);
            return <g key={p}>
              <rect x={0} y={y} width={leftW} height={rowH}
                fill={black ? "#121319" : "#1b1c26"} stroke="rgba(255,255,255,0.06)" />
              {p % 12 === 0 && <text x={4} y={y + 11} fill="#8e92a4" fontSize={9} fontFamily="monospace">{pitchName(p)}</text>}
              <rect x={leftW} y={y} width={w - leftW} height={rowH}
                fill={black ? "rgba(0,0,0,0.22)" : "rgba(255,255,255,0.02)"} />
            </g>;
          })}
          {Array.from({ length: Math.ceil(totalBeats) + 1 }, (_, b) => (
            <g key={b}>
              <line x1={leftW + b * cell} y1={0} x2={leftW + b * cell} y2={h}
                stroke={b % beatsPerBar === 0 ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.05)"} />
              {b % beatsPerBar === 0 &&
                <text x={leftW + b * cell + 3} y={10} fill="#676a78" fontSize={9} fontFamily="monospace">Bar {Math.floor(b / beatsPerBar) + 1}</text>}
            </g>
          ))}
          {notes.map((n) => {
            const row = PITCHES.indexOf(n.pitch);
            if (row < 0) return null;
            return <rect key={n.id} x={leftW + (n.start / beat) * cell}
              y={row * rowH + 1} width={Math.max(6, ((n.end - n.start) / beat) * cell - 1)}
              height={rowH - 2} rx={3} fill="#ff5b7a" stroke="#ff9aac" strokeWidth={0.6} />;
          })}
        </svg>
      </div>
    </div>
  );
}
