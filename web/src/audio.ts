import { api, isLocalMode } from "./api";
import { getAssetBlob, makeWavBlob } from "./localStore";
import type { MasterConfig, Project, Track } from "./types";

interface TrackNodes {
  input: GainNode;
  low: BiquadFilterNode;
  high: BiquadFilterNode;
  pan: StereoPannerNode;
  reverbSend: GainNode;
  delaySend: GainNode;
}

export interface MeterValue { peak: number; rms: number; peakDb: number; rmsDb: number; lufsEst: number }

function makeReverbImpulse(ctx: AudioContext, seconds = 1.6): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6) * 0.45;
    }
  }
  return buf;
}

function makeSoftClipCurve(): Float32Array {
  const curve = new Float32Array(1024);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * 1.05) * 0.9;
  }
  return curve;
}

export class StudioPlayer {
  ctx: AudioContext | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private trackNodes = new Map<string, TrackNodes>();
  private sources: AudioBufferSourceNode[] = [];
  private oscNodes: OscillatorNode[] = [];
  private masterInput!: GainNode;
  private masterGain!: GainNode;
  private masterLow!: BiquadFilterNode;
  private masterMid!: BiquadFilterNode;
  private masterHigh!: BiquadFilterNode;
  private analyser!: AnalyserNode;
  private compressor!: DynamicsCompressorNode;
  private reverb!: ConvolverNode;
  private reverbWet!: GainNode;
  private delay!: DelayNode;
  private delayFb!: GainNode;
  private meterBuf = new Float32Array(2048);

  private position = 0;
  private startedAt = 0;
  playing = false;
  metronome = false;
  private previewSource: AudioBufferSourceNode | null = null;

