/** Canvas drawing for the Master panel, and its one frame loop. Nothing here goes through React. */
import { useEffect, type RefObject } from "react";
import { HISTORY_BLOCKS, type MasterTaps } from "../../engine/master-meter";
import { BAND_COUNT, BAND_HZ } from "../../engine/spectrum";
import { useStudio } from "../../state/store";
import { canvasTheme, rgba } from "../theme";

/** diagnostics: tests check that drawing stops when nobody can see it */
export const drawStats = { frames: 0 };

/** Call `draw` every frame while `ref` is on screen and the window visible (four times a second with reduced motion). */
export function useDrawLoop(ref: RefObject<HTMLElement | null>, draw: (dtSec: number, calm: boolean) => void): void {
  useEffect(() => {
    let raf = 0, last = 0, visible = true;
    const io = new IntersectionObserver((es) => { visible = es.some((e) => e.isIntersecting); });
    io.observe(ref.current!);
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      const calm = useStudio.getState().reducedMotion || matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (!visible || document.hidden || (calm && t - last < 250)) return;
      draw(Math.min(0.25, (t - last) / 1000), calm);
      last = t;
      drawStats.frames++;
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); io.disconnect(); };
  }, [ref, draw]);
}

/** Match the canvas to its size on screen; returns its context, scaled to CSS pixels. */
export function fit(canvas: HTMLCanvasElement): { g: CanvasRenderingContext2D; w: number; h: number } {
  const dpr = Math.min(2, window.devicePixelRatio || 1), w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const g = canvas.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.font = "10px system-ui, sans-serif";
  return { g, w, h };
}

const LOUD_TOP = -3, LOUD_BOTTOM = -39;

/** The last minute: short-term loudness, momentary behind it, the target and the reference as lines. */
export function drawHistory(canvas: HTMLCanvasElement, history: { short: number; momentary: number }[], target: number, reference: number | null): void {
  const { g, w, h } = fit(canvas), t = canvasTheme();
  const y = (l: number) => ((LOUD_TOP - Math.max(LOUD_BOTTOM, Math.min(LOUD_TOP, l))) / (LOUD_TOP - LOUD_BOTTOM)) * h;
  const x = (i: number) => w - ((history.length - 1 - i) / (HISTORY_BLOCKS - 1)) * w;
  g.clearRect(0, 0, w, h);
  g.fillStyle = "rgba(160,175,220,.5)";
  for (const l of [-9, -18, -27]) { g.globalAlpha = 0.25; g.fillRect(0, y(l), w, 1); g.globalAlpha = 1; g.fillText(String(l), 3, y(l) - 3); }
  const line = (key: "short" | "momentary") => {
    g.beginPath();
    let on = false;
    history.forEach((p, i) => { if (!Number.isFinite(p[key])) { on = false; return; } if (on) g.lineTo(x(i), y(p[key])); else g.moveTo(x(i), y(p[key])); on = true; });
    g.stroke();
  };
  g.lineWidth = 1; g.strokeStyle = rgba(t.accentRgb, 0.35); line("momentary");
  g.lineWidth = 2; g.strokeStyle = t.accent; line("short");
  const mark = (l: number, colour: string, label: string) => {
    g.setLineDash([5, 4]); g.strokeStyle = colour; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, y(l)); g.lineTo(w, y(l)); g.stroke(); g.setLineDash([]);
    g.fillStyle = colour; g.textAlign = "right"; g.fillText(label, w - 4, y(l) - 3); g.textAlign = "left";
  };
  if (reference !== null && Number.isFinite(reference)) mark(reference, t.yellow, "Reference");
  mark(target, t.cyan, "Target");
}

