import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookOpen, FolderKanban, Globe, Layers, Mic,
  Music, Pause, Play, Square, Upload, Volume2, Piano, Circle, RefreshCw,
} from "lucide-react";
import { api, downloadBlob, isLocalMode, setLocalMode } from "./api";
import { analyzeAudioBuffer } from "./analyze";
import { getAssetBlob } from "./localStore";
import { player, recorder } from "./audio";
import { Mixer } from "./components/Mixer";
import { PianoRoll } from "./components/PianoRoll";
import { ProjectsPanel } from "./components/ProjectsPanel";
import { StemsPanel } from "./components/StemsPanel";
import { Timeline } from "./components/Timeline";
import { VocalPanel } from "./components/VocalPanel";
import { MusicToolsPanel } from "./components/MusicToolsPanel";
import { ScorePanel } from "./components/ScorePanel";
import { SpectrumAnalyzer } from "./components/SpectrumAnalyzer";
import { StemMixer } from "./components/StemMixer";
import type { Asset, Catalog, Clip, MasterConfig, Project, ProjectSummary, WorkspaceInfo } from "./types";

type TabId = "daw" | "instruments" | "score" | "vocal" | "stems" | "projects";
const TABS: { id: TabId; label: string; icon: typeof Music }[] = [
  { id: "daw", label: "DAW Studio", icon: Music },
  { id: "instruments", label: "Nhạc cụ", icon: Piano },
  { id: "score", label: "Bản nhạc / Hợp âm", icon: BookOpen },
  { id: "vocal", label: "Vocal Studio", icon: Mic },
  { id: "stems", label: "Stems & AI", icon: Layers },
  { id: "projects", label: "Projects / Export", icon: FolderKanban },
];

function emptyProject(): Project {
  return {
    id: "", name: "My Session", bpm: 120, beats_per_bar: 4, musical_key: "C",
    created_at: "", updated_at: "", notes: [],
    tracks: [
      { id: "t1", name: "Vocals", color: "#ff5b7a", volume: 0.9, pan: 0, mute: false, solo: false, eq_low: 0, eq_high: 1, reverb: 0.12, delay: 0 },
      { id: "t2", name: "Drums", color: "#38bdf8", volume: 0.85, pan: 0, mute: false, solo: false, eq_low: 0, eq_high: 0, reverb: 0, delay: 0 },
      { id: "t3", name: "Bass", color: "#4ad295", volume: 0.85, pan: 0, mute: false, solo: false, eq_low: 1, eq_high: -1, reverb: 0, delay: 0 },
      { id: "t4", name: "Instruments", color: "#f5b942", volume: 0.8, pan: 0, mute: false, solo: false, eq_low: 0, eq_high: 0, reverb: 0.15, delay: 0.04 },
    ],
    clips: [],
    master: { volume: 0.9, eq_low: 0, eq_mid: 0, eq_high: 0, compression: 0.25, reverb: 0.05,
              normalize: true, target_lufs: -14, ceiling_db: -1 },
    assets: [],
  };
}