  ensure(): AudioContext {
    if (!this.ctx) {
      const Ctor = window.AudioContext || (window as any).webkitAudioContext;
      this.ctx = new Ctor();
      this.masterInput = this.ctx.createGain();
      const low = this.ctx.createBiquadFilter(); low.type = "lowshelf"; low.frequency.value = 180;
      const mid = this.ctx.createBiquadFilter(); mid.type = "peaking"; mid.frequency.value = 1100; mid.Q.value = 0.9;
      const high = this.ctx.createBiquadFilter(); high.type = "highshelf"; high.frequency.value = 4200;
      this.masterLow = low; this.masterMid = mid; this.masterHigh = high;
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -16; comp.ratio.value = 3; comp.attack.value = 0.004;
      comp.release.value = 0.12; comp.knee.value = 10;
      this.compressor = comp;
      const shaper = this.ctx.createWaveShaper();
      shaper.curve = makeSoftClipCurve() as Float32Array<ArrayBuffer>; shaper.oversample = "2x";
      this.masterGain = this.ctx.createGain();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.reverb = this.ctx.createConvolver(); this.reverb.buffer = makeReverbImpulse(this.ctx);
      this.delay = this.ctx.createDelay(1.5); this.delay.delayTime.value = 0.28;
      this.delayFb = this.ctx.createGain(); this.delayFb.gain.value = 0.3;
      const wet = this.ctx.createGain(); wet.gain.value = 0.35; this.reverbWet = wet;

      this.masterInput.connect(low); low.connect(mid); mid.connect(high);
      high.connect(comp); comp.connect(shaper); shaper.connect(this.masterGain);
      this.masterGain.connect(this.analyser); this.analyser.connect(this.ctx.destination);
      this.masterInput.connect(this.reverb); this.reverb.connect(wet); wet.connect(this.masterGain);
      this.masterInput.connect(this.delay); this.delay.connect(this.delayFb);
      this.delayFb.connect(this.delay); this.delay.connect(this.masterGain);
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
    return this.ctx;
  }

  async loadAsset(projectId: string, assetId: string): Promise<AudioBuffer> {
    const key = `${projectId}:${assetId}`;
    const cached = this.buffers.get(key);
    if (cached) return cached;
    const ctx = this.ensure();
    let arr: ArrayBuffer;
    if (isLocalMode()) {
      const blob = await getAssetBlob(assetId);
      if (!blob) throw new Error("Không tìm thấy audio trong bộ nhớ máy");
      arr = await blob.arrayBuffer();
    } else {
      const resp = await fetch(api.assetUrl(projectId, assetId), { credentials: "include" });
      if (!resp.ok) throw new Error(`Không tải được audio asset ${assetId}`);
      arr = await resp.arrayBuffer();
    }
    const decoded = await ctx.decodeAudioData(arr.slice(0));
    this.buffers.set(key, decoded);
    return decoded;
  }

  invalidate(projectId: string, assetId?: string) {
    if (assetId) this.buffers.delete(`${projectId}:${assetId}`);
    else for (const k of this.buffers.keys()) if (k.startsWith(`${projectId}:`)) this.buffers.delete(k);
  }

  private getTrack(track: Track): TrackNodes {
    let nodes = this.trackNodes.get(track.id);
    const ctx = this.ensure();
    if (!nodes) {
      const input = ctx.createGain();
      const low = ctx.createBiquadFilter(); low.type = "lowshelf"; low.frequency.value = 180;
      const high = ctx.createBiquadFilter(); high.type = "highshelf"; high.frequency.value = 4200;
      const pan = ctx.createStereoPanner();
      const reverbSend = ctx.createGain();
      const delaySend = ctx.createGain();
      input.connect(low); low.connect(high); high.connect(pan);
      pan.connect(this.masterInput);
      pan.connect(reverbSend); reverbSend.connect(this.reverb);
      pan.connect(delaySend); delaySend.connect(this.delay);
      nodes = { input, low, high, pan, reverbSend, delaySend };
      this.trackNodes.set(track.id, nodes);
    }
    const soloed = this._soloActive;
    const audible = !track.mute && (!soloed || track.solo);
    nodes.input.gain.value = audible ? track.volume : 0;
    nodes.low.gain.value = track.eq_low ?? 0;
    nodes.high.gain.value = track.eq_high ?? 0;
    nodes.pan.pan.value = track.pan ?? 0;
    nodes.reverbSend.gain.value = (track.reverb ?? 0) * 0.6;
    nodes.delaySend.gain.value = (track.delay ?? 0) * 0.5;
    return nodes;
  }

  private _soloActive = false;
  applyMix(project: Project) {
    this._soloActive = project.tracks.some((t) => t.solo);
    for (const t of project.tracks) this.getTrack(t);
    const m: MasterConfig = project.master;
    this.masterGain.gain.value = m.volume ?? 0.9;
    this.masterLow.gain.value = m.eq_low ?? 0;
    this.masterMid.gain.value = m.eq_mid ?? 0;
    this.masterHigh.gain.value = m.eq_high ?? 0;
    this.reverbWet.gain.value = 0.35 + (m.reverb ?? 0) * 0.5;
  }

  private killSources() {
    for (const s of this.sources) { try { s.stop(); s.disconnect(); } catch {} }
    for (const o of this.oscNodes) { try { o.stop(); o.disconnect(); } catch {} }
    this.sources = []; this.oscNodes = [];
  }

  getPosition(): number {
    if (!this.playing || !this.ctx) return this.position;
    return Math.max(0, this.position + (this.ctx.currentTime - this.startedAt));
  }

  async play(project: Project, from?: number) {
    const ctx = this.ensure();
    this.killSources();
    this.stopPreview();
    this.applyMix(project);
    const startPos = from ?? this.position;
    this.position = startPos;
    await Promise.all(project.clips.map((c) => this.loadAsset(project.id, c.asset_id).catch(() => null)));
    const t0 = ctx.currentTime + 0.04;
    this.startedAt = t0;
    this.playing = true;

    for (const clip of project.clips) {
      const buffer = this.buffers.get(`${project.id}:${clip.asset_id}`);
      if (!buffer) continue;
      const track = project.tracks.find((t) => t.id === clip.track_id);
      if (!track) continue;
      const nodes = this.getTrack(track);
      const clipEnd = clip.start + clip.duration;
      if (clipEnd <= startPos) continue;
      const when = t0 + Math.max(0, clip.start - startPos);
      const skip = Math.max(0, startPos - clip.start);
      const offset = clip.offset + skip;
      const dur = Math.min(buffer.duration - offset, clip.duration - skip);
      if (dur <= 0.005) continue;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const g = ctx.createGain(); g.gain.value = clip.gain ?? 1;
      if (clip.fade_in > 0) g.gain.setValueAtTime(0.0001, when);
      if (clip.fade_in > 0) g.gain.linearRampToValueAtTime(clip.gain ?? 1, when + Math.min(clip.fade_in, dur));
      if (clip.fade_out > 0) g.gain.setValueAtTime(clip.gain ?? 1, when + Math.max(0, dur - clip.fade_out));
      if (clip.fade_out > 0) g.gain.linearRampToValueAtTime(0.0001, when + dur);
      src.connect(g); g.connect(nodes.input);
      src.start(when, Math.max(0, offset), dur);
      this.sources.push(src);
    }
    // piano-roll notes (virtual instruments)
    const swing = (project.master as any).swing ?? 0;
    const beat = 60 / (project.bpm || 120);
    for (const note of project.notes || []) {
      if (note.end <= startPos) continue;
      const rawStart = note.start;
      // swing odd eighth-note steps (Ozone/DAW style)
      const eighth = Math.round(rawStart / (beat / 2));
      const swungStart = swing > 0 && eighth % 2 === 1
        ? rawStart + swing * (beat / 2) * 0.45 : rawStart;
      const when = t0 + Math.max(0, swungStart - startPos);
      const skip = Math.max(0, startPos - swungStart);
      const dur = note.end - rawStart - skip;
      if (dur <= 0.01) continue;
      const ins = note.instrument || project.tracks[0]?.instrument || "piano";
      this.playNote(note.pitch, dur, (note.velocity ?? 90) / 127, ins, when);
    }
    if (this.metronome) this.scheduleMetronome(project, startPos, t0);
  }

  private scheduleMetronome(project: Project, startPos: number, t0: number) {
    const ctx = this.ensure();
    const beat = 60 / (project.bpm || 120);
    const end = Math.max(4, ...project.clips.map((c) => c.start + c.duration));
    for (let b = Math.ceil(startPos / beat); b * beat <= end + beat; b++) {
      const when = t0 + b * beat - startPos;
      const osc = ctx.createOscillator(); const g = ctx.createGain();
      osc.frequency.value = b % (project.beats_per_bar || 4) === 0 ? 1200 : 800;
      g.gain.setValueAtTime(0.12, when);
      g.gain.exponentialRampToValueAtTime(0.0001, when + 0.04);
      osc.connect(g); g.connect(this.ctx!.destination);
      osc.start(when); osc.stop(when + 0.05);
      this.oscNodes.push(osc);
    }
  }

  pause() {
    if (!this.playing) return;
    this.position = this.getPosition();
    this.playing = false;
    this.killSources();
  }

  stop() {
    this.playing = false;
    this.position = 0;
    this.killSources();
  }

  seek(project: Project, t: number) {
    const wasPlaying = this.playing;
    this.position = Math.max(0, t);
    this.killSources();
    if (wasPlaying) void this.play(project, this.position);
  }

  async previewAsset(projectId: string, assetId: string, onEnded?: () => void) {
    const ctx = this.ensure();
    this.stopPreview();
    const buf = await this.loadAsset(projectId, assetId);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const g = ctx.createGain(); g.gain.value = 0.9;
    src.connect(g); g.connect(this.masterInput);
    src.onended = () => { if (this.previewSource === src) this.previewSource = null; onEnded?.(); };
    src.start();
    this.previewSource = src;
  }

  stopPreview() {
    if (this.previewSource) { try { this.previewSource.stop(); } catch {} this.previewSource = null; }
  }

  playNote(midi: number, duration = 0.45, velocity = 0.8, instrument: string = "piano", at?: number) {
    const ctx = this.ensure();
    const now = at ?? ctx.currentTime;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const master = ctx.createGain();
    master.connect(this.masterInput);

    const env = (g: GainNode, a: number, d: number, s: number, r: number, peak: number) => {
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(peak, now + a);
      g.gain.linearRampToValueAtTime(Math.max(0.0001, peak * s), now + a + d);
      g.gain.setValueAtTime(Math.max(0.0001, peak * s), now + Math.max(a + d, duration - r));
      g.gain.exponentialRampToValueAtTime(0.0001, now + duration + r);
    };

    const mkOsc = (type: OscillatorType, detune = 0, gain = 1) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type; o.frequency.value = freq; o.detune.value = detune;
      o.connect(g); g.connect(master);
      return { o, g, gain };
    };

    if (instrument === "drums") {
      // Simple drum synth mapped by MIDI: 36 kick, 38 snare, 42 hat etc.
      const noise = ctx.createBufferSource();
      const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.4), ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      noise.buffer = buf;
      const ng = ctx.createGain(); noise.connect(ng); ng.connect(master);
      const kick = midi <= 36;
      const snare = midi === 38 || midi === 40;
      if (kick) {
        const o = ctx.createOscillator(); const g = ctx.createGain();
        o.type = "sine"; o.frequency.setValueAtTime(120, now); o.frequency.exponentialRampToValueAtTime(35, now + 0.08);
        env(g, 0.001, 0.08, 0.001, 0.2, 0.9 * velocity);
        o.connect(g); g.connect(master); o.start(now); o.stop(now + 0.35);
      }
      env(ng, 0.001, snare ? 0.12 : 0.03, 0.001, snare ? 0.18 : 0.05, (snare ? 0.35 : 0.18) * velocity);
      noise.start(now); noise.stop(now + 0.4);
      return;
    }

