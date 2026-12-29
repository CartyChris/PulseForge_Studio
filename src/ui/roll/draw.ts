/** Canvas drawing for the piano roll and its lane. Only what is on screen is drawn; both return how many notes that was. */
import type { Note } from "../../../shared/project";
import { inScale, ticksPerBar, ticksPerBeat, type TimeSignature } from "../../../shared/time";
import { spellMidi } from "../../../shared/chord-name";
import { laneHeight, type Lane } from "../../../shared/rolltools";
import { canvasTheme, rgba } from "../theme";
import { KEYS_W, visibleNotes, type View } from "./geometry";

export interface Scene {
  view: View;
  rows: number[];
  rowOf: (pitch: number) => number;
  notes: Note[];
  selected: Set<string>;
  ghosts: Array<{ notes: Note[]; rgb: [number, number, number]; outline: boolean }>;
  patternTicks: number;
  sig: TimeSignature;
  /** snap grid in ticks */
  grid: number;
  key: string; scaleName: string; rootPc: number; scale: number[];
  locked: boolean;
  box: { a: { tick: number; row: number }; b: { tick: number; row: number } } | null;
  knife: { a: { tick: number; row: number }; b: { tick: number; row: number } } | null;
  cursor: { tick: number; pitch: number } | null;
}

const SELECTED: [number, number, number] = [255, 209, 102];

/** Match the canvas to its size on screen at the display's real pixel density. */
export function sizeCanvas(canvas: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D | null {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const pw = Math.max(1, Math.round(w * dpr)), ph = Math.max(1, Math.round(h * dpr));
  if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; canvas.style.width = `${w}px`; canvas.style.height = `${h}px`; }
  const ctx = canvas.getContext("2d");
  ctx?.setTransform(pw / Math.max(1, w), 0, 0, ph / Math.max(1, h), 0, 0);
  ctx?.clearRect(0, 0, w, h);
  return ctx;
}

/** Vertical lines worth drawing at this zoom: sixteenths, beats, bars, each only when it has room. */
function gridLines(s: Scene): Array<[tick: number, strength: 0 | 1 | 2]> {
  const bar = ticksPerBar(s.sig), beat = ticksPerBeat(s.sig), { pxPerTick: k } = s.view;
  const step = [...new Set([s.grid >= 12 ? Math.min(s.grid, beat) : 24, 24, beat, bar])].sort((a, b) => a - b).find((g) => g * k >= 7) ?? bar * Math.ceil(7 / (bar * k));
  const out: Array<[number, 0 | 1 | 2]> = [];
  const end = Math.min(s.patternTicks, (s.view.scrollX + s.view.w) / k);
  for (let t = Math.floor(s.view.scrollX / k / step) * step; t <= end + 0.01; t += step) out.push([t, t % bar === 0 ? 2 : t % beat === 0 ? 1 : 0]);
  return out;
}

