import { useState } from "react";
import { CheckCircle2, Download, FolderOpen, Plus, RotateCcw, Save, Trash2, FileMusic, RefreshCw } from "lucide-react";
import { api, downloadBlob, isLocalMode } from "../api";
import type { AudioMetrics, Project, ProjectSummary } from "../types";

export function ProjectsPanel({ project, projects, onLoad, onRefresh, notify }: {
  project: Project;
  projects: ProjectSummary[];
  onLoad: (id: string, recover?: boolean) => void;
  onRefresh: () => void;
  notify: (msg: string) => void;
}) {
  const [name, setName] = useState(project.name);
  const [fmt, setFmt] = useState("wav");
  const [busy, setBusy] = useState(false);
  const [lastMetrics, setLastMetrics] = useState<AudioMetrics | null>(null);

  const create = async () => {
    try {
      const p = await api.createProject(name || "New Session");
      notify("Đã tạo project mới");
      onLoad(p.id);
      onRefresh();
    } catch (e) { notify((e as Error).message); }
  };

  const saveNow = async () => {
    try {
      await api.saveProject(project.id, project);
      notify("Đã lưu manifest project");
      onRefresh();
    } catch (e) { notify((e as Error).message); }
  };

  const exportFile = async () => {
    if (!project.clips.length && !(project.notes || []).length) {
      notify("Chưa có clip hoặc nốt nào để export"); return;
    }
    setBusy(true); setLastMetrics(null);
    try {
      const r = await api.render(project.id, project, fmt, name || "AuraSonic_Mix");
      downloadBlob(r.blob, r.filename);
      setLastMetrics(r.metrics);
      notify(`Đã export ${r.filename} (${(r.blob.size / 1024).toFixed(0)} KB)`);
    } catch (e) { notify((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      <div className="lg:col-span-6 space-y-4">
        <div className="studio-card p-5 space-y-3">
          <div className="text-sm font-semibold flex items-center gap-2"><FolderOpen className="w-4 h-4 text-[#f5b942]" /> Local Projects (Manifest JSON + WAV Assets)</div>
          <div className="flex gap-2">
            <input value={name} onChange={(e) => setName(e.target.value)}
              className="flex-1 rounded-lg bg-[#121319] border border-white/15 px-3 py-2 text-xs" placeholder="Tên project / file xuất" />
            <button type="button" onClick={create} className="px-3 py-2 rounded-lg bg-white/10 text-xs flex items-center gap-1"><Plus className="w-3.5 h-3.5" /> Mới</button>
            <button type="button" onClick={saveNow} className="px-3 py-2 rounded-lg bg-white/10 text-xs flex items-center gap-1"><Save className="w-3.5 h-3.5" /> Lưu</button>
          </div>
          <div className="flex gap-2 flex-wrap pt-1">
            <button type="button" onClick={async () => {
              try {
                const blob = await api.exportSyncBundle(project);
                downloadBlob(blob, `${(project.name || "AuraSonic").replace(/[^\p{L}\p{N} _-]/gu, "_")}.aurasonic.json`);
                notify("Đã xuất gói đồng bộ (.aurasonic.json) — gửi file này sang thiết bị khác");
              } catch (e) { notify((e as Error).message); }
            }} className="px-3 py-2 rounded-lg bg-[#38bdf8]/15 border border-[#38bdf8]/30 text-[#7dd3fc] text-xs flex items-center gap-1.5">
              <RefreshCw className="w-3.5 h-3.5" /> Xuất đồng bộ
            </button>
            <label className="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs cursor-pointer flex items-center gap-1.5">
              <RefreshCw className="w-3.5 h-3.5 rotate-180" /> Nhập đồng bộ
              <input type="file" accept=".json,.aurasonic.json" className="hidden" onChange={(e) => {
                const f = e.target.files?.[0]; e.target.value = "";
                if (!f) return;
                void api.importSyncBundle(f).then(async (p) => {
                  onRefresh();
                  onLoad(p.id);
                  notify(`Đã nhập project "${p.name}" kèm toàn bộ audio`);
                }).catch((err) => notify(err.message));
              }} />
            </label>
          </div>
          <div className="text-[10px] text-[#676a78]">Gói đồng bộ gồm manifest + toàn bộ file WAV, chuyển qua AirDrop/Drive/USB giữa điện thoại & máy tính — không cần đăng nhập.</div>
          <div className="max-h-80 overflow-y-auto space-y-1.5">
            {projects.map((p) => (
              <div key={p.id} className={`rounded-lg border px-3 py-2 flex items-center gap-2 text-xs ${p.id === project.id ? "border-[#ff5b7a]/60 bg-[#ff5b7a]/10" : "border-white/10 bg-[#121319]"}`}>
                <button type="button" onClick={() => { setName(p.name); onLoad(p.id); }} className="flex-1 text-left">
                  <div className="font-semibold">{p.name}</div>
                  <div className="text-[10px] text-[#676a78]">{p.clips} clips · {p.duration_s}s · {p.updated_at?.slice(0, 16).replace("T", " ")}</div>
                </button>
                {p.has_autosave && <button type="button" title="Khôi phục autosave"
                  onClick={() => onLoad(p.id, true)} className="text-[#f5b942] p-1"><RotateCcw className="w-3.5 h-3.5" /></button>}
                <button type="button" title="Xóa project" onClick={async () => {
                  if (!confirm(`Xóa project "${p.name}"?`)) return;
                  await api.deleteProject(p.id); notify("Đã xóa project"); onRefresh();
                }} className="text-[#ff9aac] p-1"><Trash2 className="w-3.5 h-3.5" /></button>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="lg:col-span-6 space-y-4">
        <div className="studio-card p-5 space-y-3">
          <div className="text-sm font-semibold flex items-center gap-2"><Download className="w-4 h-4 text-[#4ad295]" /> Offline Mix / Master Export</div>
          <div className="text-xs text-[#8e92a4]">
            Render toàn bộ timeline bằng DSP backend: track gain/pan/EQ/reverb/delay, master EQ/compressor, normalize -14 LUFS, safe limiter -1 dBTP.
          </div>
          <div className="flex gap-2 items-center flex-wrap">
            <select value={fmt} onChange={(e) => setFmt(e.target.value)}
              className="rounded-lg bg-[#121319] border border-white/15 px-3 py-2 text-xs">
              {(isLocalMode() ? ["wav"] : ["wav", "mp3", "flac", "ogg", "m4a"]).map((f) => <option key={f} value={f}>.{f.toUpperCase()}</option>)}
            </select>
            <button type="button" onClick={exportFile} disabled={busy}
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#4ad295] to-[#38bdf8] text-black font-semibold text-xs disabled:opacity-50">
              {busy ? "Đang render & kiểm tra..." : "Render & Download"}
            </button>
            <button type="button" onClick={async () => {
              try {
                const r = await api.exportMidi(project.id, project, name || "AuraSonic_Score");
                downloadBlob(r.blob, r.filename);
                notify(`Đã export ${r.filename}`);
              } catch (e) { notify((e as Error).message); }
            }} className="px-3 py-2 rounded-xl bg-white/10 text-xs flex items-center gap-1.5">
              <FileMusic className="w-3.5 h-3.5" /> Export MIDI (.mid)
            </button>
          </div>
          {isLocalMode() && <div className="text-[10px] text-[#8e92a4]">Chế độ trình duyệt xuất .WAV + .MIDI trực tiếp, lưu project trên máy bạn (IndexedDB).</div>}
          {lastMetrics && (
            <div className="rounded-lg bg-[#121319] border border-[#4ad295]/40 p-3 text-xs space-y-1">
              <div className="flex items-center gap-1.5 text-[#4ad295] font-semibold"><CheckCircle2 className="w-4 h-4" /> Kiểm chứng file âm thanh</div>
              <div className="grid grid-cols-2 gap-1 font-mono text-[11px] text-[#aaacb9]">
                <span>Duration: <b className="text-white">{lastMetrics.duration_s}s</b></span>
                <span>Sample rate: <b className="text-white">{lastMetrics.sample_rate} Hz</b></span>
                <span>Peak: <b className={lastMetrics.peak_dbfs > -0.5 ? "text-[#ff5b7a]" : "text-white"}>{lastMetrics.peak_dbfs} dBFS</b></span>
                <span>True peak: <b className="text-white">{lastMetrics.true_peak_db} dBTP</b></span>
                <span>LUFS~: <b className="text-white">{lastMetrics.lufs_est}</b></span>
                <span>Clipped: <b className="text-white">{lastMetrics.clipped_samples}</b></span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