    if (instrument === "guitar") {
      const o1 = mkOsc("sawtooth", -4, 0.35);
      const o2 = mkOsc("triangle", 4, 0.35);
      const filter = ctx.createBiquadFilter(); filter.type = "lowpass";
      filter.frequency.setValueAtTime(2600, now); filter.frequency.exponentialRampToValueAtTime(700, now + 0.25);
      o1.g.disconnect(); o2.g.disconnect(); o1.g.connect(filter); o2.g.connect(filter); filter.connect(master);
      env(o1.g, 0.005, 0.18, 0.25, 0.25, 0.22 * velocity);
      env(o2.g, 0.005, 0.18, 0.25, 0.25, 0.18 * velocity);
      o1.o.start(now); o2.o.start(now); o1.o.stop(now + duration + 0.3); o2.o.stop(now + duration + 0.3);
      return;
    }

    if (instrument === "bass") {
      const o1 = mkOsc("square", 0, 1);
      const o2 = mkOsc("sine", 0, 0.8);
      const filter = ctx.createBiquadFilter(); filter.type = "lowpass"; filter.frequency.value = 900;
      o1.g.disconnect(); o2.g.disconnect(); o1.g.connect(filter); o2.g.connect(filter); filter.connect(master);
      env(o1.g, 0.005, 0.08, 0.6, 0.12, 0.16 * velocity);
      env(o2.g, 0.005, 0.08, 0.7, 0.12, 0.24 * velocity);
      o1.o.start(now); o2.o.start(now); o1.o.stop(now + duration + 0.2); o2.o.stop(now + duration + 0.2);
      return;
    }