export function App() {
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<Project>(emptyProject);
  const [tab, setTab] = useState<TabId>("daw");
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(80);
  const [selectedClip, setSelectedClip] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "dirty">("saved");
  const [lang, setLang] = useState<"vi" | "en">("vi");
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const recTimer = useRef<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dirtyRef = useRef(false);
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4200);
  }, []);

  const refreshProjects = useCallback(async () => {
    const r = await api.listProjects();
    setProjects(r.projects);
  }, []);

  const loadProject = useCallback(async (id: string, recover = false) => {
    const p = await api.loadProject(id, recover);
    setProject(p);
    setPosition(0); player.stop(); setPlaying(false); setSelectedClip(null);
    localStorage.setItem("aurasonic_last_project", id);
    setSaveState("saved");
    dirtyRef.current = false;
    return p;
  }, []);

  const boot = useCallback(async () => {
    setBooting(true); setBootError(null);
    try {
      const ws = await api.workspace();
      setWorkspace(ws); setCatalog(ws.catalog); setProjects(ws.projects);
      const last = localStorage.getItem("aurasonic_last_project");
      if (ws.projects.some((p) => p.id === last)) {
        await loadProject(last!);
      } else if (ws.projects.length) {
        await loadProject(ws.projects[0].id);
      } else {
        const p = await api.createProject("My First Session");
        await refreshProjects();
        await loadProject(p.id);
      }
    } catch (e) {
      // Backend unavailable (e.g. static Vercel): switch to full browser-local mode.
      setLocalMode(true);
      const list = await api.listProjects().catch(() => ({ projects: [] }));
      setProjects(list.projects);
      const last = localStorage.getItem("aurasonic_last_project");
      const chosen = list.projects.find((p) => p.id === last) || list.projects[0];
      if (chosen) {
        await loadProject(chosen.id);
      } else {
        const p = await api.createProject("My Local Session");
        await refreshProjects();
        await loadProject(p.id);
      }
      setCatalog({
        mode: "public-free", engines: [], models: [], packages: {}, formats: ["wav"],
        features: ["multitrack", "import", "record", "instruments", "piano_roll", "export_wav_midi"],
        hardware: { device: "browser", gpu_name: null, ffmpeg: false },
      } as Catalog);
      setWorkspace({ workspace_id: "local-browser", guest_mode: true, login_required: false, projects: list.projects, jobs: [], catalog: {} as any } as any);
      setBootError("Chế độ lưu trên trình duyệt (IndexedDB): import MP3/WAV, thu âm, nhạc cụ, xuất WAV/MIDI đều dùng được. Để tách stem AI & xuất MP3 có backend: chạy python run.py.");
    } finally {
      setBooting(false);
    }
  }, [loadProject, refreshProjects]);

  useEffect(() => { void boot(); }, [boot]);

  // transport position animation
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => { setPosition(player.getPosition()); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  // autosave debounce
  useEffect(() => {
    if (!project.id || !dirtyRef.current) return;
    setSaveState("dirty");
    const t = window.setTimeout(async () => {
      if (!dirtyRef.current) return;
      setSaveState("saving");
      try {
        await api.saveProject(project.id, project, true);
        dirtyRef.current = false; setSaveState("saved");
      } catch { setSaveState("dirty"); }
    }, 1400);
    return () => clearTimeout(t);
  }, [project]);

  const update = useCallback((fn: (p: Project) => Project) => {
    dirtyRef.current = true;
    setProject((prev) => fn(prev));
  }, []);

  const togglePlay = async () => {
    if (playing) { player.pause(); setPlaying(false); return; }
    try { await player.play(project, position); setPlaying(true); }
    catch (e) { notify((e as Error).message); }
  };
  const stop = () => { player.stop(); setPlaying(false); setPosition(0); };
  const seek = (t: number) => { setPosition(t); player.seek(project, t); };

  const quickRecord = async () => {
    if (recording) {
      try {
        const blob = await recorder.stop();
        if (recTimer.current) clearInterval(recTimer.current);
        setRecording(false);
        const ext = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
        const { asset } = await api.uploadAsset(project.id, blob, `take_${Date.now()}.${ext}`, "take");
        addAssetAndClip(asset);
        notify(`Đã lưu take ghi âm: ${asset.duration_s.toFixed(2)}s`);
      } catch (e) { notify(`Lỗi lưu bản ghi: ${(e as Error).message}`); }
      return;
    }
    const diag = recorder.diagnostics();
    if (!diag.hasGetUserMedia) {
      notify("Mic cần HTTPS hoặc localhost. Trên điện thoại hãy mở link https://... (không dùng http://192.168...)");
      return;
    }
    try {
      await recorder.requestPermission();
      await recorder.start(undefined, false, player.ensure());
      setRecording(true); setRecSec(0);
      recTimer.current = window.setInterval(() => setRecSec((s) => s + 0.1), 100);
      notify(`Đang ghi âm (${recorder.getMode()})... bấm Dừng để lưu take`);
    } catch (e) { notify((e as Error).message); }
  };

  const addAssetAndClip = (asset: Asset, trackId?: string) => {
    update((p) => {
      const tid = trackId || p.tracks[0]?.id || "t1";
      const start = Math.max(0, ...p.clips.filter((c) => c.track_id === tid)
        .map((c) => c.start + c.duration), 0);
      const clip: Clip = {
        id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        track_id: tid, asset_id: asset.id, start, offset: 0,
        duration: Math.max(0.05, asset.duration_s || 0), gain: 1, fade_in: 0.02, fade_out: 0.05,
        name: asset.name,
      };
      const assets = [...(p.assets || []).filter((a) => a.id !== asset.id), asset];
      return { ...p, assets, clips: [...p.clips, clip] };
    });
    if (project.id) player.invalidate(project.id, asset.id);
  };

  const importFiles = async (files: FileList | File[]) => {
    if (!project.id) { notify("Project chưa sẵn sàng, thử lại sau vài giây"); return; }
    const list = Array.from(files);
    if (!list.length) return;
    for (const file of list) {
      try {
        notify(`Đang import ${file.name}...`);
        const { asset } = await api.uploadAsset(project.id, file, file.name, "audio");
        addAssetAndClip(asset);
        notify(`Đã import ${file.name} (${asset.duration_s.toFixed(2)}s)`);
      } catch (e) {
        console.error("import failed", file.name, e);
        notify(`Lỗi import ${file.name}: ${(e as Error).message}`);
      }
    }
  };

  const updateClip = (id: string, patch: Partial<Clip>) =>
    update((p) => ({ ...p, clips: p.clips.map((c) => c.id === id ? { ...c, ...patch } : c) }));

  const splitAtPlayhead = () => {
    if (!selectedClip) return;
    const c = project.clips.find((x) => x.id === selectedClip);
    if (!c || position <= c.start + 0.05 || position >= c.start + c.duration - 0.05) {
      notify("Đặt playhead vào giữa clip cần cắt"); return;
    }
    const left = { ...c, duration: position - c.start };
    const right: Clip = { ...c, id: `c_${Date.now()}_split`, start: position,
      offset: c.offset + (position - c.start), duration: c.start + c.duration - position };
    update((p) => ({ ...p, clips: p.clips.flatMap((x) => x.id === c.id ? [left, right] : [x]) }));
    setSelectedClip(right.id);
    notify("Đã cắt clip tại playhead");
  };

  const loadSongFile = async (file: File) => {
    if (!project.id) { notify("Project chưa sẵn sàng"); return; }
    notify(`Đang nạp & phân tích "${file.name}"...`);
    const { asset } = await api.uploadAsset(project.id, file, file.name, "audio");
    addAssetAndClip(asset);
    // Analyze decoded audio in browser (works in both backend and local modes)
    let analysis = null;
    try {
      let blob: Blob | null = null;
      if (isLocalMode()) blob = await getAssetBlob(asset.id);
      else {
        const r = await fetch(api.assetUrl(project.id, asset.id), { credentials: "include" });
        if (r.ok) blob = await r.blob();
      }
      if (blob) {
        const encoded = await blob.arrayBuffer();
        const buffer = await player.ensure().decodeAudioData(encoded.slice(0));
        analysis = analyzeAudioBuffer(buffer, project.beats_per_bar);
      }
    } catch { /* analysis optional */ }
    update((p) => ({
      ...p,
      name: file.name.replace(/\.[^.]+$/, "").slice(0, 100),
      bpm: analysis?.bpm || p.bpm,
      musical_key: analysis?.musical_key || p.musical_key,
      chords: analysis?.chords || p.chords || [],
      notes: analysis ? [...(p.notes || []).filter((n) => !n.id.startsWith("an_")), ...analysis.notes] : p.notes,
    }));
    notify(analysis
      ? `Đã nạp "${file.name}" (${asset.duration_s.toFixed(1)}s) · ${analysis.bpm} BPM · ${analysis.chords.length} hợp âm ước lượng (${analysis.engine})`
      : `Đã nạp "${file.name}" (${asset.duration_s.toFixed(1)}s) vào timeline`);
  };

  const addTrack = () => {
    const colors = ["#a78bfa", "#f472b6", "#60a5fa", "#34d399", "#fbbf24"];
    update((p) => ({ ...p, tracks: [...p.tracks, {
      id: `t_${Date.now().toString(36)}`, name: `Track ${p.tracks.length + 1}`,
      color: colors[p.tracks.length % colors.length], volume: 0.85, pan: 0,
      mute: false, solo: false, eq_low: 0, eq_high: 0, reverb: 0, delay: 0,
    }] }));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (["INPUT", "SELECT", "TEXTAREA"].includes((e.target as HTMLElement)?.tagName)) return;
      if (e.code === "Space") { e.preventDefault(); void togglePlay(); }
      if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        api.saveProject(project.id, project).then(() => { dirtyRef.current = false; setSaveState("saved"); notify("Đã lưu project"); refreshProjects(); });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (booting) return <div className="min-h-screen flex items-center justify-center text-sm text-[#aaacb9]">Đang khởi động AuraSonic Studio...</div>;

  return (
    <div className="min-h-screen flex flex-col" onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); if (e.dataTransfer.files.length) void importFiles(e.dataTransfer.files); }}>
      <header className="sticky top-0 z-40 bg-[#0b0c10]/90 backdrop-blur border-b border-white/10 px-4 py-2.5">
        <div className="max-w-[1600px] mx-auto flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-[#ff5b7a] to-[#ff8a5c] flex items-center justify-center text-white font-bold">A</div>
            <div>
              <div className="text-sm font-bold tracking-tight">AuraSonic Studio</div>
              <div className="text-[10px] text-[#676a78]">Free Public Workstation · No login · No tokens</div>
            </div>
          </div>

          <nav className="flex items-center gap-1 bg-[#121319] p-1 rounded-xl border border-white/10">
            {TABS.map((t) => <button key={t.id} type="button" onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5 transition-colors ${tab === t.id ? "bg-[#ff5b7a] text-white font-semibold" : "text-[#aaacb9] hover:text-white"}`}>
              <t.icon className="w-3.5 h-3.5" /> <span className="hidden sm:inline">{t.label}</span>
            </button>)}
          </nav>

          <div className="flex items-center gap-2">
            <button type="button" onClick={() => fileRef.current?.click()}
              className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs flex items-center gap-1.5">
              <Upload className="w-3.5 h-3.5" /> Import Audio
            </button>
            <input ref={fileRef} type="file" accept="audio/*" multiple className="hidden"
              onChange={(e) => { if (e.target.files?.length) void importFiles(e.target.files); e.target.value = ""; }} />
            <button type="button" onClick={async () => {
              try {
                const blob = await api.exportSyncBundle(project);
                downloadBlob(blob, `${(project.name || "AuraSonic").replace(/[^\p{L}\p{N} _-]/gu, "_")}.aurasonic.json`);
                notify("Đã xuất gói đồng bộ — chuyển file này sang điện thoại/máy tính khác để mở tiếp");
              } catch (e) { notify((e as Error).message); }
            }} className="px-2.5 py-1.5 rounded-lg bg-[#38bdf8]/15 border border-[#38bdf8]/30 text-[#7dd3fc] text-xs hidden md:flex items-center gap-1"
              title="Xuất toàn bộ project + audio để đồng bộ sang thiết bị khác">
              <RefreshCw className="w-3.5 h-3.5" /> Xuất đồng bộ
            </button>
            <label className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-xs cursor-pointer hidden md:flex items-center gap-1"
              title="Mở gói đồng bộ từ thiết bị khác">
              <RefreshCw className="w-3.5 h-3.5 rotate-180" /> Nhập đồng bộ
              <input type="file" accept=".json,.aurasonic.json" className="hidden" onChange={(e) => {
                const f = e.target.files?.[0]; e.target.value = "";
                if (!f) return;
                void api.importSyncBundle(f).then(async (p) => {
                  await refreshProjects();
                  await loadProject(p.id);
                  notify(`Đã đồng bộ project "${p.name}" sang thiết bị này`);
                }).catch((err) => notify(err.message));
              }} />
            </label>
            <div className="px-2.5 py-1.5 rounded-lg bg-[#181922] border border-white/10 text-[10px] font-mono text-[#4ad295]">
              {saveState === "saved" ? "● Autosaved" : saveState === "saving" ? "◌ Saving..." : "○ Unsaved"}
            </div>
            <select value={lang} onChange={(e) => setLang(e.target.value as "vi" | "en")}
              className="bg-[#121319] border border-white/15 rounded-lg px-2 py-1.5 text-xs" aria-label="Language">
              <option value="vi">VI</option><option value="en">EN</option>
            </select>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1600px] w-full mx-auto p-4 space-y-4">
        {bootError && (
          <div className="studio-card px-4 py-3 text-xs border border-[#4ad295]/30 bg-[#4ad295]/10 text-[#a7f3d0]">
            {isLocalMode() ? "● Chế độ Local Browser (IndexedDB): " : "● Chế độ Demo: "}{bootError}
          </div>
        )}
        {!recorder.diagnostics().secure && (
          <div className="studio-card px-4 py-2 text-[11px] border border-[#ff5b7a]/30 bg-[#ff5b7a]/10 text-[#ff9aac]">
            ⚠ Trang đang mở qua HTTP không bảo mật (LAN) — trình duyệt sẽ chặn microphone. Hãy mở link HTTPS (Vercel) hoặc <span className="font-mono">http://localhost:8222</span>.
          </div>
        )}
        {/* Transport */}
        <div className="studio-card px-4 py-3 flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-1.5">
            <button type="button" onClick={togglePlay}
              className="w-9 h-9 rounded-lg bg-[#ff5b7a] hover:bg-[#ff748e] text-white flex items-center justify-center">
              {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            </button>
            <button type="button" onClick={stop} className="w-9 h-9 rounded-lg bg-white/10 hover:bg-white/15 flex items-center justify-center" title="Stop">
              <Square className="w-3.5 h-3.5" />
            </button>
            <button type="button" onClick={() => void quickRecord()}
              className={`px-3 h-9 rounded-lg text-xs flex items-center gap-1.5 ${recording ? "bg-[#ff5b7a] text-white animate-pulse" : "bg-white/10 hover:bg-white/15"}`}
              title="Ghi âm microphone (điện thoại / máy tính)">
              {recording ? <><Square className="w-3.5 h-3.5" /> Dừng ({recSec.toFixed(1)}s)
                <span className="w-6 h-1.5 rounded bg-black/40 overflow-hidden"><span className="block h-full bg-white" style={{ width: `${Math.min(100, recorder.getLevel() * 300)}%` }} /></span>
              </> : <><Circle className="w-3.5 h-3.5 text-[#ff5b7a]" /> Ghi âm</>}
            </button>
          </div>
          <div className="font-mono text-lg text-white tabular-nums w-24">
            {String(Math.floor(position / 60)).padStart(2, "0")}:{String(Math.floor(position % 60)).padStart(2, "0")}<span className="text-[#ff5b7a]">.{Math.floor((position % 1) * 10)}</span>
          </div>
          <div className="h-7 w-[1px] bg-white/10" />
          <label className="text-xs text-[#aaacb9] flex items-center gap-1.5">BPM
            <input type="number" min={40} max={240} value={project.bpm}
              onChange={(e) => update((p) => ({ ...p, bpm: Math.max(40, Math.min(240, Number(e.target.value) || 120)) }))}
              className="w-16 rounded bg-[#121319] border border-white/15 px-2 py-1 font-mono text-xs" />
          </label>
          <label className="text-xs text-[#aaacb9] flex items-center gap-1.5">Beats/bar
            <select value={project.beats_per_bar} onChange={(e) => update((p) => ({ ...p, beats_per_bar: Number(e.target.value) }))}
              className="rounded bg-[#121319] border border-white/15 px-2 py-1 text-xs">
              {[3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n}/4</option>)}
            </select>
          </label>
          <label className="text-xs text-[#aaacb9] flex items-center gap-1.5">
            <input type="checkbox" checked={player.metronome} onChange={(e) => { player.metronome = e.target.checked; }} />
            <Volume2 className="w-3.5 h-3.5" /> Metronome
          </label>
          <div className="flex items-center gap-1.5 ml-auto">
            <span className="text-[10px] text-[#676a78]">Zoom</span>
            <input type="range" min={30} max={220} value={zoom} onChange={(e) => setZoom(Number(e.target.value))}
              className="w-24 accent-[#ff5b7a] h-1" />
            <span className="text-xs font-semibold truncate max-w-[180px] ml-2">{project.name}</span>
          </div>
        </div>

        {tab === "daw" && (
          <div className="space-y-4">
            <Timeline project={project} position={position} zoom={zoom}
              selectedClipId={selectedClip} onSelectClip={setSelectedClip}
              onUpdateClip={updateClip} onSplitAtPlayhead={splitAtPlayhead}
              onDeleteClip={(id) => { update((p) => ({ ...p, clips: p.clips.filter((c) => c.id !== id) })); setSelectedClip(null); }}
              onSeek={seek} onUpdateTrack={(id, patch) => update((p) => ({
                ...p, tracks: p.tracks.map((t) => t.id === id ? { ...t, ...patch } : t),
              }))} onAddTrack={addTrack} />
            <Mixer project={project}
              onUpdateTrack={(id, patch) => update((p) => ({ ...p, tracks: p.tracks.map((t) => t.id === id ? { ...t, ...patch } : t) }))}
              onUpdateMaster={(patch) => update((p) => ({ ...p, master: { ...p.master, ...patch } as MasterConfig }))} />
            <PianoRoll notes={project.notes || []} bpm={project.bpm} beatsPerBar={project.beats_per_bar}
              onChange={(notes) => update((p) => ({ ...p, notes }))} />
            <SpectrumAnalyzer />
          </div>
        )}

        {tab === "vocal" && <VocalPanel project={project} notify={notify}
          onAssetAdded={(asset) => update((p) => ({ ...p, assets: [...(p.assets || []).filter((a) => a.id !== asset.id), asset] }))}
          onAddClip={(asset, trackId) => addAssetAndClip(asset, trackId)} />}

        {tab === "stems" && (
          <StemMixer project={project} position={position} playing={playing}
            onTogglePlay={() => void togglePlay()}
            onImport={(files) => void importFiles(files)}
            onSeparate={() => {
              const src = project.assets?.find((a) => a.kind === "audio" || a.kind === "source");
              if (!src) { notify("Hãy Import Audio trước khi tách stem"); return; }
              api.separateStems(project.id, src.id, "dsp_hpss", "htdemucs")
                .then((r) => notify(`Đang tách 4 stem... (${r.job_id.slice(0, 8)})`))
                .catch((e) => notify(e.message));
            }}
            onUpdateTrack={(id, patch) => update((p) => ({ ...p, tracks: p.tracks.map((t) => t.id === id ? { ...t, ...patch } : t) }))}
            onExport={() => setTab("projects")} />
        )}

        {tab === "stems" && catalog && <StemsPanel project={project} catalog={catalog} notify={notify}
          onAssetAdded={(asset) => update((p) => ({ ...p, assets: [...(p.assets || []).filter((a) => a.id !== asset.id), asset] }))}
          onAddStems={(assets) => {
            update((p) => {
              const newClips = assets.map((a, i) => ({
                id: `c_${Date.now()}_${i}`, track_id: p.tracks[Math.min(i, p.tracks.length - 1)].id,
                asset_id: a.id, start: 0, offset: 0, duration: a.duration_s,
                gain: 1, fade_in: 0, fade_out: 0, name: a.name,
              }));
              return { ...p, clips: [...p.clips, ...newClips] };
            });
          }}
          onTranscription={(res) => update((p) => ({ ...p, bpm: res.bpm, notes: res.notes }))} />}

        {tab === "instruments" && <MusicToolsPanel project={project} notify={notify}
          onAddNote={(note) => update((p) => ({ ...p, notes: [...(p.notes || []), note] }))} />}

        {tab === "score" && <ScorePanel project={project} notify={notify}
          onLoadSong={loadSongFile}
          onUpdateProject={(patch) => update((p) => ({ ...p, ...patch }))} />}

        {tab === "projects" && <ProjectsPanel project={project} projects={projects} notify={notify}
          onLoad={(id, recover) => void loadProject(id, recover).catch((e) => notify(e.message))}
          onRefresh={() => void refreshProjects()} />}
      </main>

      <footer className="border-t border-white/10 px-4 py-3 text-[11px] text-[#676a78]">
        <div className="max-w-[1600px] mx-auto flex items-center justify-between flex-wrap gap-2">
          <span>AuraSonic Studio · Public Free Mode · Workspace {workspace?.workspace_id.slice(0, 8)}… (isolated per browser)</span>
          <span className="flex items-center gap-1"><Globe className="w-3 h-3" /> Không đăng nhập · Không token · Không thanh toán · Không admin</span>
        </div>
      </footer>

      {toast && <div className="fixed bottom-5 right-5 z-50 max-w-sm rounded-xl bg-[#181922] border border-white/20 px-4 py-3 text-xs shadow-xl">{toast}</div>}
    </div>
  );
}
