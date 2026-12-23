"""Real audio DSP: decode/encode, analysis, mixing, mastering, pitch and time processing.

Dependencies: numpy, scipy, soundfile; ffmpeg/ffprobe optional (recommended for MP3/M4A/OGG).
"""

from __future__ import annotations

import io
import math
import shutil
import subprocess
from pathlib import Path
from typing import Callable, Iterable

import numpy as np
import soundfile as sf
from scipy import signal

from backend.config import SAMPLE_RATE

EPS = 1e-9
FFT_SIZE = 2048
HOP_SIZE = 512


# --------------------------------------------------------------------------- #
# Decode / encode / validation
# --------------------------------------------------------------------------- #

def _ffmpeg() -> str | None:
    return shutil.which("ffmpeg")


def decode_audio(data: bytes, target_sr: int = SAMPLE_RATE) -> np.ndarray:
    """Decode any supported audio file into float32 stereo (N, 2) at target_sr."""
    if not data:
        raise ValueError("Empty audio data")
    audio: np.ndarray | None = None
    sr = target_sr
    try:
        arr, sr = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
        audio = np.asarray(arr, dtype=np.float32)
    except Exception:
        ffmpeg = _ffmpeg()
        if not ffmpeg:
            raise ValueError("Unsupported audio format; install ffmpeg for MP3/M4A/OGG")
        proc = subprocess.run(
            [ffmpeg, "-hide_banner", "-loglevel", "error", "-i", "pipe:0",
             "-f", "f32le", "-ac", "2", "-ar", str(target_sr), "pipe:1"],
            input=data, capture_output=True, check=True,
        )
        raw = np.frombuffer(proc.stdout, dtype="<f4").copy()
        if raw.size == 0:
            raise ValueError("Decoder produced no audio samples")
        audio = raw.reshape(-1, 2)
        sr = target_sr

    if audio.size == 0:
        raise ValueError("Audio contains no samples")
    if audio.ndim == 1:
        audio = np.stack([audio, audio], axis=1)
    elif audio.shape[1] > 2:
        audio = audio[:, :2]
    if sr != target_sr:
        audio = resample_audio(audio, sr, target_sr)
    np.nan_to_num(audio, copy=False, nan=0.0, posinf=1.0, neginf=-1.0)
    peak = float(np.max(np.abs(audio)))
    if peak > 8.0:  # guard against absurd integer scaling
        audio = audio / peak
    return audio.astype(np.float32)


def resample_audio(audio: np.ndarray, src_sr: int, dst_sr: int) -> np.ndarray:
    if src_sr == dst_sr or audio.shape[0] == 0:
        return audio.astype(np.float32)
    gcd = math.gcd(src_sr, dst_sr)
    up, down = dst_sr // gcd, src_sr // gcd
    out = signal.resample_poly(audio, up, down, axis=0)
    return np.asarray(out, dtype=np.float32)


def encode_audio(audio: np.ndarray, fmt: str = "wav", sample_rate: int = SAMPLE_RATE) -> bytes:
    """Encode stereo float32 audio into the requested container."""
    audio = np.asarray(audio, dtype=np.float32)
    if audio.ndim == 1:
        audio = np.stack([audio, audio], axis=1)
    audio = np.clip(np.nan_to_num(audio), -1.0, 1.0)
    fmt = fmt.lower().lstrip(".")
    if fmt == "wav":
        buf = io.BytesIO()
        sf.write(buf, audio, sample_rate, subtype="PCM_16", format="WAV")
        return buf.getvalue()
    if fmt in ("flac", "ogg"):
        buf = io.BytesIO()
        sf.write(buf, audio, sample_rate, subtype="PCM_16", format=fmt.upper())
        return buf.getvalue()
    ffmpeg = _ffmpeg()
    if not ffmpeg:
        raise ValueError(f"ffmpeg is required to export {fmt.upper()}")
    codec = {
        "mp3": ["-c:a", "libmp3lame", "-b:a", "256k"],
        "m4a": ["-c:a", "aac", "-b:a", "256k"],
        "aac": ["-c:a", "aac", "-b:a", "256k"],
        "opus": ["-c:a", "libopus", "-b:a", "192k"],
    }.get(fmt)
    if not codec:
        raise ValueError(f"Unsupported export format: {fmt}")
    proc = subprocess.run(
        [ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
         "-f", "f32le", "-ar", str(sample_rate), "-ac", "2", "-i", "pipe:0",
         *codec, "-f", fmt if fmt != "m4a" else "ipod", "pipe:1"],
        input=audio.astype("<f4").tobytes(), capture_output=True, check=False,
    )
    if proc.returncode != 0 or not proc.stdout:
        raise RuntimeError(f"ffmpeg export failed: {proc.stderr.decode('utf-8', 'ignore')[-400:]}")
    return proc.stdout