    if (instrument === "epiano" || instrument === "synth") {
      const o1 = mkOsc("sine", 0, 1);
      const o2 = mkOsc("triangle", 1200, 0.25); // bell-ish partial
      env(o1.g, 0.01, 0.25, instrument === "synth" ? 0.5 : 0.25, 0.35, 0.28 * velocity);
      env(o2.g, 0.001, 0.12, 0.1, 0.2, 0.08 * velocity);
      o1.o.start(now); o2.o.start(now); o1.o.stop(now + duration + 0.4); o2.o.stop(now + duration + 0.4);
      return;
    }

    // Piano (default): additive-ish with quick attack and decay
    const partials = [
      { mul: 1, gain: 0.28, type: "triangle" as OscillatorType },
      { mul: 2, gain: 0.10, type: "sine" as OscillatorType },
      { mul: 3, gain: 0.05, type: "sine" as OscillatorType },
      { mul: 4, gain: 0.025, type: "sine" as OscillatorType },
    ];
    for (const p of partials) {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = p.type; o.frequency.value = freq * p.mul;
      o.connect(g); g.connect(master);
      env(g, 0.004, 0.22, 0.18, 0.35, p.gain * velocity);
      o.start(now); o.stop(now + duration + 0.4);
    }
  }

  frequencyData(): Uint8Array {
    if (!this.ctx || !this.analyser) return new Uint8Array(128);
    const data = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteFrequencyData(data);
    return data;
  }

  setMasterDynamics(p: { threshold?: number; ratio?: number; attack?: number; release?: number; knee?: number }) {
    if (!this.ctx) return;
    const c = this.compressor;
    if (p.threshold !== undefined) c.threshold.value = p.threshold;
    if (p.ratio !== undefined) c.ratio.value = p.ratio;
    if (p.attack !== undefined) c.attack.value = p.attack;
    if (p.release !== undefined) c.release.value = p.release;
    if (p.knee !== undefined) c.knee.value = p.knee;
  }

  meter(): MeterValue {
    if (!this.ctx || !this.analyser) return { peak: 0, rms: 0, peakDb: -120, rmsDb: -120, lufsEst: -120 };
    this.analyser.getFloatTimeDomainData(this.meterBuf);
    let peak = 0, sum = 0;
    for (let i = 0; i < this.meterBuf.length; i++) {
      const v = Math.abs(this.meterBuf[i]);
      if (v > peak) peak = v;
      sum += this.meterBuf[i] ** 2;
    }
    const rms = Math.sqrt(sum / this.meterBuf.length);
    return {
      peak, rms,
      peakDb: peak > 1e-6 ? 20 * Math.log10(peak) : -120,
      rmsDb: rms > 1e-6 ? 20 * Math.log10(rms) : -120,
      lufsEst: rms > 1e-6 ? -0.691 + 20 * Math.log10(rms) : -120,
    };
  }
}

