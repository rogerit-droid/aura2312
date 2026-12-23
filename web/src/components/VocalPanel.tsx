import { useEffect, useRef, useState } from "react";
import { AudioLines, Circle, Mic, Play, RotateCcw, Square, Undo2, Wand2 } from "lucide-react";
import { api } from "../api";
import { player, recorder } from "../audio";
import type { Asset, F0Analysis, Project } from "../types";

function ContourCanvas({ analysis, strength }: { analysis: F0Analysis | null; strength: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current; if (!cv) return;
    const rect = cv.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    cv.width = rect.width * dpr; cv.height = rect.height * dpr;
    const ctx = cv.getContext("2d"); if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, rect.width, rect.height);
    ctx.fillStyle = "rgba(0,0,0,0.35)"; ctx.fillRect(0, 0, rect.width, rect.height);
    if (!analysis || !analysis.times.length) return;
    const dur = Math.max(0.1, analysis.duration_s);
    const midiToY = (m: number) => rect.height - ((m - 48) / 48) * rect.height;
    // horizontal semitone lines
    ctx.strokeStyle = "rgba(255,255,255,0.06)"; ctx.lineWidth = 1;
    for (let m = 48; m <= 96; m += 12) {
      const y = midiToY(m);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(rect.width, y); ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,0.3)"; ctx.font = "9px monospace"; ctx.fillText(`C${Math.floor(m / 12) - 1}`, 3, y - 2);
    }
    // target (snapped) curve
    ctx.strokeStyle = "rgba(74,210,149,0.85)"; ctx.lineWidth = 1.5;
    ctx.beginPath(); let started = false;
    analysis.midi.forEach((m, i) => {
      if (m === null) { started = false; return; }
      const x = (analysis.times[i] / dur) * rect.width;
      const snapped = m + (Math.round(m) - m) * strength;
      const y = midiToY(snapped);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    });
    ctx.stroke();
    // measured F0 curve
    ctx.strokeStyle = "#ff5b7a"; ctx.lineWidth = 1.2;
    ctx.beginPath(); started = false;
    analysis.midi.forEach((m, i) => {
      if (m === null) { started = false; return; }
      const x = (analysis.times[i] / dur) * rect.width;
      const y = midiToY(m);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }, [analysis, strength]);
  return <canvas ref={ref} className="w-full h-44 rounded-lg" />;
}