def audio_metrics(audio: np.ndarray, sample_rate: int = SAMPLE_RATE) -> dict:
    """Peak / RMS / approximate K-weighted LUFS / true-peak estimate."""
    audio = np.asarray(audio, dtype=np.float32)
    if audio.size == 0:
        return {"duration_s": 0.0, "sample_rate": sample_rate, "peak_dbfs": -120.0,
                "rms_dbfs": -120.0, "lufs_est": -120.0, "true_peak_db": -120.0,
                "clipped_samples": 0, "valid": False}
    peak = float(np.max(np.abs(audio)))
    rms = float(np.sqrt(np.mean(audio ** 2)))
    # ITU-R BS.1770 K-weighting approximation (pre-filter high-shelf + RLB high-pass)
    b_hp, a_hp = signal.butter(2, 38.0, btype="highpass", fs=sample_rate)
    b_hs, a_hs = _shelf_coeffs(1681.97, 4.0, "high", sample_rate)
    weighted = signal.lfilter(b_hs, a_hs, signal.lfilter(b_hp, a_hp, audio, axis=0), axis=0)
    block = int(0.4 * sample_rate)
    means = []
    for i in range(0, len(weighted) - block + 1, block // 2):
        seg = weighted[i:i + block]
        power = float(np.mean(seg ** 2))
        means.append(power)
    gated = [p for p in means if p > 10 ** ((-70 + 0.691) / 10)]
    lufs = -0.691 + 10 * math.log10(max(float(np.mean(gated)), EPS)) if gated else -120.0
    # 4x oversampled peak estimate for intersample true peak
    interp = signal.resample_poly(audio, 4, 1, axis=0) if audio.shape[0] < 400000 else audio
    true_peak = float(np.max(np.abs(interp)))
    return {
        "duration_s": round(len(audio) / sample_rate, 3),
        "sample_rate": sample_rate,
        "peak_dbfs": round(20 * math.log10(max(peak, EPS)), 2),
        "rms_dbfs": round(20 * math.log10(max(rms, EPS)), 2),
        "lufs_est": round(float(lufs), 2),
        "true_peak_db": round(20 * math.log10(max(true_peak, EPS)), 2),
        "clipped_samples": int(np.sum(np.abs(audio) >= 0.999)),
        "valid": bool(0 < len(audio) and np.isfinite(audio).all()),
    }


def waveform_peaks(audio: np.ndarray, buckets: int = 1200) -> list[dict[str, float]]:
    mono = np.mean(audio, axis=1) if audio.ndim == 2 else np.asarray(audio)
    n = len(mono)
    buckets = max(1, min(buckets, n))
    edges = np.linspace(0, n, buckets + 1, dtype=int)
    out: list[dict[str, float]] = []
    for i in range(buckets):
        seg = mono[edges[i]:max(edges[i] + 1, edges[i + 1])]
        out.append({"min": round(float(np.min(seg)), 4), "max": round(float(np.max(seg)), 4)})
    return out


# --------------------------------------------------------------------------- #
# Effects & mastering
# --------------------------------------------------------------------------- #

def _shelf_coeffs(freq: float, gain_db: float, kind: str,
                  sample_rate: int = SAMPLE_RATE) -> tuple[np.ndarray, np.ndarray]:
    """RBJ Audio EQ Cookbook low/high shelf biquad coefficients."""
    A = 10 ** (gain_db / 40.0)
    w0 = 2 * math.pi * freq / sample_rate
    c, s = math.cos(w0), math.sin(w0)
    alpha = s / 2 * math.sqrt(2.0)
    root = 2 * math.sqrt(A) * alpha
    if kind == "low":
        b = [A * ((A + 1) - (A - 1) * c + root),
             2 * A * ((A - 1) - (A + 1) * c),
             A * ((A + 1) - (A - 1) * c - root)]
        a = [(A + 1) + (A - 1) * c + root,
             -2 * ((A - 1) + (A + 1) * c),
             (A + 1) + (A - 1) * c - root]
    else:
        b = [A * ((A + 1) + (A - 1) * c + root),
             -2 * A * ((A - 1) + (A + 1) * c),
             A * ((A + 1) + (A - 1) * c - root)]
        a = [(A + 1) - (A - 1) * c + root,
             2 * ((A - 1) - (A + 1) * c),
             (A + 1) - (A - 1) * c - root]
    b = np.array(b, dtype=np.float64) / a[0]
    a = np.array(a, dtype=np.float64) / a[0]
    return b, a


def shelf_eq(audio: np.ndarray, low_db: float = 0.0, high_db: float = 0.0,
             mid_db: float = 0.0, sample_rate: int = SAMPLE_RATE) -> np.ndarray:
    out = audio.astype(np.float32).copy()
    if abs(low_db) > 0.01:
        b, a = _shelf_coeffs(180.0, low_db, "low", sample_rate)
        out = signal.lfilter(b, a, out, axis=0)
    if abs(high_db) > 0.01:
        b, a = _shelf_coeffs(4200.0, high_db, "high", sample_rate)
        out = signal.lfilter(b, a, out, axis=0)
    if abs(mid_db) > 0.01:
        b, a = signal.iirpeak(1100.0, Q=0.9, fs=sample_rate)
        gain = 10 ** (mid_db / 20) - 1.0
        out = out + gain * signal.lfilter(b, a, out, axis=0)
    return np.asarray(out, dtype=np.float32)


def simple_reverb(audio: np.ndarray, mix: float = 0.0, sample_rate: int = SAMPLE_RATE) -> np.ndarray:
    """Schroeder-style stereo reverb (4 combs + 2 allpass)."""
    if mix <= 0.001:
        return audio
    delays_l = [1557, 1617, 1491, 1422]
    delays_r = [1557 + 23, 1617 + 31, 1491 + 37, 1422 + 41]
    wet = np.zeros_like(audio)
    for ch, combs in enumerate((delays_l, delays_r)):
        src = audio[:, ch]
        acc = np.zeros_like(src)
        for d in combs:
            y = np.zeros_like(src)
            # feedback comb via IIR denominator [1, 0, ..., -g]
            den = np.zeros(d + 1, dtype=np.float64)
            den[0], den[d] = 1.0, -0.72
            y = signal.lfilter([1.0], den, src)
            acc += y / len(combs)
        wet[:, ch] = acc
    return (audio * (1 - mix) + wet * mix).astype(np.float32)


def compressor(audio: np.ndarray, amount: float = 0.0,
               sample_rate: int = SAMPLE_RATE) -> np.ndarray:
    """Feed-forward RMS compressor with 3ms attack / 120ms release."""
    if amount <= 0.001:
        return audio
    threshold = 0.45 - 0.30 * min(amount, 1.0)
    ratio = 1.0 + 5.0 * min(amount, 1.0)
    env = np.zeros(len(audio), dtype=np.float32)
    atk = math.exp(-1 / (0.003 * sample_rate))
    rel = math.exp(-1 / (0.120 * sample_rate))
    level = np.sqrt(np.mean(audio ** 2, axis=1) + EPS)
    val = 0.0
    for i, x in enumerate(level):
        coeff = atk if x > val else rel
        val = coeff * val + (1 - coeff) * x
        env[i] = val
    gain = np.ones_like(env)
    over = env > threshold
    gain[over] = (threshold / np.maximum(env[over], EPS)) ** (1 - 1 / ratio)
    return (audio * gain[:, None]).astype(np.float32)


def safe_limiter(audio: np.ndarray, ceiling_db: float = -1.0) -> np.ndarray:
    """Soft-knee lookahead limiter keeping true peaks under ceiling."""
    ceiling = 10 ** (ceiling_db / 20)
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    if peak <= ceiling:
        return audio
    # smooth gain reduction over 5ms window to avoid pumping
    ratio = ceiling / peak
    win = max(16, int(0.005 * SAMPLE_RATE))
    kernel = np.ones(win, dtype=np.float32) / win
    envelope = np.convolve(np.abs(audio).max(axis=1), kernel, mode="same")
    gain = np.minimum(1.0, ceiling / np.maximum(envelope, EPS))
    out = audio * gain[:, None]
    # final safety soft clip at ceiling
    return (ceiling * np.tanh(out / ceiling)).astype(np.float32)


def normalize_to_lufs(audio: np.ndarray, target_lufs: float = -14.0,
                      sample_rate: int = SAMPLE_RATE) -> np.ndarray:
    current = audio_metrics(audio, sample_rate)["lufs_est"]
    if current <= -119 or not np.isfinite(current):
        return audio
    gain = 10 ** ((target_lufs - current) / 20)
    gain = min(gain, 10 ** (6 / 20))  # max +6 dB makeup
    return safe_limiter(audio * gain)


def apply_delay(audio: np.ndarray, mix: float = 0.0, time_s: float = 0.28,
                feedback: float = 0.3, sample_rate: int = SAMPLE_RATE) -> np.ndarray:
    if mix <= 0.001:
        return audio
    d = max(1, int(time_s * sample_rate))
    wet = np.zeros_like(audio)
    chunk = d
    for start in range(0, len(audio), chunk):
        end = min(len(audio), start + chunk)
        prev_start, prev_end = start - d, end - d
        if prev_end <= 0:
            break
        src_start = max(0, prev_start)
        src = wet[src_start:prev_end] if prev_start >= 0 else np.zeros((0, 2), dtype=np.float32)
        dry = audio[src_start:prev_end]
        n = min(end - start, len(dry))
        wet[start:start + n] = dry[:n] + (feedback * src[:n] if len(src) >= n else 0)
    return (audio * (1 - mix) + wet * mix).astype(np.float32)


# --------------------------------------------------------------------------- #
# Pitch / time modification (phase vocoder + granular)
# --------------------------------------------------------------------------- #

def _stft(audio: np.ndarray, n_fft: int = FFT_SIZE, hop: int = HOP_SIZE):
    win = signal.windows.hann(n_fft, sym=False).astype(np.float32)
    frames = []
    for ch in range(audio.shape[1]):
        _, _, z = signal.stft(audio[:, ch], fs=SAMPLE_RATE, window=win,
                              nperseg=n_fft, noverlap=n_fft - hop, boundary=None)
        frames.append(z.T)
    return np.stack(frames, axis=0)  # (channels, frames, bins)


def _istft(spec: np.ndarray, n_fft: int = FFT_SIZE, hop: int = HOP_SIZE,
           expected_len: int | None = None) -> np.ndarray:
    win = signal.windows.hann(n_fft, sym=False).astype(np.float32)
    out = []
    for ch in range(spec.shape[0]):
        _, y = signal.istft(spec[ch].T, fs=SAMPLE_RATE, window=win,
                            nperseg=n_fft, noverlap=n_fft - hop, input_onesided=True)
        out.append(np.asarray(y, dtype=np.float32))
    audio = np.stack(out, axis=1)
    if expected_len is not None:
        if len(audio) < expected_len:
            audio = np.pad(audio, ((0, expected_len - len(audio)), (0, 0)))
        else:
            audio = audio[:expected_len]
    return audio


def time_stretch(audio: np.ndarray, factor: float) -> np.ndarray:
    """Phase-vocoder time stretch; factor > 1 makes audio longer."""
    factor = float(np.clip(factor, 0.25, 4.0))
    if abs(factor - 1.0) < 0.005:
        return audio
    n_fft, hop = FFT_SIZE, HOP_SIZE
    spec = _stft(audio, n_fft, hop)
    n_frames = spec.shape[1]
    out_frames = max(2, int(round(n_frames / factor)))
    freqs = np.fft.rfftfreq(n_fft, 1 / SAMPLE_RATE)
    omega = 2 * np.pi * freqs * hop / n_fft
    out = np.zeros((spec.shape[0], out_frames, spec.shape[2]), dtype=np.complex64)
    phase = np.zeros((spec.shape[0], spec.shape[2]), dtype=np.float64)
    for k in range(out_frames):
        pos = k * factor
        i0 = int(np.floor(pos))
        frac = pos - i0
        i0 = min(i0, n_frames - 1)
        i1 = min(i0 + 1, n_frames - 1)
        mag = (1 - frac) * np.abs(spec[:, i0]) + frac * np.abs(spec[:, i1])
        target_phase = (1 - frac) * np.angle(spec[:, i0]) + frac * np.angle(spec[:, i1])
        delta = target_phase - phase - omega[None, :]
        delta = delta - 2 * np.pi * np.round(delta / (2 * np.pi))
        phase = phase + omega[None, :] + delta / factor
        out[:, k] = mag * np.exp(1j * phase)
    return _istft(out, n_fft, hop, expected_len=int(round(len(audio) * factor)))


def pitch_shift(audio: np.ndarray, semitones: float, preserve_formants: bool = True) -> np.ndarray:
    """Pitch shift with formant-envelope preservation (phase vocoder + resample)."""
    if abs(semitones) < 0.01:
        return audio
    ratio = 2 ** (semitones / 12)
    stretched = time_stretch(audio, ratio)
    # Play back faster by `ratio` (polyphase rate change) -> pitch * ratio, duration / ratio
    shifted = np.asarray(
        signal.resample_poly(stretched, SAMPLE_RATE,
                             max(1, int(round(SAMPLE_RATE * ratio))), axis=0),
        dtype=np.float32,
    )
    if len(shifted) < len(audio):
        shifted = np.pad(shifted, ((0, len(audio) - len(shifted)), (0, 0)))
    else:
        shifted = shifted[:len(audio)]
    if preserve_formants:
        # Apply smoothed original/shifted spectral envelope ratio to restore formants
        n_fft, hop = FFT_SIZE, HOP_SIZE
        s_orig = _stft(audio, n_fft, hop)
        s_new = _stft(shifted, n_fft, hop)
        m = min(s_orig.shape[1], s_new.shape[1])
        win = signal.windows.hann(9, sym=True)
        win = win / win.sum()
        env_orig = signal.convolve(np.abs(s_orig[:, :m]), win[None, None, :], mode="same")
        env_new = signal.convolve(np.abs(s_new[:, :m]), win[None, None, :], mode="same")
        corr = np.clip(env_orig / np.maximum(env_new, EPS), 0.5, 2.0)
        s_new[:, :m] *= corr
        shifted = _istft(s_new, n_fft, hop, expected_len=len(audio))
    return safe_limiter(shifted)


def granular_pitch_curve(audio: np.ndarray, semitone_curve: np.ndarray,
                         hop: int = 256, grain: int = 1024) -> np.ndarray:
    """Variable pitch correction over time using overlapped granular resynthesis."""
    n = len(audio)
    if n == 0:
        return audio
    dst = np.zeros((n + grain, 2), dtype=np.float32)
    norm = np.zeros(n + grain, dtype=np.float32)
    win = signal.windows.hann(grain, sym=False).astype(np.float32)
    src_pos = 0.0
    for pos in range(0, n, hop):
        idx = min(len(semitone_curve) - 1, int((pos / n) * len(semitone_curve)))
        ratio = 2 ** (float(semitone_curve[idx]) / 12)
        ratio = float(np.clip(ratio, 0.5, 2.0))
        read_len = max(2, int(round(grain * ratio)))
        src_i = int(round(src_pos))
        seg = audio[src_i:src_i + read_len]
        if len(seg) < 4:
            break
        if len(seg) != grain:
            xi = np.linspace(0, len(seg) - 1, grain)
            seg = np.stack([np.interp(xi, np.arange(len(seg)), seg[:, c]) for c in range(2)], axis=1)
        w = win[:, None]
        dst[pos:pos + grain] += seg.astype(np.float32) * w
        norm[pos:pos + grain] += win
        src_pos += hop * ratio
        if src_pos >= n - grain:
            break
    norm = np.maximum(norm[:, None], EPS)
    return safe_limiter((dst[:n] / norm[:n]).astype(np.float32))


# --------------------------------------------------------------------------- #
# Analysis: beat grid, F0, transcription
# --------------------------------------------------------------------------- #

def onset_envelope(audio: np.ndarray, hop: int = 512) -> tuple[np.ndarray, np.ndarray]:
    mono = np.mean(audio, axis=1)
    f, t, z = signal.stft(mono, fs=SAMPLE_RATE, nperseg=FFT_SIZE, noverlap=FFT_SIZE - hop)
    mag = np.abs(z)
    flux = np.sum(np.maximum(0, np.diff(mag, axis=1)), axis=0)
    flux = np.concatenate([[0.0], flux])
    flux = (flux - np.mean(flux)) / (np.std(flux) + EPS)
    return t, np.maximum(0, flux)


def detect_beat_grid(audio: np.ndarray, bpm_hint: float | None = None) -> dict:
    t, flux = onset_envelope(audio)
    if len(flux) < 8:
        return {"bpm": bpm_hint or 120.0, "beats": [], "confidence": 0.0}
    lag_min = int(60 / 180 * SAMPLE_RATE / HOP_SIZE)
    lag_max = int(60 / 60 * SAMPLE_RATE / HOP_SIZE)
    ac = np.correlate(flux, flux, mode="full")[len(flux) - 1:]
    ac = ac / (ac[0] + EPS)
    seg = ac[lag_min:min(lag_max, len(ac))]
    lag = lag_min + int(np.argmax(seg))
    bpm = 60.0 / (lag * HOP_SIZE / SAMPLE_RATE)
    if bpm_hint and abs(bpm - bpm_hint) / bpm_hint < 0.12:
        bpm = float(bpm_hint)
    confidence = float(np.max(seg)) if len(seg) else 0.0
    period = 60.0 / bpm
    # find best phase offset
    phases = np.linspace(0, period, 32, endpoint=False)
    scores = [float(np.sum(flux[np.clip(np.round((t - p) * SAMPLE_RATE / HOP_SIZE).astype(int), 0, len(flux) - 1)]))
              for p in phases]
    phase = float(phases[int(np.argmax(scores))])
    beats = [float(x) for x in np.arange(phase, len(audio) / SAMPLE_RATE, period)]
    return {"bpm": round(float(bpm), 2), "beats": beats, "confidence": round(confidence, 3)}


def f0_contour(audio: np.ndarray, fmin: float = 65.0, fmax: float = 900.0,
               hop: int = 512, threshold: float = 0.18) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """YIN fundamental frequency estimator (dependency-free, CPU)."""
    mono = np.mean(audio, axis=1).astype(np.float64)
    frame = 2048
    if len(mono) < frame:
        mono = np.pad(mono, (0, frame - len(mono)))
    times, f0, conf = [], [], []
    window = signal.windows.hann(frame)
    tau_min = max(2, int(SAMPLE_RATE / fmax))
    tau_max = min(frame // 2, int(SAMPLE_RATE / fmin))
    # Performance: cap frames to ~15k (<= 3 min at 512 hop) so long songs stay responsive
    max_frames = 15000
    hop = max(hop, (len(mono) - frame) // max_frames)
    for start in range(0, len(mono) - frame, hop):
        seg = mono[start:start + frame] * window
        # difference function via FFT autocorrelation
        fft_n = 1 << (2 * frame - 1).bit_length()
        S = np.fft.rfft(seg, n=fft_n)
        ac = np.fft.irfft(S * np.conj(S), n=fft_n)[:frame]
        d = 2 * (ac[0] - ac[:tau_max + 1])
        d[0] = 0.0
        cmnd = np.zeros_like(d)
        running = np.cumsum(d[1:])
        cmnd[1:] = d[1:] * np.arange(1, len(d)) / np.maximum(running, EPS)
        tau = tau_min + int(np.argmin(cmnd[tau_min:]))
        score = 1.0 - float(cmnd[tau])
        if score > threshold:
            # parabolic interpolation
            if 0 < tau < len(cmnd) - 1:
                y0, y1, y2 = cmnd[tau - 1], cmnd[tau], cmnd[tau + 1]
                denom = (y0 - 2 * y1 + y2)
                shift = 0.5 * (y0 - y2) / denom if abs(denom) > EPS else 0.0
                tau_f = tau + float(np.clip(shift, -0.5, 0.5))
            else:
                tau_f = float(tau)
            freq = SAMPLE_RATE / tau_f
            if fmin <= freq <= fmax:
                times.append((start + frame / 2) / SAMPLE_RATE)
                f0.append(freq)
                conf.append(score)
            else:
                times.append((start + frame / 2) / SAMPLE_RATE)
                f0.append(0.0)
                conf.append(0.0)
        else:
            times.append((start + frame / 2) / SAMPLE_RATE)
            f0.append(0.0)
            conf.append(0.0)
    return np.array(times), np.array(f0), np.array(conf)


def hz_to_midi(freq):
    out = 69.0 + 12 * np.log2(np.maximum(freq, 1.0) / 440.0)
    return float(out) if np.isscalar(freq) else out


def midi_to_hz(midi: float) -> float:
    return 440.0 * 2 ** ((midi - 69.0) / 12)


def transcribe_notes(audio: np.ndarray, bpm: float = 120.0,
                     beats_per_bar: int = 4, min_note_s: float = 0.08) -> dict:
    """Convert monophonic/dominant F0 into quantized MIDI notes + beat grid."""
    times, f0, conf = f0_contour(audio)
    grid = detect_beat_grid(audio, bpm_hint=bpm)
    beat = 60.0 / grid["bpm"]
    notes: list[dict] = []
    cur: dict | None = None
    for t, f, c in zip(times, f0, conf):
        if f <= 0 or c < 0.25:
            if cur and t - cur["start"] >= min_note_s:
                notes.append(cur)
            cur = None
            continue
        midi = int(round(hz_to_midi(f)))
        if not (24 <= midi <= 96):
            continue
        if cur is None or cur["pitch"] != midi:
            if cur and t - cur["start"] >= min_note_s:
                notes.append(cur)
            cur = {"pitch": midi, "start": float(t), "end": float(t + beat / 8),
                   "velocity": int(np.clip(70 + 25 * c, 40, 120)), "instrument": "vocal"}
        else:
            cur["end"] = float(t + beat / 8)
            cur["velocity"] = max(cur["velocity"], int(np.clip(70 + 25 * c, 40, 120)))
    if cur and cur["end"] - cur["start"] >= min_note_s:
        notes.append(cur)
    # quantize to 1/8 beat
    grid_step = beat / 2
    for n in notes:
        n["start"] = round(round(n["start"] / grid_step) * grid_step, 4)
        n["end"] = round(max(n["start"] + grid_step, round(n["end"] / grid_step) * grid_step), 4)
    return {"notes": notes, "bpm": grid["bpm"], "beats_per_bar": beats_per_bar,
            "beat_grid": grid, "f0": {"times": times.tolist(), "hz": f0.tolist(),
                                      "confidence": conf.tolist()}}


# --------------------------------------------------------------------------- #
# Stem separation (real DSP fallback)
# --------------------------------------------------------------------------- #

def separate_stems_dsp(audio: np.ndarray) -> dict[str, np.ndarray]:
    """Harmonic/percussive + spectral band separation into 4 real stem signals."""
    n_fft, hop = 2048, 512
    win = signal.windows.hann(n_fft, sym=False)
    _, _, L = signal.stft(audio[:, 0], fs=SAMPLE_RATE, window=win, nperseg=n_fft, noverlap=n_fft - hop)
    _, _, R = signal.stft(audio[:, 1], fs=SAMPLE_RATE, window=win, nperseg=n_fft, noverlap=n_fft - hop)
    mag = np.sqrt(np.abs(L) ** 2 + np.abs(R) ** 2) + EPS
    # Median filtering along time -> harmonic; residual -> percussive
    harm = signal.medfilt(mag, kernel_size=(1, 21))
    perc = np.maximum(0.0, mag - harm)
    harm_mask = harm / (harm + perc + EPS)
    perc_mask = perc / (harm + perc + EPS)
    freqs = np.fft.rfftfreq(n_fft, 1 / SAMPLE_RATE)[:, None]
    # Bass: low harmonic energy (<200 Hz)
    low_band = np.clip((260.0 - freqs) / 160.0, 0.0, 1.0)
    bass_mask = harm_mask * low_band
    # Drums: percussive + kick/sub transient support
    drum_mask = np.clip(perc_mask + 0.35 * low_band * perc_mask, 0.0, 1.0)
    # Vocals: harmonic mid-band with strong center-channel correlation
    mid_band = np.clip((freqs - 160.0) / 180.0, 0.0, 1.0) * np.clip((4200.0 - freqs) / 1800.0, 0.0, 1.0)
    center = np.clip(1.0 - np.abs(L - R) / (np.abs(L + R) + EPS), 0.0, 1.0)
    vocal_mask = harm_mask * mid_band * (0.45 + 0.55 * center) * (1.0 - 0.6 * low_band)
    other_mask = np.clip(1.0 - np.maximum.reduce([bass_mask, drum_mask, vocal_mask]), 0.0, 1.0)
    # Invert in bounded 60s chunks to keep peak memory low on long MP3s
    out: dict[str, np.ndarray] = {
        name: np.zeros_like(audio) for name in ("vocals", "drums", "bass", "other")
    }
    chunk = 60 * SAMPLE_RATE  # STFT columns per chunk (~60s at hop 512)
    masks = {"vocals": vocal_mask, "drums": drum_mask, "bass": bass_mask, "other": other_mask}
    for c0 in range(0, L.shape[1], chunk):
        c1 = min(L.shape[1], c0 + chunk)
        t0, t1 = c0 * hop, min(len(audio), c1 * hop + n_fft)
        for name, mask in masks.items():
            l = signal.istft(L[:, c0:c1] * mask[:, c0:c1], fs=SAMPLE_RATE, window=win,
                             nperseg=n_fft, noverlap=n_fft - hop)[1]
            r = signal.istft(R[:, c0:c1] * mask[:, c0:c1], fs=SAMPLE_RATE, window=win,
                             nperseg=n_fft, noverlap=n_fft - hop)[1]
            stem = np.stack([np.asarray(l, dtype=np.float32), np.asarray(r, dtype=np.float32)], axis=1)
            n = min(len(stem), t1 - t0)
            if n > 0:
                out[name][t0:t0 + n] += stem[:n]
    for name in out:
        out[name] = safe_limiter(out[name])
    return out


# --------------------------------------------------------------------------- #
# Project mixer / offline render
# --------------------------------------------------------------------------- #

def synth_note(midi: int, duration_s: float, velocity: float = 90.0,
               sample_rate: int = SAMPLE_RATE, instrument: str = "piano") -> np.ndarray:
    """Additive virtual-instrument synth for piano-roll notes (no samples required)."""
    n = max(1, int(duration_s * sample_rate))
    t = np.arange(n, dtype=np.float32) / sample_rate
    freq = midi_to_hz(midi)
    amp = (min(127.0, max(1.0, velocity)) / 127.0) * 0.22
    ins = (instrument or "piano").lower()
    if ins == "drums":
        # MIDI drum map: <=36 kick, 38/40 snare, otherwise hi-hat/cymbal noise
        rng = np.random.default_rng(int(midi) * 977 + 13)
        noise = rng.standard_normal(n).astype(np.float32)
        if midi <= 36:
            f = 120 * np.exp(-t / 0.03) + 38
            phase = 2 * math.pi * np.cumsum(f) / sample_rate
            mono = np.sin(phase) * np.exp(-t / 0.09)
        elif midi in (38, 40):
            mono = (0.55 * np.sin(2 * math.pi * 190 * t) * np.exp(-t / 0.07)
                    + 0.45 * noise * np.exp(-t / 0.06))
        else:
            mono = noise * np.exp(-t / 0.025) * 0.55
        mono = (mono * amp * 1.4).astype(np.float32)
        return np.stack([mono, mono], axis=1)
    if ins == "guitar":
        wave = (np.sin(2 * math.pi * freq * t)
                + 0.45 * np.sin(2 * math.pi * 2 * freq * t)
                + 0.22 * np.sin(2 * math.pi * 3 * freq * t)
                + 0.1 * np.sin(2 * math.pi * 4 * freq * t))
        decay = np.exp(-t / max(0.35, duration_s * 1.1))
    elif ins == "bass":
        wave = np.sin(2 * math.pi * freq * t) + 0.4 * np.sin(2 * math.pi * 2 * freq * t)
        decay = np.exp(-t / max(1.2, duration_s * 2.0))
    elif ins in ("epiano", "synth"):
        wave = (np.sin(2 * math.pi * freq * t)
                + 0.25 * np.sin(2 * math.pi * 2 * freq * t) * np.exp(-t / 0.15)
                + (0.3 if ins == "synth" else 0.12) * np.sin(2 * math.pi * 3 * freq * t))
        decay = np.exp(-t / max(0.6, duration_s * 1.4))
    else:  # piano
        wave = (np.sin(2 * math.pi * freq * t)
                + 0.35 * np.sin(2 * math.pi * 2 * freq * t)
                + 0.12 * np.sin(2 * math.pi * 3 * freq * t)
                + 0.04 * np.sin(2 * math.pi * 4 * freq * t))
        decay = np.exp(-t / max(0.35, duration_s * 0.95))
    env = np.minimum(1.0, t / 0.006) * decay
    release = np.clip((duration_s - t) / 0.025, 0.0, 1.0)
    mono = (wave * env * release * amp).astype(np.float32)
    return np.stack([mono, mono], axis=1)


def export_midi(notes: Iterable[dict], chords: Iterable[dict] | None = None,
                lyrics: Iterable[dict] | None = None, bpm: float = 120.0,
                beats_per_bar: int = 4) -> bytes:
    """Write a standard type-1 MIDI file (480 ticks/quarter) with notes, chords & lyrics."""
    tpq = 480
    tempo = int(round(60_000_000 / max(40.0, float(bpm))))

    def vlq(v: int) -> bytes:
        v = max(0, int(v))
        out = [v & 0x7F]
        v >>= 7
        while v:
            out.append((v & 0x7F) | 0x80)
            v >>= 7
        return bytes(reversed(out))

    def meta(mtype: int, payload: bytes, tick: int) -> bytes:
        return vlq(tick) + bytes([0xFF, mtype]) + vlq(len(payload)) + payload

    def sec_to_ticks(sec: float) -> int:
        return int(round(float(sec) * bpm / 60.0 * tpq))

    events: list[tuple[int, int, bytes]] = []
    events.append((0, 0, meta(0x51, tempo.to_bytes(3, "big"), 0)))
    events.append((0, 0, meta(0x58, bytes([beats_per_bar, 2, 24, 8]), 0)))
    for n in notes:
        s = sec_to_ticks(n.get("start", 0.0))
        e = max(s + 1, sec_to_ticks(n.get("end", float(n.get("start", 0.0)) + 0.25)))
        p = int(np.clip(int(n.get("pitch", 60)), 0, 127))
        v = int(np.clip(int(n.get("velocity", 90)), 1, 127))
        ch = 1 if (n.get("instrument") or "") == "bass" else 0
        events.append((s, 1, bytes([0x90 | ch, p, v])))
        events.append((e, 0, bytes([0x80 | ch, p, 0])))
    for c in (chords or []):
        events.append((sec_to_ticks(c.get("start", 0.0)), 2,
                       meta(0x05, str(c.get("name", "")).encode("utf-8"), 0)))
    for l in (lyrics or []):
        events.append((sec_to_ticks(l.get("start", 0.0)), 2,
                       meta(0x05, str(l.get("text", "")).encode("utf-8"), 0)))
    events.sort(key=lambda x: (x[0], x[1]))
    tracks = [b"MTrk" + (len(b"".join(e[2] for e in events)) + 4).to_bytes(4, "big")
              + b"".join(e[2] for e in events) + vlq(0) + b"\xFF\x2F\x00"]
    header = b"MThd" + (6).to_bytes(4, "big") + (1).to_bytes(2, "big") + (1).to_bytes(2, "big") + tpq.to_bytes(2, "big")
    return header + tracks[0]


def mix_clips(clips: Iterable[dict], tracks: Iterable[dict], master: dict,
              load_asset: Callable[[str], np.ndarray | None],
              duration_s: float | None = None,
              notes: Iterable[dict] | None = None,
              chords: Iterable[dict] | None = None,
              bpm: float = 120.0,
              sample_rate: int = SAMPLE_RATE) -> np.ndarray:
    """Offline render of timeline clips with per-track and master processing."""
    track_map = {t["id"]: t for t in tracks}
    active_solos = {t["id"] for t in tracks if t.get("solo")}
    max_len = int((duration_s or 0.0) * sample_rate)
    mix = np.zeros((max(1, max_len), 2), dtype=np.float32)
    track_buffers: dict[str, np.ndarray] = {}

    for clip in clips:
        tid = clip.get("track_id")
        track = track_map.get(tid)
        if not track:
            continue
        if track.get("mute") or (active_solos and tid not in active_solos):
            continue
        src = None
        if clip.get("asset_id"):
            src = load_asset(clip["asset_id"])
        if src is None:
            continue
        start = max(0.0, float(clip.get("start", 0.0)))
        offset = max(0.0, float(clip.get("offset", 0.0)))
        dur = float(clip.get("duration", len(src) / sample_rate - offset))
        req_start = int(round(start * sample_rate))
        src_start = int(round(offset * sample_rate))
        count = int(round(max(0.0, dur) * sample_rate))
        seg = src[src_start:src_start + count]
        if len(seg) == 0:
            continue
        need = req_start + len(seg)
        if need > len(mix):
            mix = np.pad(mix, ((0, need - len(mix)), (0, 0)))
        gain = float(track.get("volume", 1.0)) * float(clip.get("gain", 1.0))
        # clip fades
        fi = int(float(clip.get("fade_in", 0.0)) * sample_rate)
        fo = int(float(clip.get("fade_out", 0.0)) * sample_rate)
        if fi > 0:
            seg = seg.copy()
            seg[:min(fi, len(seg))] *= np.linspace(0, 1, min(fi, len(seg)), dtype=np.float32)[:, None]
        if fo > 0:
            seg = seg.copy()
            seg[-min(fo, len(seg)):] *= np.linspace(1, 0, min(fo, len(seg)), dtype=np.float32)[:, None]
        buf = track_buffers.setdefault(tid, np.zeros_like(mix))
        buf[req_start:req_start + len(seg)] += seg * gain

    # built-in synth notes (piano roll)
    note_list = list(notes or [])
    if chords and not any(str(n.get("id", "")).startswith(("bass_", "pad_")) for n in note_list):
        # render chord chart directly if accompaniment notes were not generated yet
        CHORD_TONES = {
            "Em": (40, [52, 55, 59]), "Em7": (40, [52, 55, 59, 62]), "G": (43, [55, 59, 62]),
            "Am": (45, [57, 60, 64]), "Am7": (45, [57, 60, 64, 67]), "D": (50, [54, 57, 62]),
            "B7": (47, [51, 54, 57, 59]), "Bm": (47, [50, 54, 59]),
            "F#m7b5": (42, [49, 52, 54, 57]), "C": (48, [52, 55, 60]),
        }
        for c in chords:
            spec = CHORD_TONES.get(str(c.get("name", "")).strip())
            if not spec:
                continue
            start = float(c.get("start", 0.0))
            dur = max(0.1, float(c.get("end", start + 1.0)) - start)
            note_list.append({"pitch": spec[0], "start": start, "end": start + dur * 0.95,
                              "velocity": 92, "instrument": "bass"})
            for j, p in enumerate(spec[1]):
                note_list.append({"pitch": p, "start": start + j * 0.03,
                                  "end": start + dur * 0.85, "velocity": 74, "instrument": "epiano"})
    swing = float(master.get("swing", 0.0))
    beat = 60.0 / max(40.0, float(bpm))
    for n in note_list:
        raw_start = max(0.0, float(n.get("start", 0.0)))
        eighth = round(raw_start / (beat / 2))
        start = raw_start + swing * (beat / 2) * 0.45 if swing > 0 and eighth % 2 == 1 else raw_start
        dur = max(0.03, float(n.get("end", raw_start + 0.25)) - raw_start)
        s = synth_note(int(n.get("pitch", 60)), dur, float(n.get("velocity", 90)),
                       sample_rate, str(n.get("instrument", "piano")))
        i0 = int(round(start * sample_rate))
        need = i0 + len(s)
        if need > len(mix):
            mix = np.pad(mix, ((0, need - len(mix)), (0, 0)))
        mix[i0:need] += s

    # per-track processing
    for tid, buf in track_buffers.items():
        if len(buf) < len(mix):
            buf = np.pad(buf, ((0, len(mix) - len(buf)), (0, 0)))
        t = track_map[tid]
        buf = shelf_eq(buf, float(t.get("eq_low", 0)), float(t.get("eq_high", 0)))
        buf = apply_delay(buf, float(t.get("delay", 0)))
        buf = simple_reverb(buf, float(t.get("reverb", 0)))
        pan = float(np.clip(t.get("pan", 0.0), -1.0, 1.0))
        l_gain = math.cos((pan + 1) * math.pi / 4)
        r_gain = math.sin((pan + 1) * math.pi / 4)
        buf = buf * np.array([l_gain, r_gain], dtype=np.float32)[None, :]
        mix += buf

    # master chain
    mix = shelf_eq(mix, float(master.get("eq_low", 0)), float(master.get("eq_high", 0)),
                   float(master.get("eq_mid", 0)))
    comp_amount = float(master.get("compression", 0.25))
    if "ratio" in master:
        # Ozone-style ratio/threshold mapped into the existing compressor envelope
        ratio = float(master.get("ratio", 3.0))
        comp_amount = max(comp_amount, min(1.0, (ratio - 1.0) / 10.0))
    mix = compressor(mix, comp_amount)
    mix = simple_reverb(mix, float(master.get("reverb", 0)) * 0.35)
    mix = mix * float(master.get("volume", 1.0))
    if master.get("normalize", True):
        mix = normalize_to_lufs(mix, float(master.get("target_lufs", -14.0)))
    return safe_limiter(mix, float(master.get("ceiling_db", -1.0)))
