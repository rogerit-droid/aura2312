import { useCallback, useEffect, useState } from "react";
import { Music } from "lucide-react";
import { player } from "../audio";
import type { Project, RollNote } from "../types";

type InstrumentId = "piano" | "epiano" | "guitar" | "bass" | "drums" | "synth";
const INSTRUMENTS: { id: InstrumentId; name: string; icon: string; color: string; desc: string }[] = [
  { id: "piano", name: "Piano", icon: "🎹", color: "#ff5b7a", desc: "Grand piano / phím" },
  { id: "epiano", name: "Electric Piano", icon: "🎼", color: "#38bdf8", desc: "EP mềm, bell" },
  { id: "guitar", name: "Guitar", icon: "🎸", color: "#f5b942", desc: "Acoustic strum/pick" },
  { id: "bass", name: "Bass", icon: "🎸", color: "#4ad295", desc: "Bass đơn âm" },
  { id: "drums", name: "Drums", icon: "🥁", color: "#a78bfa", desc: "Pad trống" },
  { id: "synth", name: "Synth Pad", icon: "🎛️", color: "#fb7185", desc: "Pad hòa âm" },
];

const WHITE = [
  { n: "C", midi: 60 }, { n: "D", midi: 62 }, { n: "E", midi: 64 }, { n: "F", midi: 65 },
  { n: "G", midi: 67 }, { n: "A", midi: 69 }, { n: "B", midi: 71 },
  { n: "C", midi: 72 }, { n: "D", midi: 74 }, { n: "E", midi: 76 }, { n: "F", midi: 77 },
  { n: "G", midi: 79 }, { n: "A", midi: 81 }, { n: "B", midi: 83 }, { n: "C", midi: 84 },
];
const BLACK: { midi: number; left: number }[] = [
  { midi: 61, left: 0 }, { midi: 63, left: 1 }, { midi: 66, left: 3 }, { midi: 68, left: 4 }, { midi: 70, left: 5 },
  { midi: 73, left: 7 }, { midi: 75, left: 8 }, { midi: 78, left: 10 }, { midi: 80, left: 11 }, { midi: 82, left: 12 },
];
const KEYMAP: Record<string, number> = {
  a:60,w:61,s:62,e:63,d:64,f:65,t:66,g:67,y:68,h:69,u:70,j:71,k:72,o:73,l:74,p:75,";":76,"'":77,
};
const GUITAR_STRINGS = [
  { name: "E4", open: 64 }, { name: "B3", open: 59 }, { name: "G3", open: 55 },
  { name: "D3", open: 50 }, { name: "A2", open: 45 }, { name: "E2", open: 40 },
];
const DRUM_PADS = [
  { name: "Kick", midi: 36, key: "Z" }, { name: "Snare", midi: 38, key: "X" }, { name: "Clap", midi: 39, key: "C" }, { name: "Hat C", midi: 42, key: "V" },
  { name: "Hat O", midi: 46, key: "B" }, { name: "Tom L", midi: 45, key: "N" }, { name: "Tom H", midi: 48, key: "M" }, { name: "Crash", midi: 49, key: "," },
];

function midiName(m: number) {
  const names = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
  return `${names[m % 12]}${Math.floor(m / 12) - 1}`;
}