export function drawRoll(canvas: HTMLCanvasElement, s: Scene): number {
  const { view: v, rows, rowOf } = s;
  const W = v.w + KEYS_W;
  const ctx = sizeCanvas(canvas, W, v.h);
  if (!ctx) return 0;
  const th = canvasTheme();
  const X = (tick: number) => KEYS_W + tick * v.pxPerTick - v.scrollX;
  const Y = (row: number) => row * v.rowH - v.scrollY;
  const r0 = Math.max(0, Math.floor(v.scrollY / v.rowH)), r1 = Math.min(rows.length - 1, Math.floor((v.scrollY + v.h) / v.rowH));

  ctx.save();
  ctx.beginPath();
  ctx.rect(KEYS_W, 0, v.w, v.h);
  ctx.clip();
  for (let r = r0; r <= r1; r++) {
    const p = rows[r]!;
    const isIn = inScale(p, s.rootPc, s.scale), root = (((p - s.rootPc) % 12) + 12) % 12 === 0;
    ctx.fillStyle = root ? th.bg3 : isIn ? th.bg2 : th.bg1;
    ctx.fillRect(KEYS_W, Y(r), v.w, v.rowH);
    if (s.locked && !isIn) { ctx.fillStyle = "rgba(0,0,0,0.42)"; ctx.fillRect(KEYS_W, Y(r), v.w, v.rowH); }
  }
  ctx.fillStyle = "rgba(0,0,0,0.35)";
  if (v.rowH >= 8) for (let r = r0; r <= r1; r++) ctx.fillRect(KEYS_W, Y(r + 1) - 1, v.w, 1);
  ctx.font = "600 9px ui-monospace, monospace";
  ctx.textBaseline = "top";
  const bar = ticksPerBar(s.sig);
  for (const [t, strength] of gridLines(s)) {
    const x = Math.round(X(t));
    ctx.fillStyle = strength === 2 ? "rgba(255,255,255,0.17)" : strength === 1 ? "rgba(255,255,255,0.085)" : "rgba(255,255,255,0.035)";
    ctx.fillRect(x, 0, 1, v.h);
    if (strength === 2 && t < s.patternTicks) { ctx.fillStyle = "rgba(255,255,255,0.4)"; ctx.fillText(String(Math.round(t / bar) + 1), x + 4, 4); }
  }
  const endX = X(s.patternTicks);
  if (endX < W) { // past the end of the pattern nothing plays
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    ctx.fillRect(endX, 0, W - endX, v.h);
    ctx.fillStyle = rgba(th.accentRgb, 0.7);
    ctx.fillRect(endX, 0, 1.5, v.h);
  }

  let drawn = 0;
  for (const g of s.ghosts) {
    ctx.fillStyle = rgba(g.rgb, 0.22);
    ctx.strokeStyle = rgba(g.rgb, 0.6);
    for (const n of visibleNotes(g.notes, v, rowOf)) {
      drawn++;
      const w = Math.max(3, n.lengthTicks * v.pxPerTick - 1), y = Y(rowOf(n.pitch)) + 1;
      if (g.outline) ctx.strokeRect(X(n.startTick) + 0.5, y + 0.5, w - 1, v.rowH - 3);
      else ctx.fillRect(X(n.startTick), y, w, v.rowH - 2);
    }
  }

  const seen = visibleNotes(s.notes, v, rowOf);
  drawn += seen.length;
  const rich = seen.length < 400; // glow and names cost far more than the notes themselves
  const h = v.rowH - 2;
  for (const pass of [false, true]) for (const n of seen) { // the selection lies on top
    const sel = s.selected.has(n.id);
    if (sel !== pass) continue;
    const x = X(n.startTick), y = Y(rowOf(n.pitch)) + 1, w = Math.max(4, n.lengthTicks * v.pxPerTick - 1);
    const base: [number, number, number] = sel ? SELECTED : th.accentRgb;
    if (!rich && !sel && !n.muted && !n.slide) { // a wall of notes: plain bars, a fraction of the work
      ctx.fillStyle = rgba(base, 0.42 + n.velocity * 0.58 * (0.45 + 0.55 * n.probability));
      ctx.fillRect(x, y, w, h);
      continue;
    }
    ctx.beginPath();
    ctx.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, Math.min(3, h / 3));
    if (n.muted) {
      ctx.fillStyle = "rgba(140,148,166,0.10)"; ctx.fill();
      ctx.strokeStyle = sel ? rgba(SELECTED, 0.9) : "rgba(160,168,186,0.55)";
      ctx.setLineDash([3, 3]); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = "rgba(160,168,186,0.55)"; ctx.fillRect(x + 3, y + h / 2 - 0.5, Math.max(0, w - 6), 1);
      continue;
    }
    if (rich) { ctx.shadowColor = rgba(base, 0.55); ctx.shadowBlur = sel ? 10 : 5; }
    ctx.fillStyle = rgba(base, (n.slide ? 0.2 : 0.42) + n.velocity * (n.slide ? 0.25 : 0.58) * (0.45 + 0.55 * n.probability));
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = sel ? "#fff3c4" : n.slide ? rgba(base, 0.95) : rgba([base[0] * 0.55, base[1] * 0.55, base[2] * 0.55], 1);
    ctx.stroke();
    if (n.slide) { // a triangle climbing towards the pitch it slides to
      const tw = Math.min(w - 2, h * 1.3);
      ctx.fillStyle = sel ? "#fff3c4" : rgba(base, 1);
      ctx.beginPath(); ctx.moveTo(x + 2, y + h - 2); ctx.lineTo(x + 1 + tw, y + h - 2); ctx.lineTo(x + 1 + tw, y + 2); ctx.closePath(); ctx.fill();
    } else if (rich) {
      ctx.fillStyle = "rgba(255,255,255,0.28)"; ctx.fillRect(x + 2, y + 1, Math.max(0, w - 4), 1);
      if (w > 12) { ctx.fillStyle = "rgba(0,0,0,0.3)"; ctx.fillRect(x + w - 4, y + 2, 2, h - 4); }
      if (w > 30 && h >= 11) {
        ctx.fillStyle = "rgba(10,8,6,0.78)"; ctx.font = "700 9px ui-sans-serif, system-ui"; ctx.textBaseline = "middle";
        ctx.fillText(spellMidi(n.pitch, s.key, s.scaleName) + (n.probability < 1 && w > 62 ? ` ${Math.round(n.probability * 100)}%` : ""), x + 4, y + h / 2 + 0.5);
      }
    }
  }

  if (s.box) {
    const { a, b } = s.box;
    const x = X(Math.min(a.tick, b.tick)), y = Y(Math.min(a.row, b.row)), w = Math.abs(a.tick - b.tick) * v.pxPerTick, bh = Math.abs(a.row - b.row) * v.rowH;
    ctx.fillStyle = "rgba(62,198,255,0.08)"; ctx.fillRect(x, y, w, bh);
    ctx.strokeStyle = th.cyan; ctx.setLineDash([4, 3]); ctx.strokeRect(x, y, w, bh); ctx.setLineDash([]);
  }
  if (s.knife) {
    ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(X(s.knife.a.tick), Y(s.knife.a.row)); ctx.lineTo(X(s.knife.b.tick), Y(s.knife.b.row)); ctx.stroke();
    ctx.lineWidth = 1;
  }
  if (s.cursor) {
    const r = rowOf(s.cursor.pitch);
    ctx.strokeStyle = th.cyan; ctx.lineWidth = 2;
    ctx.strokeRect(X(s.cursor.tick), Y(r) + 1, Math.max(8, Math.max(12, s.grid) * v.pxPerTick), v.rowH - 2);
    ctx.lineWidth = 1;
  }
  ctx.restore();

  // the keyboard on the left
  ctx.fillStyle = "#10141f";
  ctx.fillRect(0, 0, KEYS_W, v.h);
  const folded = rows.length < 88;
  ctx.textBaseline = "middle";
  for (let r = r0; r <= r1; r++) {
    const p = rows[r]!, black = [1, 3, 6, 8, 10].includes(p % 12), y = Y(r);
    ctx.fillStyle = black ? "#0a0d14" : "#1d2436";
    ctx.fillRect(0, y, KEYS_W - 1, v.rowH - (v.rowH >= 8 ? 1 : 0.5));
    if (inScale(p, s.rootPc, s.scale) && s.scale.length < 12) {
      ctx.fillStyle = (((p - s.rootPc) % 12) + 12) % 12 === 0 ? th.accent : "rgba(255,255,255,0.16)";
      ctx.fillRect(KEYS_W - 4, y + 1, 2, v.rowH - 3);
    }
    const isC = p % 12 === 0;
    if (!isC && !(v.rowH >= 12 && (folded || v.rowH >= 17))) continue;
    ctx.fillStyle = isC ? th.text : "#8d97ab";
    ctx.font = `${isC ? 700 : 500} ${Math.min(11, Math.max(8, v.rowH - 3))}px ui-sans-serif, system-ui`;
    ctx.fillText(isC ? `C${p / 12 - 1}` : spellMidi(p, s.key, s.scaleName), 6, y + v.rowH / 2);
  }
  return drawn;
}