export function VocalPanel({ project, onAssetAdded, onAddClip, notify }: {
  project: Project;
  onAssetAdded: (asset: Asset) => void;
  onAddClip: (asset: Asset, trackId?: string) => void;
  notify: (msg: string) => void;
}) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [monitor, setMonitor] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const timerRef = useRef<number | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<F0Analysis | null>(null);
  const [strength, setStrength] = useState(0.85);
  const [pitchShift, setPitchShift] = useState(0);
  const [stretch, setStretch] = useState(1.0);
  const [timingAlign, setTimingAlign] = useState(false);
  const [processed, setProcessed] = useState<Asset | null>(null);
  const [abOriginal, setAbOriginal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<string[]>([]);

  const takes = (project.assets || []).filter((a) =>
    ["take", "vocal", "vocal_processed", "stem", "audio"].includes(a.kind));

  useEffect(() => {
    recorder.listInputs().then(setDevices).catch(() => {});
    if (!selectedId && takes.length) setSelectedId(takes[takes.length - 1].id);
  }, [project.assets?.length]);

  useEffect(() => { setAnalysis(null); setProcessed(null); }, [selectedId]);

  const startRec = async () => {
    try {
      await recorder.requestPermission();
      setDevices(await recorder.listInputs());
      await recorder.start(deviceId || undefined, monitor, player.ensure());
      setRecording(true); setRecSec(0);
      timerRef.current = window.setInterval(() => setRecSec((s) => s + 0.1), 100);
    } catch (e) { notify(`Microphone error: ${(e as Error).message}`); }
  };

  const stopRec = async () => {
    try {
      const blob = await recorder.stop();
      if (timerRef.current) clearInterval(timerRef.current);
      setRecording(false);
      const { asset } = await api.uploadAsset(project.id, blob, `take_${Date.now()}.webm`, "take");
      onAssetAdded(asset);
      setSelectedId(asset.id);
      notify(`Đã lưu take mới: ${asset.duration_s}s (không ghi đè bản gốc)`);
    } catch (e) { notify(`Lỗi lưu take: ${(e as Error).message}`); }
  };

  const analyze = async () => {
    if (!selectedId) return;
    setBusy(true);
    try {
      const res = await api.vocalAnalyze(project.id, selectedId);
      setAnalysis(res);
      notify(`Phân tích F0 xong (${res.engine}, ${res.duration_s}s)`);
    } catch (e) { notify((e as Error).message); } finally { setBusy(false); }
  };

  const process = async () => {
    if (!selectedId) return;
    setBusy(true);
    try {
      const res = await api.vocalProcess(project.id, {
        asset_id: selectedId, strength, pitch_shift_semitones: pitchShift,
        time_stretch: stretch, timing_align: timingAlign, bpm: project.bpm,
        name: `Vocal corrected ${new Date().toLocaleTimeString()}`,
      });
      setHistory((h) => [...h, selectedId]);
      setProcessed(res.asset);
      onAssetAdded(res.asset);
      notify(`Đã xử lý vocal: Peak ${res.metrics.peak_dbfs} dBFS · ${res.metrics.lufs_est} LUFS~`);
    } catch (e) { notify((e as Error).message); } finally { setBusy(false); }
  };

  const undo = () => {
    if (!history.length) return;
    const prev = history[history.length - 1];
    setHistory((h) => h.slice(0, -1));
    setSelectedId(prev);
    setProcessed(null);
    notify("Đã hoàn tác về bản trước (bản gốc vẫn còn trong Assets)");
  };

  const preview = (assetId: string) => player.previewAsset(project.id, assetId).catch((e) => notify(e.message));

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      <div className="lg:col-span-5 space-y-4">
        <div className="studio-card p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold"><Mic className="w-4 h-4 text-[#ff5b7a]" /> Vocal Recording Studio</div>
          <label className="block text-xs text-[#aaacb9]">Input device
            <select value={deviceId} onChange={(e) => setDeviceId(e.target.value)}
              className="w-full mt-1 rounded-lg bg-[#121319] border border-white/15 px-2 py-1.5 text-xs">
              <option value="">Default microphone</option>
              {devices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>)}
            </select>
          </label>
          <div className="flex items-center gap-3 flex-wrap">
            <label className="flex items-center gap-1.5 text-xs text-[#aaacb9]">
              <input type="checkbox" checked={monitor} onChange={(e) => setMonitor(e.target.checked)} /> Monitor (tai nghe, tránh feedback)
            </label>
          </div>
          <button type="button" onClick={recording ? stopRec : startRec}
            className={`w-full py-3 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 ${recording ? "bg-[#ff5b7a] text-white" : "bg-white/10 hover:bg-white/15"}`}>
            {recording ? <><Square className="w-4 h-4" /> Dừng & Lưu take ({recSec.toFixed(1)}s)</>
                       : <><Circle className="w-4 h-4 text-[#ff5b7a]" /> Bắt đầu ghi âm</>}
          </button>
          <p className="text-[11px] text-[#676a78]">Mỗi lần ghi tạo một take mới, lưu dạng file WAV trong project; không ghi đè take cũ.</p>
          <div className="text-[10px] font-mono text-[#8e92a4] pt-1 border-t border-white/10">
            Mic: {recorder.diagnostics().mobile ? "Mobile" : "Desktop"} ·
            HTTPS: {recorder.diagnostics().secure ? "OK" : "BLOCKED"} ·
            Engine: {recorder.diagnostics().mime} ·
            {recording ? ` level ${(recorder.getLevel() * 100).toFixed(0)}%` : " sẵn sàng"}
          </div>
        </div>

        <div className="studio-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold flex items-center gap-2"><AudioLines className="w-4 h-4 text-[#4ad295]" /> Takes & Assets</span>
            <button type="button" onClick={undo} disabled={!history.length}
              className="text-[11px] px-2 py-1 rounded bg-white/5 hover:bg-white/10 disabled:opacity-40 flex items-center gap-1">
              <Undo2 className="w-3 h-3" /> Undo
            </button>
          </div>
          <div className="max-h-48 overflow-y-auto space-y-1.5">
            {takes.map((a) => (
              <div key={a.id} className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 border text-xs ${selectedId === a.id ? "border-[#ff5b7a]/60 bg-[#ff5b7a]/10" : "border-white/10 bg-[#121319]"}`}>
                <button type="button" onClick={() => setSelectedId(a.id)} className="flex-1 text-left truncate">{a.name} <span className="text-[#676a78]">({a.duration_s}s)</span></button>
                <button type="button" onClick={() => preview(a.id)} className="p-1 text-[#4ad295]" title="Nghe thử"><Play className="w-3.5 h-3.5" /></button>
                <button type="button" onClick={() => onAddClip(a)} className="text-[10px] px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20">+ Timeline</button>
              </div>
            ))}
            {!takes.length && <div className="text-xs text-[#676a78] py-4 text-center">Chưa có take. Ghi âm hoặc import audio ở tab DAW.</div>}
          </div>
        </div>
      </div>

      <div className="lg:col-span-7 space-y-4">
        <div className="studio-card p-5 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="text-sm font-semibold flex items-center gap-2"><Wand2 className="w-4 h-4 text-[#38bdf8]" /> Smart Vocal Editor — F0 Pitch & Timing</span>
            <div className="flex items-center gap-2">
              <button type="button" onClick={analyze} disabled={!selectedId || busy}
                className="text-xs px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 disabled:opacity-40">Phân tích F0</button>
              {processed && <button type="button" onClick={() => setAbOriginal((v) => !v)}
                className="text-xs px-3 py-1.5 rounded-lg bg-[#38bdf8]/20 border border-[#38bdf8]/40 text-[#7dd3fc]">
                A/B: {abOriginal ? "Bản gốc (A)" : "Đã sửa (B)"}
              </button>}
            </div>
          </div>
          <ContourCanvas analysis={analysis} strength={strength} />
          <div className="flex items-center gap-4 text-[10px] text-[#8e92a4]">
            <span className="flex items-center gap-1"><i className="w-3 h-[2px] bg-[#ff5b7a]" /> F0 đo được</span>
            <span className="flex items-center gap-1"><i className="w-3 h-[2px] bg-[#4ad295]" /> Mục tiêu pitch</span>
            <span>YIN local CPU · không cần API</span>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-1">
            <label className="text-[11px] text-[#aaacb9]">Pitch correction {Math.round(strength * 100)}%
              <input type="range" min={0} max={1} step={0.05} value={strength} onChange={(e) => setStrength(Number(e.target.value))} className="w-full accent-[#4ad295]" />
            </label>
            <label className="text-[11px] text-[#aaacb9]">Pitch shift {pitchShift > 0 ? "+" : ""}{pitchShift.toFixed(1)} st
              <input type="range" min={-12} max={12} step={0.5} value={pitchShift} onChange={(e) => setPitchShift(Number(e.target.value))} className="w-full accent-[#38bdf8]" />
            </label>
            <label className="text-[11px] text-[#aaacb9]">Time stretch {stretch.toFixed(2)}x
              <input type="range" min={0.7} max={1.4} step={0.02} value={stretch} onChange={(e) => setStretch(Number(e.target.value))} className="w-full accent-[#f5b942]" />
            </label>
            <label className="flex items-center gap-2 text-[11px] text-[#aaacb9] pt-4">
              <input type="checkbox" checked={timingAlign} onChange={(e) => setTimingAlign(e.target.checked)} /> Timing align {project.bpm} BPM
            </label>
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            <button type="button" onClick={process} disabled={!selectedId || busy}
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#ff5b7a] to-[#ff8a5c] text-white text-xs font-semibold disabled:opacity-50 flex items-center gap-1.5">
              <Wand2 className="w-3.5 h-3.5" /> Áp dụng sửa pitch / timing (tạo bản mới)
            </button>
            {processed && <>
              <button type="button" onClick={() => preview((abOriginal ? selectedId : processed.id)!)}
                className="px-3 py-2 rounded-xl bg-white/10 text-xs flex items-center gap-1.5"><Play className="w-3.5 h-3.5" /> Nghe A/B</button>
              <button type="button" onClick={() => { onAddClip(processed); notify("Đã thêm vocal đã sửa vào timeline"); }}
                className="px-3 py-2 rounded-xl bg-[#4ad295]/20 border border-[#4ad295]/40 text-[#4ad295] text-xs flex items-center gap-1.5">
                <RotateCcw className="w-3.5 h-3.5" /> Đưa vào Timeline
              </button>
            </>}
          </div>
        </div>
      </div>
    </div>
  );
}