export class Recorder {
  private stream: MediaStream | null = null;
  private rec: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private monitorGain: GainNode | null = null;
  private pcmChunks: Float32Array[] = [];
  private pcmCtx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private level = 0;
  private usingPcm = false;
  private sampleRate = 44100;

  diagnostics() {
    const secure = typeof window !== "undefined" && (window.isSecureContext || location.hostname === "127.0.0.1" || location.hostname === "localhost");
    const md = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4",
      "audio/mp4;codecs=mp4a.40.2", "audio/ogg;codecs=opus"];
    return {
      secure, hasMediaDevices: !!md, hasGetUserMedia: !!md?.getUserMedia,
      hasMediaRecorder: typeof MediaRecorder !== "undefined",
      mime: candidates.find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) || "default",
      mobile: /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || ""),
      permission: (navigator as any)?.permissions?.query ? "query" : "unknown",
    };
  }

  getLevel() { return this.level; }
  isRecording() { return !!this.stream; }
  getMode() { return this.usingPcm ? "PCM/WAV (tương thích mọi trình duyệt)" : (this.rec?.mimeType || "MediaRecorder"); }

  async permissionState(): Promise<string> {
    try { return (await navigator.permissions.query({ name: "microphone" as PermissionName })).state; }
    catch { return "unknown"; }
  }

  async requestPermission() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Mic chỉ dùng được trên HTTPS hoặc localhost. Hãy mở link https://aurasonic-free-studio-v3.vercel.app trên điện thoại.");
    }
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
    return navigator.mediaDevices.enumerateDevices();
  }

  async listInputs(): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === "audioinput");
  }

  async start(deviceId?: string, monitor = false, ctx?: AudioContext) {
    const diag = this.diagnostics();
    if (!diag.hasGetUserMedia) {
      throw new Error("Trình duyệt không cho phép mic: cần HTTPS (hoặc localhost). Hãy mở link https://aurasonic-free-studio-v3.vercel.app trên điện thoại.");
    }
    let validId = deviceId;
    if (deviceId) {
      const inputs = await this.listInputs().catch(() => []);
      if (!inputs.some((d) => d.deviceId === deviceId)) validId = undefined;
    }
    const constraints: MediaStreamConstraints = {
      audio: {
        ...(validId && !diag.mobile ? { deviceId: { exact: validId } } : {}),
        echoCancellation: true, noiseSuppression: true, autoGainControl: false,
      },
    };
    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      return this.attach(stream, monitor, ctx);
    } catch (e: any) {
      const name = e?.name || "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError")
        throw new Error("Bạn chưa cấp quyền microphone. Hãy bấm 'Cho phép' trong thanh địa chỉ trình duyệt rồi thử lại (iPhone: Cài đặt → Safari → Microphone → Cho phép).");
      if (name === "NotFoundError" || name === "DevicesNotFoundError")
        throw new Error("Không tìm thấy microphone trên thiết bị này.");
      if (name === "NotReadableError" || name === "TrackStartError")
        throw new Error("Microphone đang được ứng dụng khác sử dụng. Hãy đóng app khác rồi thử lại.");
      throw new Error(`Không mở được microphone: ${e?.message || name || e}`);
    }
  }

  private attach(stream: MediaStream, monitor: boolean, ctx?: AudioContext) {
    this.cleanupNodes();
    this.stream = stream;
    this.chunks = [];
    this.pcmChunks = [];
    this.level = 0;
    const mime = this.diagnostics().mime;
    this.usingPcm = !this.diagnostics().hasMediaRecorder || mime === "default";
    if (!this.usingPcm) {
      this.rec = new MediaRecorder(stream, mime !== "default" ? { mimeType: mime } : undefined);
      this.rec.ondataavailable = (e) => { if (e.data.size) this.chunks.push(e.data); };
      this.rec.start(200);
    } else {
      // PCM fallback for browsers without MediaRecorder: real Float32 capture -> WAV
      this.pcmCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      this.sampleRate = this.pcmCtx.sampleRate;
      this.micSource = this.pcmCtx.createMediaStreamSource(stream);
      this.processor = this.pcmCtx.createScriptProcessor(4096, 1, 1);
      this.processor.onaudioprocess = (e) => {
        const d = e.inputBuffer.getChannelData(0);
        this.pcmChunks.push(new Float32Array(d));
        let s = 0; for (let i = 0; i < d.length; i++) s += d[i] * d[i];
        this.level = Math.sqrt(s / d.length);
      };
      const silent = this.pcmCtx.createGain(); silent.gain.value = 0;
      this.micSource.connect(this.processor);
      this.processor.connect(silent); silent.connect(this.pcmCtx.destination);
    }
    if (monitor && ctx) {
      const src = ctx.createMediaStreamSource(stream);
      this.monitorGain = ctx.createGain(); this.monitorGain.gain.value = 0.55;
      src.connect(this.monitorGain); this.monitorGain.connect(ctx.destination);
    }
    return stream;
  }

  stop(): Promise<Blob> {
    return new Promise((resolve, reject) => {
      if (!this.stream) { reject(new Error("Chưa bắt đầu ghi âm")); return; }
      const finish = (blob: Blob) => {
        this.cleanup();
        resolve(blob);
      };
      if (this.usingPcm) {
        const total = this.pcmChunks.reduce((a, c) => a + c.length, 0);
        const mono = new Float32Array(total);
        let off = 0;
        for (const c of this.pcmChunks) { mono.set(c, off); off += c.length; }
        finish(makeWavBlob([mono, mono], this.sampleRate));
        return;
      }
      if (!this.rec) { reject(new Error("Chưa bắt đầu ghi âm")); return; }
      this.rec.onstop = () => {
        finish(new Blob(this.chunks, { type: this.rec?.mimeType || "audio/webm" }));
      };
      this.rec.stop();
    });
  }

  private cleanupNodes() {
    try { this.processor?.disconnect(); } catch {}
    try { this.micSource?.disconnect(); } catch {}
    try { void this.pcmCtx?.close(); } catch {}
    this.processor = null; this.micSource = null; this.pcmCtx = null;
    this.pcmChunks = [];
  }

  private cleanup() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.monitorGain?.disconnect();
    this.cleanupNodes();
    this.stream = null; this.rec = null; this.monitorGain = null;
    this.level = 0;
  }
}

export const player = new StudioPlayer();
export const recorder = new Recorder();