export function MusicToolsPanel({ project, onAddNote, notify }: {
  project: Project;
  onAddNote: (note: RollNote) => void;
  notify: (msg: string) => void;
}) {
  const [instrument, setInstrument] = useState<InstrumentId>("piano");
  const [octave, setOctave] = useState(0); // shifts displayed/played notes
  const [active, setActive] = useState<number[]>([]);
  const [record, setRecord] = useState(true);
  const [last, setLast] = useState<string>("—");

  const trigger = useCallback((midi: number, vel = 100) => {
    const m = midi + octave * 12;
    player.playNote(m, 0.5, vel / 127, instrument);
    setActive((a) => [...a, m]);
    setLast(midiName(m));
    window.setTimeout(() => setActive((a) => a.filter((x) => x !== m)), 180);
    if (record) {
      const beat = 60 / (project.bpm || 120);
      const grid = beat / 2;
      const existingEnd = Math.max(0, ...(project.notes || []).map((n) => n.end));
      const s = Math.round(existingEnd / grid) * grid;
      onAddNote({
        id: `n_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        pitch: m, start: s, end: Number((s + grid).toFixed(4)), velocity: vel,
      });
    }
  }, [instrument, octave, onAddNote, project.bpm, project.notes, record]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (["INPUT", "SELECT", "TEXTAREA"].includes((e.target as HTMLElement)?.tagName)) return;
      if (e.repeat) return;
      const k = e.key.toLowerCase();
      if (instrument === "drums") {
        const pad = DRUM_PADS.find((p) => p.key.toLowerCase() === k);
        if (pad) { e.preventDefault(); trigger(pad.midi, 110); }
        return;
      }
      const midi = KEYMAP[k];
      if (midi) { e.preventDefault(); trigger(midi, 95); }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [instrument, trigger]);

  const activeSet = new Set(active);

  return (
    <div className="space-y-4">
      <div className="studio-card p-5 space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <div className="text-sm font-semibold flex items-center gap-2"><Music className="w-4 h-4 text-[#ff5b7a]" /> Nhạc cụ & Virtual Instruments</div>
            <div className="text-[11px] text-[#676a78] mt-0.5">Chọn nhạc cụ, bấm phím/chuột để chơi. Khi bật "Ghi nốt" sẽ thêm nốt vào Piano Roll để tạo bản nhạc.</div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <label className="flex items-center gap-1.5 text-xs text-[#aaacb9]">
              <input type="checkbox" checked={record} onChange={(e) => setRecord(e.target.checked)} /> Ghi nốt vào Piano Roll
            </label>
            <div className="flex items-center gap-1 text-xs">
              <button type="button" onClick={() => setOctave((o) => Math.max(-2, o - 1))} className="px-2 py-1 rounded bg-white/10">Oct -</button>
              <span className="w-8 text-center font-mono">{octave > 0 ? `+${octave}` : octave}</span>
              <button type="button" onClick={() => setOctave((o) => Math.min(2, o + 1))} className="px-2 py-1 rounded bg-white/10">Oct +</button>
            </div>
            <div className="text-xs text-[#4ad295] font-mono min-w-[40px]">♪ {last}</div>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          {INSTRUMENTS.map((ins) => (
            <button key={ins.id} type="button" onClick={() => { setInstrument(ins.id); notify(`Đã chọn: ${ins.name}`); }}
              className={`rounded-xl border p-3 text-left transition-all ${instrument === ins.id ? "border-white/40 bg-white/10 shadow-lg" : "border-white/10 bg-[#121319] hover:bg-white/5"}`}>
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-lg flex items-center justify-center text-lg" style={{ background: `${ins.color}22` }}>
                  {ins.icon}
                </div>
                <div>
                  <div className="text-xs font-semibold">{ins.name}</div>
                  <div className="text-[10px] text-[#676a78]">{ins.desc}</div>
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Keyboard / instrument surface */}
      <div className="studio-card p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="text-sm font-semibold">{INSTRUMENTS.find((i) => i.id === instrument)?.name} — chơi trực tiếp</div>
          <div className="text-[10px] text-[#676a78]">Bàn phím máy tính: A W S E D F T G Y H U J K (drums: Z X C V B N M)</div>
        </div>

        {instrument !== "drums" && instrument !== "guitar" && (
          <div className="overflow-x-auto pb-2">
            <div className="relative h-44 min-w-[720px] select-none">
              {/* white keys */}
              <div className="absolute inset-0 flex">
                {WHITE.map((k) => {
                  const midi = k.midi + octave * 12;
                  const pressed = activeSet.has(midi);
                  return (
                    <button key={`${k.n}-${k.midi}`} type="button"
                      onMouseDown={() => trigger(k.midi)} onTouchStart={(e) => { e.preventDefault(); trigger(k.midi); }}
                      className={`flex-1 border border-black/40 rounded-b-lg mx-[1px] flex items-end justify-center pb-2 text-[10px] font-mono transition-colors ${pressed ? "bg-[#ff5b7a] text-white" : "bg-[#f3f1ea] text-[#555] hover:bg-white"}`}>
                      {k.n}{k.midi >= 72 ? (k.midi === 84 ? 6 : 5) : 4}
                    </button>
                  );
                })}
              </div>
              {/* black keys */}
              {BLACK.map((k) => {
                const midi = k.midi + octave * 12;
                const pressed = activeSet.has(midi);
                const whiteW = 100 / WHITE.length;
                return (
                  <button key={k.midi} type="button"
                    onMouseDown={() => trigger(k.midi)} onTouchStart={(e) => { e.preventDefault(); trigger(k.midi); }}
                    className={`absolute top-0 h-28 rounded-b-md z-10 border border-black/60 ${pressed ? "bg-[#ff5b7a]" : "bg-[#1a1a1f] hover:bg-[#333]"}`}
                    style={{ left: `calc(${(k.left + 0.72) * whiteW}% )`, width: `calc(${whiteW * 0.62}%)` }} />
                );
              })}
            </div>
          </div>
        )}

        {instrument === "guitar" && (
          <div className="overflow-x-auto">
            <div className="min-w-[760px] space-y-1">
              <div className="flex gap-1 pl-14 text-[10px] text-[#676a78] mb-1">
                {Array.from({ length: 13 }, (_, f) => <div key={f} className="flex-1 text-center">{f}</div>)}
              </div>
              {GUITAR_STRINGS.map((s) => (
                <div key={s.name} className="flex items-center gap-1">
                  <div className="w-12 text-right text-[11px] text-[#aaacb9] font-mono pr-2">{s.name}</div>
                  {Array.from({ length: 13 }, (_, fret) => {
                    const midi = s.open + fret;
                    const pressed = activeSet.has(midi + octave * 12);
                    const mark = [3,5,7,9,12].includes(fret);
                    return (
                      <button key={fret} type="button" onMouseDown={() => trigger(midi)}
                        className={`flex-1 h-9 rounded border text-[10px] font-mono relative ${pressed ? "bg-[#ff5b7a] border-[#ff5b7a] text-white" : "bg-[#181922] border-white/10 hover:bg-white/10 text-[#aaacb9]"}`}>
                        {fret === 0 ? "○" : midiName(midi)}
                        {mark && s.name === "G3" && <span className="absolute -bottom-2 left-1/2 -translate-x-1/2 w-1.5 h-1.5 rounded-full bg-[#f5b942]" />}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        )}

        {instrument === "drums" && (
          <div className="grid grid-cols-4 md:grid-cols-8 gap-3">
            {DRUM_PADS.map((p) => {
              const pressed = activeSet.has(p.midi);
              return (
                <button key={p.name} type="button" onMouseDown={() => trigger(p.midi, 110)}
                  className={`aspect-square rounded-2xl border flex flex-col items-center justify-center gap-1 transition-all ${pressed ? "bg-[#ff5b7a] border-[#ff5b7a] scale-95" : "bg-[#181922] border-white/15 hover:bg-white/10"}`}>
                  <span className="text-xs font-semibold">{p.name}</span>
                  <span className="text-[10px] text-[#8e92a4] font-mono">{p.key}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="text-[11px] text-[#676a78]">
          Mẹo: bật "Ghi nốt vào Piano Roll" rồi chơi — nốt sẽ xuất hiện ở tab DAW/Piano Roll để kéo sửa, đổi nhạc cụ phát lại khi bấm Play.
        </div>
      </div>
    </div>
  );
}
