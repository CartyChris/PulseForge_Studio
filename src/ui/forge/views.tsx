/** Forge's pictures: the stacked wave, the filter curve, an envelope and an LFO. Each one can be dragged. */
import { useEffect, useRef, type MutableRefObject, type PointerEvent as Drag } from "react";
import type { ForgeNow } from "../../engine/forge";
import { SHAPE_POINTS, tableShape, type ForgeCore } from "../../engine/forge/core";
import { forgeParam, fromKnob, showValue, toKnob } from "../../engine/forge/params";

type P = Record<string, number>;
export type Live = MutableRefObject<ForgeNow | null>;
type Set = (patch: P) => void;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

interface Ink { g: CanvasRenderingContext2D; w: number; h: number; accent: string; cyan: string; line: string; dim: string }

/** Draw now, on every change, and up to 30 times a second while a note is sounding. */
function useDrawing(draw: (ink: Ink, now: ForgeNow | null) => void, live?: Live) {
  const ref = useRef<HTMLCanvasElement>(null), latest = useRef(draw), stale = useRef(true);
  latest.current = draw; stale.current = true;
  useEffect(() => {
    let raf = 0, last = 0, was: ForgeNow | null = null;
    const loop = (ts: number) => {
      raf = requestAnimationFrame(loop);
      const c = ref.current, now = live?.current ?? null;
      if (!c || document.hidden || ts - last < 30) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1), W = Math.round(c.clientWidth * dpr), H = Math.round(c.clientHeight * dpr);
      if (!W || !H) return;
      if (!stale.current && now === was && c.width === W && c.height === H) return;
      last = ts; was = now; stale.current = false;
      if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
      const g = c.getContext("2d");
      if (!g) return;
      const css = getComputedStyle(c), v = (n: string) => css.getPropertyValue(n).trim();
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      latest.current({ g, w: W / dpr, h: H / dpr, accent: v("--ember"), cyan: v("--cyan"), line: v("--line2"), dim: v("--dim") }, now);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [live]);
  return ref;
}

/** Drag anywhere on the picture: calls back with 0..1 across and 0..1 up. */
function dragging(move: (x: number, y: number, first: boolean) => void) {
  const at = (e: Drag<HTMLCanvasElement>, first: boolean) => { const r = e.currentTarget.getBoundingClientRect(); move(clamp01((e.clientX - r.left) / r.width), clamp01(1 - (e.clientY - r.top) / r.height), first); };
  return {
    onPointerDown: (e: Drag<HTMLCanvasElement>) => { e.currentTarget.setPointerCapture(e.pointerId); at(e, true); },
    onPointerMove: (e: Drag<HTMLCanvasElement>) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) at(e, false); },
  };
}

