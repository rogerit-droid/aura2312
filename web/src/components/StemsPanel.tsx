import { useEffect, useRef, useState } from "react";
import { Download, Layers, Play, Scissors, X } from "lucide-react";
import { api } from "../api";
import { player } from "../audio";
import type { Asset, Catalog, Job, Project, TranscriptionResult } from "../types";

export function StemsPanel({ project, catalog, onAssetAdded, onAddStems, onTranscription, notify }: {
  project: Project;
  catalog: Catalog;
  onAssetAdded: (asset: Asset) => void;
  onAddStems: (assets: Asset[]) => void;
  onTranscription: (result: TranscriptionResult) => void;
  notify: (msg: string) => void;
}) {
  const [sourceId, setSourceId] = useState<string>("");
  const [engine, setEngine] = useState("dsp_hpss");
  const [modelId, setModelId] = useState("htdemucs");
  const [jobs, setJobs] = useState<Job[]>([]);
  const [activeJob, setActiveJob] = useState<string | null>(null);
  const [resultStems, setResultStems] = useState<Asset[]>([]);
  const [busy, setBusy] = useState(false);
  const [models, setModels] = useState(catalog.models);
  const fileRef = useRef<HTMLInputElement>(null);
  const addedRef = useRef<Set<string>>(new Set());

  useEffect(() => { api.jobs().then((r) => setJobs(r.jobs)).catch(() => {}); }, []);
  useEffect(() => { api.models().then((r) => setModels(r.models)).catch(() => {}); }, []);

  const assets = (project.assets || []).filter((a) => a.kind !== "vocal_processed");
  useEffect(() => { if (!sourceId && assets.length) setSourceId(assets[0].id); }, [assets.length]);

  const poll = (jid: string) => {
    const iv = window.setInterval(async () => {
      try {
        const job = await api.job(jid);
        setJobs((prev) => [job, ...prev.filter((j) => j.id !== jid)]);
        if (job.status === "done" && job.result?.stems) {
          clearInterval(iv); setActiveJob(null); setBusy(false);
          const list = Object.entries(job.result.stems as Record<string, Asset>).map(([k, v]) =>
            ({ ...v, name: `${k} — ${v.name}` }));
          setResultStems(list);
          list.forEach((a) => { if (!addedRef.current.has(a.id)) { addedRef.current.add(a.id); onAssetAdded(a); } });
          notify(`Tách ${Object.keys(job.result.stems).length} stem xong (${job.result.engine})`);
        } else if (job.status === "error" || job.status === "cancelled") {
          clearInterval(iv); setActiveJob(null); setBusy(false);
          notify(job.error || job.message);
        }
      } catch { clearInterval(iv); setActiveJob(null); setBusy(false); }
    }, 900);
  };

  const separate = async () => {
    if (!sourceId) { notify("Chọn audio nguồn trước"); return; }
    setBusy(true); setResultStems([]);
    try {
      const r = await api.separateStems(project.id, sourceId, engine, modelId);
      setActiveJob(r.job_id);
      poll(r.job_id);
    } catch (e) { setBusy(false); notify((e as Error).message); }
  };

  const uploadAndSeparate = async (file: File) => {
    setBusy(true); setResultStems([]);
    try {
      const r = await api.uploadAndSeparate(project.id, file, file.name, engine);
      setActiveJob(r.job_id);
      poll(r.job_id);
    } catch (e) { setBusy(false); notify((e as Error).message); }
  };

  const transcribe = async () => {
    if (!sourceId) return;
    setBusy(true);
    try {
      const r = await api.transcribeAsset(project.id, sourceId, project.bpm, project.beats_per_bar);
      onTranscription(r);
      notify(`Đã chuyển audio sang ${r.notes.length} nốt MIDI (beat grid ${r.bpm} BPM)`);
    } catch (e) { notify((e as Error).message); } finally { setBusy(false); }
  };

  const downloadModel = async (id: string) => {
    try {
      const r = await api.downloadModel(id);
      setActiveJob(r.job_id);
      notify("Đang tải model... xem tiến độ bên dưới");
      const iv = window.setInterval(async () => {
        const job = await api.job(r.job_id);
        setJobs((prev) => [job, ...prev.filter((j) => j.id !== r.job_id)]);
        if (["done", "error", "cancelled"].includes(job.status)) {
          clearInterval(iv); setActiveJob(null);
          const m = await api.models(); setModels(m.models);
          notify(job.status === "done" ? `Đã tải xong ${id}` : job.error || job.message);
        }
      }, 1000);
    } catch (e) { notify((e as Error).message); }
  };

  const curJob = jobs.find((j) => j.id === activeJob);
  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      <div className="lg:col-span-6 space-y-4">
        <div className="studio-card p-5 space-y-3">
          <div className="text-sm font-semibold flex items-center gap-2"><Layers className="w-4 h-4 text-[#38bdf8]" /> Stem Separation &Transcribe</div>
          <label className="block text-xs text-[#aaacb9]">Audio nguồn trong project
            <select value={sourceId} onChange={(e) => setSourceId(e.target.value)}
              className="w-full mt-1 rounded-lg bg-[#121319] border border-white/15 px-2 py-1.5 text-xs">
              {assets.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.duration_s}s)</option>)}
            </select>
          </label>
          <div className="flex gap-2">
            <button type="button" onClick={() => fileRef.current?.click()}
              className="px-3 py-2 rounded-lg bg-white/10 text-xs hover:bg-white/15">Chọn file MP3/WAV...</button>
            <input ref={fileRef} type="file" accept="audio/*" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadAndSeparate(f); }} />
          </div>
          <label className="block text-xs text-[#aaacb9]">Engine tách stem
            <select value={engine} onChange={(e) => setEngine(e.target.value)}
              className="w-full mt-1 rounded-lg bg-[#121319] border border-white/15 px-2 py-1.5 text-xs">
              <option value="dsp_hpss">Built-in Fast DSP (HPSS + spectral masks, miễn phí, chạy ngay)</option>
              <option value="demucs">Demucs v4 AI (cần torch + demucs + model đã tải)</option>
            </select>
          </label>
          {engine === "demucs" && <label className="block text-xs text-[#aaacb9]">Model Demucs
            <select value={modelId} onChange={(e) => setModelId(e.target.value)}
              className="w-full mt-1 rounded-lg bg-[#121319] border border-white/15 px-2 py-1.5 text-xs">
              {models.filter((m) => m.id !== "dsp_hpss").map((m) =>
                <option key={m.id} value={m.id}>{m.name} ({m.status})</option>)}
            </select>
          </label>}
          <div className="flex gap-2 flex-wrap">
            <button type="button" onClick={separate} disabled={busy || !sourceId}
              className="flex-1 py-2.5 rounded-xl bg-gradient-to-r from-[#ff5b7a] to-[#ff8a5c] text-white text-xs font-semibold disabled:opacity-50">
              {busy ? "Đang xử lý..." : "Tách 4 Stem"}
            </button>
            <button type="button" onClick={transcribe} disabled={busy || !sourceId}
              className="px-3 py-2.5 rounded-xl bg-white/10 text-xs hover:bg-white/15 flex items-center gap-1">
              <Scissors className="w-3.5 h-3.5" /> Audio → MIDI
            </button>
          </div>
          {curJob && (
            <div className="rounded-lg bg-[#121319] border border-white/10 p-3 space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span>{curJob.message}</span>
                <span className="font-mono">{curJob.progress}%</span>
              </div>
              <div className="h-1.5 rounded bg-white/10 overflow-hidden">
                <div className="h-full bg-[#4ad295] transition-all" style={{ width: `${curJob.progress}%` }} />
              </div>
              {["queued", "running"].includes(curJob.status) &&
                <button type="button" onClick={() => api.cancelJob(curJob.id)}
                  className="text-[10px] text-[#ff9aac] flex items-center gap-1"><X className="w-3 h-3" /> Hủy tác vụ</button>}
            </div>
          )}
          {resultStems.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="text-[11px] text-[#4ad295]">Kết quả stem (file WAV thật trong project):</div>
              {resultStems.map((a) => (
                <div key={a.id} className="flex items-center gap-2 rounded-lg bg-[#121319] border border-white/10 px-2.5 py-1.5 text-xs">
                  <span className="flex-1 truncate">{a.name}</span>
                  <button type="button" onClick={() => player.previewAsset(project.id, a.id)} className="text-[#4ad295]"><Play className="w-3.5 h-3.5" /></button>
                  <a href={api.assetUrl(project.id, a.id)} download={`${a.name}.wav`} className="text-[#38bdf8]"><Download className="w-3.5 h-3.5" /></a>
                </div>
              ))}
              <button type="button" onClick={() => { onAddStems(resultStems); notify("Đã thêm các stem vào timeline"); }}
                className="w-full py-2 rounded-lg bg-[#4ad295]/15 border border-[#4ad295]/40 text-[#4ad295] text-xs">
                + Đưa tất cả stem vào Timeline
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="lg:col-span-6 space-y-4">
        <div className="studio-card p-5 space-y-3">
          <div className="text-sm font-semibold">Model Manager (Open Source · MIT / Apache-2.0)</div>
          <div className="text-[11px] text-[#8e92a4]">
            Runtime: {catalog.hardware.device === "cuda" ? `CUDA (${catalog.hardware.gpu_name})` : "CPU"} ·
            torch: {catalog.packages.torch ? "installed" : "not installed"} ·
            demucs: {catalog.packages.demucs ? "installed" : "not installed"} ·
            ffmpeg: {catalog.hardware.ffmpeg ? "yes" : "no"}
          </div>
          <div className="text-[11px] text-[#676a78]">
            Để dùng Demucs AI: <code className="text-[#7dd3fc]">pip install torch demucs</code> rồi tải checkpoint bên dưới (có kiểm tra SHA256 từ Hugging Face, hỗ trợ hủy tải).
          </div>
          <div className="space-y-2">
            {models.map((m) => (
              <div key={m.id} className="rounded-lg bg-[#121319] border border-white/10 p-3 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">{m.name}</span>
                  <span className={`text-[10px] px-2 py-0.5 rounded ${m.status === "ready" ? "bg-[#4ad295]/20 text-[#4ad295]" : "bg-white/10 text-[#aaacb9]"}`}>{m.status}</span>
                </div>
                <div className="text-[10px] text-[#8e92a4]">{m.license} · ~{m.approx_size_mb} MB · {m.stems.join(", ")}</div>
                <div className="text-[10px] text-[#676a78]">{m.description}</div>
                {m.sha256 && <div className="text-[9px] font-mono text-[#4ad295] truncate">SHA256: {m.sha256}</div>}
                {!m.downloaded && m.id !== "dsp_hpss" &&
                  <button type="button" onClick={() => downloadModel(m.id)}
                    className="mt-1 px-2.5 py-1 rounded bg-white/10 hover:bg-white/15 text-[10px]">Tải model</button>}
              </div>
            ))}
          </div>
          {jobs.length > 0 && <div className="pt-2 space-y-1">
            <div className="text-[11px] text-[#aaacb9]">Lịch sử tác vụ</div>
            {jobs.slice(0, 5).map((j) => <div key={j.id} className="text-[10px] font-mono text-[#676a78]">
              {j.label} — {j.status} {j.progress}%
            </div>)}
          </div>}
        </div>
      </div>
    </div>
  );
}
