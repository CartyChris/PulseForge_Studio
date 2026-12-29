/**
 * The worklet file, loaded a second time as a plain script on the page: the panel draws its waves with it and
 * "Surprise me" listens to what it made before you do. Null until loaded (or where it cannot be).
 */
import { useEffect, useState } from "react";
import { completeForgeParams } from "./params";
import { loudness } from "./loudness";

export interface ForgeCore {
  TABLES: { name: string }[]; FRAMES: number; HMAX: number;
  frameSpectrum(def: { name: string }, frame: number, re: Float64Array, im: Float64Array): void;
  fft(re: Float64Array, im: Float64Array, dir: 1 | -1): void;
  ForgeEngine: new (sampleRate: number, opts: { params: Record<string, number>; offline?: boolean }) => { push(e: object): void; render(L: Float32Array, R: Float32Array, n: number, frame: number): boolean };
}
const core = (): ForgeCore | null => (globalThis as { PFForge?: ForgeCore }).PFForge ?? null;
let loading: Promise<void> | null = null;

export function useForgeCore(): ForgeCore | null {
  const [now, setNow] = useState(core);
  useEffect(() => {
    if (now) return;
    let here = true;
    loading ??= new Promise<void>((done) => {
      const s = document.createElement("script");
      s.src = `${import.meta.env.BASE_URL}worklets/forge-synth.js`;
      s.onload = s.onerror = () => done();
      document.head.append(s);
    });
    void loading.then(() => { if (here) setNow(core()); });
    return () => { here = false; };
  }, [now]);
  return now;
}

const shapes = new Map<number, Float32Array[]>();
export const SHAPE_POINTS = 128;
/** one drawable cycle per frame of a table */
export function tableShape(c: ForgeCore, table: number): Float32Array[] {
  let s = shapes.get(table);
  if (!s) {
    const re = new Float64Array(c.HMAX + 1), im = new Float64Array(c.HMAX + 1);
    s = Array.from({ length: c.FRAMES }, (_, f) => {
      c.frameSpectrum(c.TABLES[table] ?? c.TABLES[0]!, f, re, im);
      const x = new Float64Array(SHAPE_POINTS), y = new Float64Array(SHAPE_POINTS);
      for (let h = 1; h < SHAPE_POINTS / 2 - 8; h++) {
        const soft = 1 - (h / (SHAPE_POINTS / 2)) ** 2; // no ringing at the edges of a square
        x[h] = im[h]! * soft; y[h] = -re[h]! * soft;
      }
      c.fft(x, y, 1);
      return Float32Array.from(x);
    });
    shapes.set(table, s);
  }
  return s;
}

/** The volume setting that brings a patch to the presets' loudness, found by playing it silently here. */
export function levelledGain(c: Pick<ForgeCore, "ForgeEngine">, params: Record<string, number>, midi: number): number {
  const SR = 48000, sec = 1.5, e = new c.ForgeEngine(SR, { params: { ...completeForgeParams(params), gain: 0 } });
  e.push({ t: "on", frame: 0, id: 0, midi, vel: 0.8, pan: 0 });
  e.push({ t: "off", frame: 1.2 * SR, id: 0 });
  const n = Math.floor((sec * SR) / 128), L = new Float32Array(n * 128), R = new Float32Array(n * 128);
  for (let i = 0; i < n; i++) e.render(L.subarray(i * 128, i * 128 + 128), R.subarray(i * 128, i * 128 + 128), 128, i * 128);
  return Math.max(-24, Math.min(18, Math.round((-21 - loudness(L, R)) * 10) / 10));
}