/** Left against right, turned so that mono is a vertical line and width spreads sideways. */
export function drawScope(canvas: HTMLCanvasElement, l: Float32Array, r: Float32Array, calm: boolean): void {
  const { g, w, h } = fit(canvas), t = canvasTheme(), cx = w / 2, cy = h / 2, size = Math.min(w, h) / 2 - 4;
  if (calm) g.clearRect(0, 0, w, h);
  else { g.globalCompositeOperation = "destination-out"; g.fillStyle = "rgba(0,0,0,.28)"; g.fillRect(0, 0, w, h); g.globalCompositeOperation = "source-over"; }
  g.strokeStyle = "rgba(160,175,220,.16)"; g.lineWidth = 1;
  g.beginPath(); g.moveTo(cx, cy - size); g.lineTo(cx + size, cy); g.lineTo(cx, cy + size); g.lineTo(cx - size, cy); g.closePath();
  g.moveTo(cx - size / 2, cy - size / 2); g.lineTo(cx + size / 2, cy + size / 2); g.moveTo(cx + size / 2, cy - size / 2); g.lineTo(cx - size / 2, cy + size / 2); g.stroke();
  g.fillStyle = rgba(t.accentRgb, 0.75);
  for (let i = 0; i < l.length; i += 2) {
    const a = l[i]!, b = r[i]!;
    if (a || b) g.fillRect(cx + ((b - a) / 2) * size - 0.5, cy - ((a + b) / 2) * size - 0.5, 1.5, 1.5);
  }
}

/** Live band levels with peak hold. Tilted 1.5 dB per octave on top of the octave bands, so a balanced mix looks level. */
export class SpectrumView {
  /** sixth-octave levels, dB, smoothed over about a second and a half: what the reference is lined up with */
  readonly average = new Float32Array(BAND_COUNT).fill(-140);
  private peaks = new Float32Array(BAND_COUNT).fill(-140);

  reset(): void { this.average.fill(-140); this.peaks.fill(-140); }

  draw(canvas: HTMLCanvasElement, bands: Float32Array, reference: Float32Array | null, dt: number, playing: boolean): void {
    const { g, w, h } = fit(canvas), t = canvasTheme(), step = w / BAND_COUNT, base = h - 13;
    const tilt = (b: number) => 1.5 * Math.log2(BAND_HZ[b]! / 1000);
    const y = (db: number, b: number) => Math.max(0, Math.min(base, ((-6 - (db + tilt(b))) / 72) * base));
    g.clearRect(0, 0, w, h);
    g.fillStyle = "rgba(160,175,220,.55)";
    for (const [hz, label] of [[50, "50"], [100, "100"], [200, "200"], [500, "500"], [1000, "1k"], [2000, "2k"], [5000, "5k"], [10000, "10k"]] as const) {
      const x = (Math.log2(hz / 20) * 6 + 0.5) * step;
      g.globalAlpha = 0.2; g.fillRect(x, 0, 1, base); g.globalAlpha = 1; g.fillText(label, x - 6, h - 2);
    }
    const heard = playing ? Math.min(1, dt / 1.5) : 0;
    const fill = g.createLinearGradient(0, 0, 0, base);
    fill.addColorStop(0, rgba(t.accentRgb, 0.95)); fill.addColorStop(1, rgba(t.accentRgb, 0.25));
    for (let b = 0; b < BAND_COUNT; b++) {
      const v = bands[b]!, top = y(v, b);
      this.average[b] = this.average[b]! < -139 ? (heard ? v : -140) : this.average[b]! + (v - this.average[b]!) * heard;
      this.peaks[b] = Math.max(v, this.peaks[b]! - 8 * dt);
      g.fillStyle = fill; g.fillRect(b * step + 0.5, top, step - 1, base - top);
      const p = y(this.peaks[b]!, b);
      if (p < base - 1) { g.fillStyle = t.text; g.globalAlpha = 0.7; g.fillRect(b * step + 0.5, p, step - 1, 1.5); g.globalAlpha = 1; }
    }
    if (reference && this.average[30]! > -139) {
      const mean = (x: Float32Array) => { let s = 0; for (let b = 14; b < 48; b++) s += x[b]!; return s / 34; }; // 100 Hz to 4.5 kHz
      const shift = mean(this.average) - mean(reference);
      g.strokeStyle = t.yellow; g.lineWidth = 1.5; g.beginPath();
      for (let b = 0; b < BAND_COUNT; b++) g.lineTo((b + 0.5) * step, y(reference[b]! + shift, b));
      g.stroke();
    }
  }
}

/** newest power per bin from the fine analyser */
export function readPower(taps: MasterTaps, db: Float32Array<ArrayBuffer>, power: Float32Array): void {
  taps.fine.getFloatFrequencyData(db);
  for (let k = 0; k < db.length; k++) power[k] = db[k]! > -200 ? 10 ** (db[k]! / 10) : 0;
}
