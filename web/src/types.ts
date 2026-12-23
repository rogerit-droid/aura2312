export interface Asset {
  id: string;
  name: string;
  kind: string;
  duration_s: number;
  sample_rate: number;
  channels: number;
  size_bytes: number;
  created_at: string;
  peaks: { min: number; max: number }[];
}

export interface Track {
  id: string;
  name: string;
  color: string;
  volume: number;
  pan: number;
  mute: boolean;
  solo: boolean;
  eq_low: number;
  eq_high: number;
  reverb: number;
  delay: number;
  instrument?: string;
}

export interface Clip {
  id: string;
  track_id: string;
  asset_id: string;
  start: number;
  offset: number;
  duration: number;
  gain: number;
  fade_in: number;
  fade_out: number;
  name?: string;
}

export interface RollNote {
  id: string;
  pitch: number;
  start: number;
  end: number;
  velocity: number;
  instrument?: string;
}

export interface MasterConfig {
  volume: number;
  eq_low: number;
  eq_mid: number;
  eq_high: number;
  compression: number;
  reverb: number;
  normalize: boolean;
  target_lufs: number;
  ceiling_db: number;
  preset?: string;
  swing?: number;
  threshold_db?: number;
  ratio?: number;
  attack_ms?: number;
  release_ms?: number;
  knee_db?: number;
}

export interface Project {
  id: string;
  name: string;
  bpm: number;
  beats_per_bar: number;
  musical_key: string;
  created_at: string;
  updated_at: string;
  tracks: Track[];
  clips: Clip[];
  notes: RollNote[];
  chords?: { name: string; start: number; end: number }[];
  lyrics?: { text: string; start: number; end: number }[];
  master: MasterConfig;
  duration_s?: number;
  assets?: Asset[];
}

export interface ProjectSummary {
  id: string;
  name: string;
  bpm: number;
  updated_at: string;
  clips: number;
  tracks: number;
  duration_s: number;
  has_autosave: boolean;
}

export interface AudioMetrics {
  duration_s: number;
  sample_rate: number;
  peak_dbfs: number;
  rms_dbfs: number;
  lufs_est: number;
  true_peak_db: number;
  clipped_samples: number;
  valid: boolean;
}

export interface Job {
  id: string;
  kind: string;
  label: string;
  status: "queued" | "running" | "done" | "error" | "cancelled";
  progress: number;
  message: string;
  result: any;
  error: string | null;
  created_at: string;
}

export interface ModelInfo {
  id: string;
  name: string;
  license: string;
  stems: string[];
  approx_size_mb: number;
  downloaded: boolean;
  runtime_ready: boolean;
  status: string;
  description: string;
  sha256: string | null;
}

export interface Catalog {
  mode: string;
  engines: ModelInfo[];
  models: ModelInfo[];
  packages: Record<string, boolean>;
  hardware: { device: string; gpu_name: string | null; ffmpeg: boolean };
  formats: string[];
  features: string[];
}

export interface WorkspaceInfo {
  workspace_id: string;
  guest_mode: boolean;
  login_required: boolean;
  projects: ProjectSummary[];
  catalog: Catalog;
  jobs: Job[];
}

export interface F0Analysis {
  times: number[];
  f0_hz: number[];
  confidence: number[];
  midi: (number | null)[];
  beat_grid: { bpm: number; beats: number[]; confidence: number };
  duration_s: number;
  engine: string;
}

export interface TranscriptionResult {
  notes: RollNote[];
  bpm: number;
  beats_per_bar: number;
  beat_grid: { bpm: number; beats: number[]; confidence: number };
}
