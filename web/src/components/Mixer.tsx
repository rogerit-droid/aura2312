import { useEffect, useState } from "react";
import { player, type MeterValue } from "../audio";
import type { MasterConfig, Project, Track } from "../types";

export const MASTER_PRESETS: Record<string, Partial<MasterConfig>> = {
  "Studio Clean": { eq_low: 0, eq_mid: 0, eq_high: 1, compression: 0.25, reverb: 0.05, threshold_db: -18, ratio: 3, attack_ms: 4, release_ms: 120, knee_db: 10 },
  "Warm Analog": { eq_low: 3, eq_mid: 1, eq_high: -2, compression: 0.42, reverb: 0.12, threshold_db: -20, ratio: 2.5, attack_ms: 12, release_ms: 180, knee_db: 14 },
  "Club Punch": { eq_low: 5, eq_mid: -2, eq_high: 2, compression: 0.65, reverb: 0.03, threshold_db: -14, ratio: 6, attack_ms: 3, release_ms: 90, knee_db: 6 },
  "Lo-Fi Tape": { eq_low: 2, eq_mid: -1, eq_high: -6, compression: 0.5, reverb: 0.22, threshold_db: -16, ratio: 4, attack_ms: 18, release_ms: 220, knee_db: 12 },
};
export const INSTRUMENT_OPTIONS = ["piano", "epiano", "guitar", "bass", "drums", "synth"];

function MeterBar({ value, color }: { value: number; color: string }) {
  const pct = Math.max(0, Math.min(100, (value + 60) / 60 * 100));
  return <div className="w-2 h-28 rounded bg-black/50 overflow-hidden relative">
    <div className="absolute bottom-0 left-0 right-0 transition-all duration-75" style={{ height: `${pct}%`, background: color }} />
    <div className="absolute left-0 right-0 h-[1px] bg-white/40" style={{ bottom: `${(1 / 60) * 100}%` }} />
  </div>;
}