export const LANE_H = 90;
/** The lane under the roll: velocity and chance rise from the bottom, pan swings around the middle. */
export function drawLane(canvas: HTMLCanvasElement, s: Pick<Scene, "view" | "notes" | "selected" | "patternTicks">, lane: Lane): number {
  const { view: v } = s;
  const ctx = sizeCanvas(canvas, v.w, LANE_H);
  if (!ctx) return 0;
  const th = canvasTheme();
  ctx.fillStyle = "rgba(255,255,255,0.08)";
  for (const f of lane === "pan" ? [0.5] : [0.25, 0.5, 0.75]) ctx.fillRect(0, 4 + (LANE_H - 8) * f, v.w, 1);
  const t0 = (v.scrollX - 10) / v.pxPerTick, t1 = (v.scrollX + v.w) / v.pxPerTick;
  let drawn = 0;
  for (const pass of [false, true]) for (const n of s.notes) {
    if (n.startTick < t0 || n.startTick > t1 || s.selected.has(n.id) !== pass) continue;
    drawn++;
    const x = n.startTick * v.pxPerTick - v.scrollX, w = Math.max(3, Math.min(7, n.lengthTicks * v.pxPerTick - 1));
    const y = laneY(laneHeight(n, lane));
    const from = lane === "pan" ? laneY(0.5) : LANE_H - 4;
    ctx.globalAlpha = n.muted ? 0.3 : pass ? 1 : 0.75;
    ctx.fillStyle = pass ? "#ffd166" : lane === "velocity" ? th.accent : lane === "pan" ? th.cyan : "#7ee0a0";
    ctx.fillRect(x, Math.min(y, from), 2, Math.max(1, Math.abs(from - y)));
    ctx.fillRect(x - 1, y - 2, w + 1, 4); // the handle
  }
  ctx.globalAlpha = 1;
  return drawn;
}
/** lane height 0..1 ↔ pixels */
export const laneY = (h: number) => LANE_H - 4 - h * (LANE_H - 8);
export const laneH = (y: number) => (LANE_H - 4 - y) / (LANE_H - 8);