export function WaveView({ core, osc, p, set, live }: { core: ForgeCore | null; osc: "a" | "b"; p: P; set: Set; live: Live }) {
  const key = `${osc}Pos`, pos = p[key]!, start = useRef({ x: 0, y: 0, pos: 0 });
  const ref = useDrawing(({ g, w, h, accent, cyan, dim }, now) => {
    if (!core) { g.fillStyle = dim; g.font = "12px sans-serif"; g.fillText("Drawing the wave…", 14, 24); return; }
    const frames = tableShape(core, p[`${osc}Table`]!), n = frames.length;
    // the stack runs from the front left to the back right
    const dx = w * 0.26, dy = h * 0.42, span = w - dx - 28, amp = h * 0.2;
    const trace = (f: number) => {
      const i = Math.min(n - 2, Math.floor(f)), t = f - i, a = frames[i]!, b = frames[i + 1]!, z = f / (n - 1), ox = 14 + dx * z, oy = h - h * 0.24 - dy * z;
      g.beginPath();
      for (let k = 0; k <= SHAPE_POINTS; k++) { const j = k % SHAPE_POINTS, y = a[j]! + (b[j]! - a[j]!) * t; g[k ? "lineTo" : "moveTo"](ox + (span * k) / SHAPE_POINTS, oy - y * amp); }
    };
    g.lineJoin = "round";
    for (let f = n - 1; f >= 0; f--) {
      trace(f);
      g.globalAlpha = 0.16 + 0.42 * Math.max(0, 1 - Math.abs(f / (n - 1) - pos) * 3); g.strokeStyle = cyan; g.lineWidth = 1; g.stroke();
    }
    const mark = (at: number, colour: string, width: number, glow: number) => { trace(at * (n - 1)); g.globalAlpha = 1; g.strokeStyle = colour; g.lineWidth = width; g.shadowColor = colour; g.shadowBlur = glow; g.stroke(); g.shadowBlur = 0; };
    mark(pos, accent, 2.2, 8);
    const at = now?.on ? (osc === "a" ? now.posA : now.posB) : pos;
    if (Math.abs(at - pos) > 0.002) mark(at, "#fff", 1.8, 10);
    g.globalAlpha = 1;
  }, live);
  const d = forgeParam(key);
  return (
    <canvas ref={ref} className="fg-wave" role="slider" tabIndex={0} aria-label={`Oscillator ${osc.toUpperCase()} wave position`} aria-valuemin={0} aria-valuemax={1} aria-valuenow={pos} aria-valuetext={showValue(d, pos)}
      title="Drag to morph the wave" {...dragging((x, y, first) => { if (first) start.current = { x, y, pos }; else set({ [key]: Number(clamp01(start.current.pos + (x - start.current.x) + (y - start.current.y)).toFixed(4)) }); })}
      onKeyDown={(e) => { const by = { ArrowUp: 0.02, ArrowRight: 0.02, ArrowDown: -0.02, ArrowLeft: -0.02 }[e.key]; if (by) { e.preventDefault(); e.stopPropagation(); set({ [key]: Number(clamp01(pos + by).toFixed(4)) }); } }} />
  );
}

const VOWELS = [[730, 1090, 2440], [530, 1840, 2480], [270, 2290, 3010], [570, 840, 2410], [300, 870, 2240]];
/** how loud a frequency comes out, in dB (same maths as the filters in the worklet) */
export function filterDb(type: number, cut: number, res: number, hz: number): number {
  const w = hz / cut, sq = Math.sqrt(res);
  let mag = 1;
  if (type === 1) { // (1 + jw)^4 + k
    const k = res * 4.15, r2 = 1 - w * w, i2 = 2 * w, re = r2 * r2 - i2 * i2 + k, im = 2 * r2 * i2;
    mag = (1 + k * 0.45) / Math.max(0.03, Math.hypot(re, im));
  } else if (type >= 2 && type <= 5) {
    const k = 1.42 - sq * 1.38, den = Math.max(1e-3, Math.hypot(1 - w * w, k * w));
    mag = (type === 2 ? 1 : type === 3 ? w * w : type === 4 ? w * (0.6 + k * 0.4) : Math.abs(1 - w * w)) / den;
  } else if (type === 6) { const a = 2 * Math.PI * w, fb = res * 0.985; mag = 0.7 / Math.hypot(1 - fb * Math.cos(a), fb * Math.sin(a)); }
  else if (type === 7) {
    const x = Math.min(4, Math.max(0, (Math.log2(cut / 60) / 7) * 4)), i = Math.min(3, Math.floor(x)), k = 1 / (3 + res * 14);
    mag = 0;
    for (let b = 0; b < 3; b++) { const f = hz / (VOWELS[i]![b]! + (VOWELS[i + 1]![b]! - VOWELS[i]![b]!) * (x - i)); mag += ((f * k * (1.7 + res * 2.2)) / (1 + b * 0.45)) / Math.hypot(1 - f * f, k * f); }
  }
  return 20 * Math.log10(Math.max(1e-6, mag));
}

