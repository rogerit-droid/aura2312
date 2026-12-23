import type {
  AudioMetrics, Catalog, F0Analysis, Job, Project, ProjectSummary,
  TranscriptionResult, WorkspaceInfo, Asset, RollNote,
} from "./types";
import * as local from "./localStore";

let localMode = false;
export function setLocalMode(v: boolean) { localMode = v; }
export function isLocalMode() { return localMode; }

// Strip heavy asset peak arrays from manifests before saving (backend re-adds them on load).
export function cleanManifest(project: Project): Project {
  const { assets: _assets, ...rest } = project as any;
  return rest;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(path, { ...init, credentials: "include" });
  if (!resp.ok) {
    let msg = `HTTP ${resp.status}`;
    try {
      const data = await resp.json();
      msg = typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail ?? data);
    } catch {
      msg = (await resp.text()) || msg;
    }
    throw new Error(msg);
  }
  const text = await resp.text();
  try { return JSON.parse(text) as T; }
  catch { throw new Error("Backend không phản hồi JSON (có thể đang chạy chế độ tĩnh Vercel)"); }
}

export const api = {
  health: () => request<{ ok: boolean; mode: string }>("/api/health"),
  catalog: () => request<Catalog>("/api/catalog"),
  workspace: () => request<WorkspaceInfo>("/api/workspace"),

  listProjects: async () => localMode
    ? { projects: await local.localListProjects() }
    : request<{ projects: ProjectSummary[] }>("/api/projects"),

  createProject: async (name?: string) => localMode
    ? local.localCreateProject(name || "My Session")
    : request<Project>("/api/projects", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      }),

  loadProject: async (id: string, recover = false) => localMode
    ? local.localLoadProject(id)
    : request<Project>(`/api/projects/${id}${recover ? "?recover=true" : ""}`),

  saveProject: async (id: string, manifest: Project, autosave = false) => {
    const m = cleanManifest(manifest);
    if (localMode) { await local.localSaveProject(m); return { ok: true, updated_at: m.updated_at }; }
    return request<{ ok: boolean; updated_at: string }>(`/api/projects/${id}`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manifest: m, autosave }),
    });
  },

  deleteProject: async (id: string) => {
    if (localMode) { await local.localDeleteProject(id); return { ok: true }; }
    return request<{ ok: boolean }>(`/api/projects/${id}`, { method: "DELETE" });
  },

  uploadAsset: async (projectId: string, file: Blob, filename: string, kind = "audio"): Promise<{ asset: Asset }> => {
    if (localMode) return { asset: await local.localSaveAsset(projectId, file, filename, kind) };
    const fd = new FormData();
    fd.append("file", file, filename);
    fd.append("kind", kind);
    return request<{ asset: Asset }>(`/api/projects/${projectId}/assets`, { method: "POST", body: fd });
  },

  assetUrl: (projectId: string, assetId: string) => `/api/projects/${projectId}/assets/${assetId}`,
  deleteAsset: (projectId: string, assetId: string) =>
    request<{ ok: boolean }>(`/api/projects/${projectId}/assets/${assetId}`, { method: "DELETE" }),

  render: async (projectId: string, manifest: Project, format: string, filename: string) => {
    if (localMode) {
      const r = await local.localRender(manifest, format, filename);
      const bytes = new Uint8Array(await r.blob.arrayBuffer());
      let peak = 0, sum = 0;
      for (let i = 0; i < bytes.length; i += 2) {
        const v = Math.abs(bytes[i]) / 32768; peak = Math.max(peak, v); sum += v * v;
      }
      const rms = Math.sqrt(sum / Math.max(1, bytes.length / 2));
      const metrics: AudioMetrics = {
        duration_s: Math.round(bytes.length / 4 / 44100 * 100) / 100, sample_rate: 44100,
        peak_dbfs: 20 * Math.log10(Math.max(1e-6, peak)),
        rms_dbfs: 20 * Math.log10(Math.max(1e-6, rms)),
        lufs_est: -0.691 + 20 * Math.log10(Math.max(1e-6, rms)),
        true_peak_db: 20 * Math.log10(Math.max(1e-6, peak)), clipped_samples: 0, valid: bytes.length > 1000,
      };
      return { blob: r.blob, metrics, filename: r.filename };
    }
    const resp = await fetch(`/api/projects/${projectId}/render`, {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manifest: cleanManifest(manifest), format, filename }),
    });
    if (!resp.ok) {
      let msg = `Export failed (${resp.status})`;
      try { msg = (await resp.json()).detail || msg; } catch { /* ignore */ }
      throw new Error(msg);
    }
    const metricsRaw = resp.headers.get("X-Audio-Metrics");
    const metrics: AudioMetrics | null = metricsRaw ? JSON.parse(metricsRaw) : null;
    return { blob: await resp.blob(), metrics, filename: resp.headers.get("X-Export-Filename") || "mix.wav" };
  },

  exportMidi: async (projectId: string, manifest: Project, filename: string) => {
    if (localMode) {
      return { blob: local.localExportMidi(manifest, filename), filename: `${filename}.mid` };
    }
    const resp = await fetch(`/api/projects/${projectId}/export/midi`, {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manifest: cleanManifest(manifest), filename }),
    });
    if (!resp.ok) throw new Error(`MIDI export failed (${resp.status})`);
    return { blob: await resp.blob(), filename: resp.headers.get("X-Export-Filename") || `${filename}.mid` };
  },

  transcribeAsset: (projectId: string, assetId: string, bpm = 120, beatsPerBar = 4) =>
    request<TranscriptionResult>("/api/transcribe", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_id: projectId, asset_id: assetId, bpm, beats_per_bar: beatsPerBar }),
    }),

  vocalAnalyze: (projectId: string, assetId: string) =>
    request<F0Analysis>("/api/vocal/analyze", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_id: projectId, asset_id: assetId }),
    }),

  vocalProcess: (projectId: string, body: {
    asset_id: string; strength: number; pitch_shift_semitones: number;
    time_stretch: number; timing_align: boolean; bpm: number;
    target_midi?: number[]; name?: string;
  }) => request<{ asset: Asset; metrics: AudioMetrics }>("/api/vocal/process", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ project_id: projectId, ...body }),
  }),

  separateStems: (projectId: string, assetId: string, engine: string, model: string) =>
    request<{ job_id: string; engine: string }>("/api/stems/separate", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_id: projectId, asset_id: assetId, engine, model }),
    }),
  uploadAndSeparate: (projectId: string, file: Blob, filename: string, engine = "dsp_hpss") => {
    const fd = new FormData();
    fd.append("file", file, filename);
    fd.append("project_id", projectId);
    fd.append("engine", engine);
    return request<{ job_id: string; engine: string }>("/api/stems/separate/upload", { method: "POST", body: fd });
  },
  jobs: () => request<{ jobs: Job[] }>("/api/jobs"),
  job: (id: string) => request<Job>(`/api/jobs/${id}`),
  cancelJob: (id: string) => request<{ ok: boolean }>(`/api/jobs/${id}/cancel`, { method: "POST" }),
  models: () => request<{ engines: Catalog["engines"]; models: Catalog["models"]; packages: Record<string, boolean>; hardware: Catalog["hardware"] }>("/api/models"),
  downloadModel: (id: string) => request<{ job_id: string }>(`/api/models/${id}/download`, { method: "POST" }),

  exportSyncBundle: async (project: Project) => {
    const blobs = new Map<string, Blob>();
    for (const a of project.assets || []) {
      let blob: Blob | null = null;
      if (localMode) blob = await local.getAssetBlob(a.id);
      else {
        const r = await fetch(api.assetUrl(project.id, a.id), { credentials: "include" });
        if (r.ok) blob = await r.blob();
      }
      if (blob) blobs.set(a.id, blob);
    }
    return local.makeSyncBundle(project, blobs);
  },

  importSyncBundle: async (file: Blob) => {
    const { project, assets } = await local.readSyncBundle(file);
    if (localMode) {
      await local.localSaveProject(project);
      for (const [id, blob] of assets) await local.localSaveAsset(project.id, blob, `${id}.wav`, "audio");
    } else {
      await request("/api/projects", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: project.name }),
      }).catch(() => null);
      await request(`/api/projects/${project.id}`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manifest: cleanManifest(project) }),
      }).catch(() => null);
      for (const [id, blob] of assets) {
        const fd = new FormData();
        fd.append("file", blob, `${id}.wav`);
        fd.append("kind", "audio");
        await request(`/api/projects/${project.id}/assets`, { method: "POST", body: fd }).catch(() => null);
      }
    }
    return project;
  },
};

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export type { RollNote };
