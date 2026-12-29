/** For the unit tests: the worklet file itself, loaded without a browser, plus the measuring tools. */
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { completeForgeParams } from "./params";

vm.runInThisContext(fs.readFileSync(fileURLToPath(new URL("../../../public/worklets/forge-synth.js", import.meta.url)), "utf8"));
export const Forge = (globalThis as any).PFForge;
export const SR = 48000;

export interface Note { midi: number; t?: number; dur?: number; vel?: number; pan?: number }
export const engineFor = (params: Record<string, number>, opts: object = {}) => new Forge.ForgeEngine(SR, { params: completeForgeParams(params), ...opts });

/** Queue the notes up front and render `sec` seconds, `block` samples at a time, the clock starting at `from`. */
export function play(params: Record<string, number>, notes: Note[], sec: number, { block = 128, from = 0, opts = {}, each }: { block?: number; from?: number; opts?: object; each?: (e: any, i: number) => void } = {}) {
  const e = engineFor(params, opts), n = Math.round((sec * SR) / block);
  notes.forEach(({ midi, t = 0, dur = 1, vel = 0.8, pan = 0 }, id) => {
    const at = from + Math.round(t * SR);
    e.push({ t: "on", frame: at, id, midi, vel, pan });
    e.push({ t: "off", frame: at + Math.round(dur * SR), id });
  });
  const L = new Float32Array(n * block), R = new Float32Array(n * block), a = new Float32Array(block), b = new Float32Array(block);
  for (let i = 0; i < n; i++) {
    each?.(e, i);
    if (e.render(a, b, block, from + i * block)) { L.set(a, i * block); R.set(b, i * block); }
  }
  return { L, R, e };
}

export const db = (x: number): number => 20 * Math.log10(Math.max(1e-12, x));
export function rms(x: Float32Array, from = 0, to = x.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i]! ** 2;
  return Math.sqrt(s / Math.max(1, to - from));
}
/** Blackman-Harris magnitudes: leakage sits below -90 dB, so what is measured is in the sound. */
export function spectrum(x: Float32Array, at: number, N = 16384): Float64Array {
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const w = (2 * Math.PI * i) / N;
    re[i] = x[at + i]! * (0.35875 - 0.48829 * Math.cos(w) + 0.14128 * Math.cos(2 * w) - 0.01168 * Math.cos(3 * w));
  }
  Forge.fft(re, im, -1);
  return Float64Array.from({ length: N / 2 }, (_, k) => (Math.hypot(re[k]!, im[k]!) * 2) / N / 0.35875);
}
export const hzOf = (midi: number): number => 440 * Math.pow(2, (midi - 69) / 12);

/** Loudest 0.4 s, K-weighted (ITU BS.1770 at 48 kHz). */
export function loudness(L: Float32Array, R: Float32Array): number {
  const biquad = (x: ArrayLike<number>, b: number[], a: number[]) => {
    const y = new Float64Array(x.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) { const v = b[0]! * x[i]! + b[1]! * x1 + b[2]! * x2 - a[0]! * y1 - a[1]! * y2; x2 = x1; x1 = x[i]!; y2 = y1; y1 = v; y[i] = v; }
    return y;
  };
  const chs = [L, R].map((c) => biquad(biquad(c, [1.53512485958697, -2.69169618940638, 1.19839281085285], [-1.69065929318241, 0.73248077421585]), [1, -2, 1], [-1.99004745483398, 0.99007225036621]));
  const w = 0.4 * SR;
  let best = 0;
  for (let at = 0; at + w <= L.length; at += w / 8) {
    let s = 0;
    for (const c of chs) for (let i = at; i < at + w; i++) s += c[i]! ** 2;
    best = Math.max(best, s / w);
  }
  return -0.691 + 10 * Math.log10(best || 1e-12);
}