export function FilterView({ which, p, set, live }: { which: 1 | 2; p: P; set: Set; live: Live }) {
  const f = `f${which}`, cut = p[`${f}Cut`]!, res = p[`${f}Res`]!, d = forgeParam(`${f}Cut`);
  const ref = useDrawing(({ g, w, h, accent, line, dim }, now) => {
    const y = (db: number) => h * 0.36 - (db / 60) * h * 0.95;
    g.strokeStyle = line; g.lineWidth = 1; g.fillStyle = dim; g.font = "10px sans-serif";
    for (const hz of [100, 1000, 10000]) { const x = toKnob(d, hz) * w; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); g.fillText(hz < 1000 ? `${hz}` : `${hz / 1000}k`, x + 4, h - 6); }
    const curve = (c: number) => { g.beginPath(); for (let x = 0; x <= w; x += 2) g[x ? "lineTo" : "moveTo"](x, Math.min(h + 4, y(filterDb(p[`${f}Type`]!, c, res, fromKnob(d, x / w))))); };
    curve(cut); g.strokeStyle = accent; g.lineWidth = 2.2; g.stroke();
    g.lineTo(w, h + 4); g.lineTo(0, h + 4); g.closePath(); g.globalAlpha = 0.14; g.fillStyle = accent; g.fill(); g.globalAlpha = 1;
    if (which === 1 && now?.on && p.f1Type) { curve(Math.min(20000, Math.max(20, now.cut))); g.strokeStyle = "#fff"; g.globalAlpha = 0.75; g.lineWidth = 1.4; g.stroke(); g.globalAlpha = 1; }
    g.beginPath(); g.arc(toKnob(d, cut) * w, h - (0.12 + res * 0.76) * h, 6, 0, 7); g.fillStyle = "#fff"; g.fill(); g.strokeStyle = accent; g.lineWidth = 2; g.stroke();
  }, live);
  return <canvas ref={ref} className="fg-plot" role="img" aria-label={`Filter ${which} curve: cutoff ${showValue(d, cut)}, resonance ${Math.round(res * 100)}%. The knobs below do the same.`} title="Drag: left and right for cutoff, up for resonance"
    {...dragging((x, y) => set({ [`${f}Cut`]: fromKnob(d, x), [`${f}Res`]: Number(clamp01((y - 0.12) / 0.76).toFixed(3)) }))} />;
}

const bend = (x: number, c: number) => (Math.abs(c) < 0.002 ? x : (1 - Math.exp(-c * 7 * x)) / (1 - Math.exp(-c * 7)));

export function EnvView({ n, p, set, live }: { n: 1 | 2 | 3; p: P; set: Set; live: Live }) {
  const e = `e${n}`, grab = useRef<"A" | "D" | "R">("A");
  const third = (k: string) => 0.04 + 0.29 * toKnob(forgeParam(e + k), p[e + k]!);
  const xA = third("A"), xD = xA + third("D"), hold = 0.92 - third("R"), S = p[`${e}S`]!;
  const ref = useDrawing(({ g, w, h, accent, line }, now) => {
    const X = (x: number) => 6 + x * (w - 12), Y = (y: number) => h - 8 - y * (h - 18), c = p[`${e}C`]!;
    g.strokeStyle = line; g.beginPath(); g.moveTo(0, Y(0)); g.lineTo(w, Y(0)); g.stroke();
    g.beginPath(); g.moveTo(X(0), Y(0));
    const seg = (a: number, b: number, from: number, to: number) => { for (let i = 1; i <= 24; i++) g.lineTo(X(a + ((b - a) * i) / 24), Y(from + (to - from) * bend(i / 24, c))); };
    seg(0, xA, 0, 1); seg(xA, xD, 1, S); g.lineTo(X(Math.max(xD, hold)), Y(S)); seg(Math.max(xD, hold), Math.max(xD, hold) + third("R"), S, 0);
    g.strokeStyle = accent; g.lineWidth = 2.2; g.stroke(); g.globalAlpha = 0.13; g.fillStyle = accent; g.fill(); g.globalAlpha = 1;
    for (const [x, y] of [[xA, 1], [xD, S], [Math.max(xD, hold) + third("R"), 0]] as const) { g.beginPath(); g.arc(X(x), Y(y), 5.5, 0, 7); g.fillStyle = "#fff"; g.fill(); g.strokeStyle = accent; g.lineWidth = 2; g.stroke(); }
    if (now?.on) { g.beginPath(); g.moveTo(0, Y(now.env[n - 1]!)); g.lineTo(w, Y(now.env[n - 1]!)); g.strokeStyle = "#fff"; g.globalAlpha = 0.5; g.lineWidth = 1; g.stroke(); g.globalAlpha = 1; }
  }, live);
  const time = (k: string, x: number) => fromKnob(forgeParam(e + k), clamp01((x - 0.04) / 0.29));
  return <canvas ref={ref} className="fg-plot" role="img" aria-label={`Envelope ${n}: attack ${showValue(forgeParam(`${e}A`), p[`${e}A`]!)}, decay ${showValue(forgeParam(`${e}D`), p[`${e}D`]!)}, sustain ${Math.round(S * 100)}%, release ${showValue(forgeParam(`${e}R`), p[`${e}R`]!)}. The knobs below do the same.`} title="Drag the dots: attack, decay and sustain, release"
    {...dragging((x, y, first) => {
      if (first) { const end = Math.max(xD, hold) + third("R"), far = [["A", Math.hypot(x - xA, (y - 1) * 0.5)], ["D", Math.hypot(x - xD, (y - S) * 0.5)], ["R", Math.hypot(x - end, y * 0.5)]] as const; grab.current = [...far].sort((a, b) => a[1] - b[1])[0]![0]; return; }
      if (grab.current === "A") set({ [`${e}A`]: time("A", x) });
      else if (grab.current === "D") set({ [`${e}D`]: time("D", x - xA), [`${e}S`]: Number(y.toFixed(3)) });
      else set({ [`${e}R`]: time("R", x - Math.max(xD, hold)) });
    })} />;
}