export function Mixer({ project, onUpdateTrack, onUpdateMaster }: {
  project: Project;
  onUpdateTrack: (id: string, patch: Partial<Track>) => void;
  onUpdateMaster: (patch: Partial<MasterConfig>) => void;
}) {
  const [meter, setMeter] = useState<MeterValue>({ peak: 0, rms: 0, peakDb: -120, rmsDb: -120, lufsEst: -120 });
  useEffect(() => {
    let raf = 0, last = 0;
    const tick = (ts: number) => {
      if (ts - last > 100) { setMeter(player.meter()); last = ts; }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  const m = project.master;
  useEffect(() => {
    player.setMasterDynamics({
      threshold: m.threshold_db ?? -16, ratio: m.ratio ?? 3,
      attack: (m.attack_ms ?? 4) / 1000, release: (m.release_ms ?? 120) / 1000,
      knee: m.knee_db ?? 10,
    });
  }, [m.threshold_db, m.ratio, m.attack_ms, m.release_ms, m.knee_db]);
  return (
    <div className="studio-card p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[#aaacb9]">Mixer & Master Chain</h3>
        <div className="flex items-center gap-3 text-[10px] font-mono text-[#8e92a4]">
          <span>Peak <b className={meter.peakDb > -1 ? "text-[#ff5b7a]" : "text-white"}>{meter.peakDb.toFixed(1)} dBFS</b></span>
          <span>RMS <b className="text-white">{meter.rmsDb.toFixed(1)} dB</b></span>
          <span>LUFS~ <b className="text-[#4ad295]">{meter.lufsEst.toFixed(1)}</b></span>
        </div>
      </div>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {project.tracks.map((t) => (
          <div key={t.id} className="w-[132px] shrink-0 rounded-xl bg-[#181922] border border-white/10 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-1">
              <span className="w-2 h-2 rounded-full shrink-0" style={{ background: t.color }} />
              <span className="text-[11px] font-semibold truncate flex-1">{t.name}</span>
              <button type="button" onClick={() => onUpdateTrack(t.id, { mute: !t.mute })}
                className={`text-[9px] px-1 rounded ${t.mute ? "bg-[#ff5b7a] text-white" : "bg-white/10"}`}>M</button>
              <button type="button" onClick={() => onUpdateTrack(t.id, { solo: !t.solo })}
                className={`text-[9px] px-1 rounded ${t.solo ? "bg-[#f5b942] text-black" : "bg-white/10"}`}>S</button>
            </div>
            <select value={t.instrument || "piano"} onChange={(e) => onUpdateTrack(t.id, { instrument: e.target.value })}
              className="w-full rounded bg-[#121319] border border-white/10 px-1 py-0.5 text-[9px] text-[#aaacb9]">
              {INSTRUMENT_OPTIONS.map((ins) => <option key={ins} value={ins}>{ins}</option>)}
            </select>
            <div className="flex justify-center py-1">
              <MeterBar value={t.mute ? -60 : meter.peakDb * t.volume - (1 - t.volume) * 20} color={t.color} />
            </div>
            <label className="block text-[9px] text-[#8e92a4]">Volume {Math.round(t.volume * 100)}%
              <input type="range" min={0} max={1.4} step={0.01} value={t.volume}
                onChange={(e) => onUpdateTrack(t.id, { volume: Number(e.target.value) })} className="w-full accent-[#ff5b7a] h-1" />
            </label>
            <label className="block text-[9px] text-[#8e92a4]">Pan {t.pan.toFixed(2)}
              <input type="range" min={-1} max={1} step={0.02} value={t.pan}
                onChange={(e) => onUpdateTrack(t.id, { pan: Number(e.target.value) })} className="w-full accent-[#38bdf8] h-1" />
            </label>
            <label className="block text-[9px] text-[#8e92a4]">Low EQ {t.eq_low} dB
              <input type="range" min={-12} max={12} step={0.5} value={t.eq_low}
                onChange={(e) => onUpdateTrack(t.id, { eq_low: Number(e.target.value) })} className="w-full accent-white h-1" />
            </label>
            <label className="block text-[9px] text-[#8e92a4]">High EQ {t.eq_high} dB
              <input type="range" min={-12} max={12} step={0.5} value={t.eq_high}
                onChange={(e) => onUpdateTrack(t.id, { eq_high: Number(e.target.value) })} className="w-full accent-white h-1" />
            </label>
            <label className="block text-[9px] text-[#8e92a4]">Reverb {Math.round((t.reverb ?? 0) * 100)}%
              <input type="range" min={0} max={1} step={0.02} value={t.reverb ?? 0}
                onChange={(e) => onUpdateTrack(t.id, { reverb: Number(e.target.value) })} className="w-full accent-[#4ad295] h-1" />
            </label>
          </div>
        ))}
        <div className="w-[152px] shrink-0 rounded-xl bg-gradient-to-b from-[#ff5b7a]/15 to-[#181922] border border-[#ff5b7a]/30 p-2.5 space-y-1.5">
          <div className="text-[11px] font-bold text-[#ff9aac]">MASTERING RACK</div>
          <select value={m.preset || "Studio Clean"}
            onChange={(e) => onUpdateMaster({ preset: e.target.value, ...MASTER_PRESETS[e.target.value] })}
            className="w-full rounded bg-[#121319] border border-white/15 px-1.5 py-1 text-[10px]">
            {Object.keys(MASTER_PRESETS).map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
          <div className="flex justify-center py-1"><MeterBar value={meter.peakDb} color="#ff5b7a" /></div>
          <label className="block text-[9px] text-[#8e92a4]">Volume {Math.round(m.volume * 100)}%
            <input type="range" min={0} max={1.2} step={0.01} value={m.volume}
              onChange={(e) => onUpdateMaster({ volume: Number(e.target.value) })} className="w-full accent-[#ff5b7a] h-1" />
          </label>
          <label className="block text-[9px] text-[#8e92a4]">Low {m.eq_low} dB
            <input type="range" min={-12} max={12} step={0.5} value={m.eq_low}
              onChange={(e) => onUpdateMaster({ eq_low: Number(e.target.value) })} className="w-full h-1" />
          </label>
          <label className="block text-[9px] text-[#8e92a4]">Mid {m.eq_mid} dB
            <input type="range" min={-12} max={12} step={0.5} value={m.eq_mid}
              onChange={(e) => onUpdateMaster({ eq_mid: Number(e.target.value) })} className="w-full h-1" />
          </label>
          <label className="block text-[9px] text-[#8e92a4]">High {m.eq_high} dB
            <input type="range" min={-12} max={12} step={0.5} value={m.eq_high}
              onChange={(e) => onUpdateMaster({ eq_high: Number(e.target.value) })} className="w-full h-1" />
          </label>
          {([
            ["Compressor", "compression", 0, 1, 0.02, (v: number) => `${Math.round(v * 100)}%`],
            ["Threshold", "threshold_db", -40, 0, 1, (v: number) => `${v} dB`],
            ["Ratio", "ratio", 1, 12, 0.5, (v: number) => `${v}:1`],
            ["Attack", "attack_ms", 1, 100, 1, (v: number) => `${v} ms`],
            ["Release", "release_ms", 30, 500, 5, (v: number) => `${v} ms`],
            ["Knee", "knee_db", 0, 24, 1, (v: number) => `${v} dB`],
            ["Swing", "swing", 0, 1, 0.02, (v: number) => `${Math.round(v * 100)}%`],
          ] as const).map(([label, key, min, max, step, fmt]) => {
            const def = key === "threshold_db" ? -16 : key === "ratio" ? 3 : key === "attack_ms" ? 4 :
                        key === "release_ms" ? 120 : key === "knee_db" ? 10 : key === "swing" ? 0 : m.compression;
            const val = (m as any)[key] ?? def;
            return (
              <label key={key} className="block text-[9px] text-[#8e92a4]">
                {label} {fmt(val)}
                <input type="range" min={min} max={max} step={step} value={val}
                  onChange={(e) => {
                  const v = Number(e.target.value);
                  if (key === "compression")
                    onUpdateMaster({ compression: v, ratio: Number((1 + v * 9).toFixed(1)),
                      threshold_db: Math.round(-10 - v * 20) });
                  else onUpdateMaster({ [key]: v } as Partial<MasterConfig>);
                }}
                  className="w-full accent-[#f5b942] h-1" />
              </label>
            );
          })}
          <label className="flex items-center gap-1.5 text-[9px] text-[#8e92a4] pt-1">
            <input type="checkbox" checked={m.normalize}
              onChange={(e) => onUpdateMaster({ normalize: e.target.checked })} /> Normalize -14 LUFS
          </label>
          <div className="text-[9px] text-[#4ad295]">Safe limiter -1 dBTP</div>
        </div>
      </div>
    </div>
  );
}
