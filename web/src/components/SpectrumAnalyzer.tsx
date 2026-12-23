import { useEffect, useRef, useState } from "react";
import { player, type MeterValue } from "../audio";

export function SpectrumAnalyzer() {
  const ref = useRef<HTMLCanvasElement>(null);
  const [meter, setMeter] = useState<MeterValue>({ peak: 0, rms: 0, peakDb: -120, rmsDb: -120, lufsEst: -120 });

  useEffect(() => {
    let raf = 0, last = 0;
    const draw = (ts = 0) => {
      const cv = ref.current;
      if (cv) {
        const rect = cv.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        if (cv.width !== Math.floor(rect.width * dpr) || cv.height !== Math.floor(rect.height * dpr)) {
          cv.width = Math.floor(rect.width * dpr); cv.height = Math.floor(rect.height * dpr);
        }
        const ctx = cv.getContext("2d");
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          const w = rect.width, h = rect.height;
          ctx.clearRect(0, 0, w, h);
          ctx.fillStyle = "rgba(0,0,0,0.35)"; ctx.fillRect(0, 0, w, h);
          // grid + dB labels
          ctx.strokeStyle = "rgba(255,255,255,0.06)"; ctx.fillStyle = "rgba(255,255,255,0.25)";
          ctx.font = "8px monospace";
          [0, 0.25, 0.5, 0.75, 1].forEach((f, i) => {
            const y = f * h;
            ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
            ctx.fillText(`${0 - i * 18}dB`, 3, y + 9);
          });
          [50, 120, 300, 800, 2000, 6000, 12000].forEach((hz) => {
            const x = Math.log10(hz / 40) / Math.log10(20000 / 40) * w;
            ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
            ctx.fillText(hz >= 1000 ? `${hz / 1000}k` : `${hz}`, x + 2, h - 3);
          });
          // spectrum fill
          const data = player.frequencyData();
          const n = data.length;
          const grad = ctx.createLinearGradient(0, h, 0, 0);
          grad.addColorStop(0, "rgba(56,189,248,0.18)");
          grad.addColorStop(0.55, "rgba(74,210,149,0.5)");
          grad.addColorStop(0.9, "rgba(255,91,122,0.85)");
          ctx.beginPath(); ctx.moveTo(0, h);
          for (let i = 0; i < n; i++) {
            const hz = i / n * 22050;
            const x = Math.min(w, Math.max(0, Math.log10(Math.max(40, hz) / 40) / Math.log10(20000 / 40) * w));
            const y = h - (data[i] / 255) * h * 0.92;
            ctx.lineTo(x, y);
          }
          ctx.lineTo(w, h); ctx.closePath();
          ctx.fillStyle = grad; ctx.fill();
          ctx.strokeStyle = "#4ad295"; ctx.lineWidth = 1.2; ctx.stroke();
          // peak/RMS bars
          const m = player.meter();
          const pct = Math.max(0, Math.min(100, (m.peakDb + 60) / 60 * 100));
          ctx.fillStyle = "rgba(255,255,255,0.08)"; ctx.fillRect(w - 22, 8, 5, h - 16);
          ctx.fillStyle = m.peakDb > -1 ? "#ff5b7a" : "#4ad295";
          ctx.fillRect(w - 22, 8 + (h - 16) * (1 - pct / 100), 5, (h - 16) * pct / 100);
        }
      }
      if (ts - last > 150) { setMeter(player.meter()); last = ts; }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="studio-card p-4 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wider text-[#aaacb9]">Spectrum Analyzer (FFT)</span>
        <div className="flex gap-3 text-[10px] font-mono">
          <span>Peak <b className={meter.peakDb > -1 ? "text-[#ff5b7a]" : "text-white"}>{meter.peakDb.toFixed(1)}</b></span>
          <span>RMS <b className="text-white">{meter.rmsDb.toFixed(1)}</b></span>
          <span>LUFS~ <b className="text-[#4ad295]">{meter.lufsEst.toFixed(1)}</b></span>
        </div>
      </div>
      <canvas ref={ref} className="w-full h-36 rounded-lg" />
    </div>
  );
}