function lfoShape(shape: number, x: number): number {
  const rnd = (i: number) => { const s = Math.sin(i * 127.1 + 3) * 43758.5; return (s - Math.floor(s)) * 2 - 1; };
  if (shape === 1) return x < 0.25 ? 4 * x : x < 0.75 ? 2 - 4 * x : 4 * x - 4;
  if (shape === 2) return 2 * x - 1;
  if (shape === 3) return 1 - 2 * x;
  if (shape === 4) return x < 0.5 ? 1 : -1;
  if (shape === 5) return rnd(Math.floor(x * 8));
  if (shape === 6) { const i = Math.floor(x * 8), t = 0.5 - 0.5 * Math.cos(Math.PI * (x * 8 - i)); return rnd(i) + (rnd(i + 1) - rnd(i)) * t; }
  return Math.sin(2 * Math.PI * x);
}

export function LfoView({ n, p, set, live }: { n: 1 | 2 | 3; p: P; set: Set; live: Live }) {
  const l = `l${n}`, sync = p[`${l}Sync`]!, rate = forgeParam(sync ? `${l}Sync` : `${l}Rate`), key = rate.key, start = useRef({ x: 0, y: 0, k: 0, fade: 0 });
  const ref = useDrawing(({ g, w, h, accent, line }, now) => {
    const Y = (v: number) => h / 2 - v * (h / 2 - 10), ph = p[`${l}Phase`]!, at = (x: number) => { const q = x + ph; return lfoShape(p[`${l}Shape`]!, q - Math.floor(q)); };
    g.strokeStyle = line; g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();
    g.beginPath(); for (let x = 0; x <= w; x += 1.5) g[x ? "lineTo" : "moveTo"](x, Y(at(x / w)));
    g.strokeStyle = accent; g.lineWidth = 2.2; g.stroke();
    if (now?.on) { const x = now.lph[n - 1]! - (p[`${l}Global`] ? 0 : ph), q = x - Math.floor(x); g.beginPath(); g.arc(q * w, Y(p[`${l}Shape`]! >= 5 ? now.lfo[n - 1]! : at(q)), 5, 0, 7); g.fillStyle = "#fff"; g.fill(); }
  }, live);
  return <canvas ref={ref} className="fg-plot small" role="img" aria-label={`LFO ${n} shape, ${showValue(rate, p[key]!)}. The controls below do the same.`} title="Drag: left and right for speed, up and down for fade-in"
    {...dragging((x, y, first) => {
      if (first) { start.current = { x, y, k: toKnob(rate, p[key]!), fade: toKnob(forgeParam(`${l}Fade`), p[`${l}Fade`]!) }; return; }
      const s = start.current, v = fromKnob(rate, s.k + (x - s.x) * 0.8);
      set({ [key]: sync ? Math.max(1, v) : v, [`${l}Fade`]: fromKnob(forgeParam(`${l}Fade`), s.fade + (s.y - y) * 0.8) });
    })} />;
}
