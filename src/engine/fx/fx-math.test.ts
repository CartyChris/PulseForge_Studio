import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EffectInstanceSchema } from "../../../shared/project";
import { bandStages, EQ_DEFAULTS, eqDb } from "./eq-math";
import { clipCurve, CLIP_RANGE } from "./clip-math";
import { effectiveParams, nearestNote, noteBeats, startingSync, syncedValue, withEffectParam } from "./notes";
import { CUSTOM_SHAPE, cycleTicks, shaperCurve } from "./shaper-math";

describe("EQ 8 curve", () => {
  it("is dead flat until something is moved, and bands add up", () => {
    for (const f of [20, 100, 1000, 10000, 20000]) expect(eqDb({}, f)).toBe(0);
    expect(eqDb({ b4gain: 6, b4freq: 1000 }, 1000)).toBeCloseTo(6, 5);
    expect(eqDb({ b4gain: 6, b4freq: 1000, b5gain: -2, b5freq: 1000, out: -3 }, 1000)).toBeCloseTo(1, 5);
    expect(eqDb({ b4gain: 6, b4freq: 1000, b4on: 0 }, 1000)).toBe(0);
  });
  it("cuts are 3 dB down at their corner and fall at 12, 24 and 48 dB per octave", () => {
    for (const slope of [12, 24, 48]) {
      const at = (f: number) => eqDb({ b1on: 1, b1freq: 1000, b1slope: slope, b1q: Math.SQRT1_2 }, f);
      expect(at(1000)).toBeCloseTo(-3.01, 1);
      expect(at(10000)).toBeCloseTo(0, 1);
      expect(at(125) - at(62.5)).toBeGreaterThan(slope - 1);
      expect(at(125) - at(62.5)).toBeLessThan(slope + 1);
    }
  });
  it("shelves reach their gain at the ends, a notch digs a hole", () => {
    expect(eqDb({ b2gain: 6, b2freq: 200 }, 20)).toBeCloseTo(6, 0);
    expect(eqDb({ b2gain: 6, b2freq: 200 }, 5000)).toBeCloseTo(0, 0);
    expect(eqDb({ b7gain: -9, b7freq: 3000 }, 20000)).toBeCloseTo(-9, 0);
    expect(eqDb({ b4type: 5, b4freq: 1000 }, 1000)).toBeLessThan(-60);
  });
  it("survives nonsense numbers from an imported song", () => {
    expect(bandStages({ ...EQ_DEFAULTS[2]!, q: 0 })[0]!.q).toBe(0.1);
    expect(Number.isFinite(eqDb({ b3type: 99, b3slope: -5, b3q: 1e9 }, 500))).toBe(true);
  });
});

describe("tempo sync", () => {
  it("knows its note lengths, and nothing else", () => {
    expect(["1/4", "1/8", "1/8d", "1/8t", "1/1"].map(noteBeats)).toEqual([1, 0.5, 0.75, 1 / 3, 4]);
    expect(["", "1/0", "3/7", "constructor"].map(noteBeats)).toEqual([null, null, null, null]);
  });
  it("turns them into seconds and Hz that follow the tempo", () => {
    expect(syncedValue("time", "1/8d", 120)).toBeCloseTo(0.375);
    expect(syncedValue("time", "1/8d", 90)).toBeCloseTo(0.5);
    expect(syncedValue("rate", "1/4", 120)).toBeCloseTo(2);
    expect(syncedValue("time", "4/1", 60)).toBeLessThanOrEqual(2); // stays inside the delay line, still on the grid
    expect(nearestNote("time", 0.36, 120)).toBe("1/8d");
    expect(nearestNote("rate", 4, 120)).toBe("1/8");
  });
  it("overrides the free value only when the length is valid; typing a number lets go of the tempo", () => {
    const fx = EffectInstanceSchema.parse({ id: "f", type: "delay", params: { time: 0.1 }, sync: { time: "1/4" } });
    expect(effectiveParams(fx, { time: 1, wet: 0.3 }, 120)).toEqual({ time: 0.5, wet: 0.3 });
    expect(effectiveParams({ ...fx, sync: { time: "banana" } }, { time: 1 }, 120).time).toBe(0.1);
    expect(withEffectParam(fx, "time", 0.2)).toMatchObject({ params: { time: 0.2 }, sync: undefined });
    expect(withEffectParam(fx, "wet", 0.9).sync).toEqual({ time: "1/4" });
    expect(withEffectParam(fx, "mix", 3).mix).toBe(1);
    expect(startingSync("delay", {})).toEqual({ time: "1/8d" });
    expect(startingSync("delay", { time: 0.2 })).toBeUndefined();
    expect(startingSync("reverb", {})).toBeUndefined();
  });
});

describe("volume shaper curve", () => {
  const curve = (p: Record<string, number>, sec = 0.5, n = 4800) => shaperCurve(p, sec, n);
  it("pump is lowest on the beat and fully open before the next one", () => {
    const c = curve({ shape: 0, depth: 1, smooth: 4 });
    expect(c[0]!).toBeLessThan(0.02); // closed by the time the kick lands: the edge is rounded before the beat, not after it
    expect(c[4200]!).toBeGreaterThan(0.99);
    expect(Math.min(...curve({ shape: 0, depth: 0.5 }))).toBeGreaterThan(0.49);
    expect(new Set(curve({ shape: 0, depth: 0 })).size).toBe(1);
  });
  it("never jumps: no two neighbouring values are far apart, even round the loop", () => {
    for (let shape = 0; shape < 7; shape++) {
      const c = curve({ shape, depth: 1, smooth: 6, p1: 0, p2: 1, p3: 0 });
      for (let i = 0; i < c.length; i++) expect(Math.abs(c[i]! - c[(i + 1) % c.length]!)).toBeLessThan(0.05);
    }
  });
  it("plays drawn points in order, as steps or joined up", () => {
    const drawn = { shape: CUSTOM_SHAPE, depth: 1, smooth: 1, p1: 0, p2: 1, p3: 0.5 };
    const c = curve(drawn, 2, 1600);
    expect([c[50]!, c[150]!, c[250]!, c[350]!].map((v) => Math.round(v * 100) / 100)).toEqual([0, 1, 0.5, 1]);
    expect(curve({ ...drawn, join: 1 }, 2, 1600)[50]!).toBeCloseTo(0.5, 1);
  });
  it("cycles are musical: each shape's own length, or the one you pick, bars in any time signature", () => {
    expect([0, 2, 3, 4, 5].map((shape) => cycleTicks({ shape }, 384))).toEqual([96, 48, 24, 384, 192]);
    expect(cycleTicks({ shape: 4 }, 288)).toBe(288);
    expect(cycleTicks({ shape: 0, rate: 10 }, 288)).toBe(576);
  });
});

describe("clipper curve", () => {
  const at = (c: Float32Array, x: number) => c[Math.round(((x / CLIP_RANGE + 1) / 2) * (c.length - 1))]!;
  it("holds the ceiling at any softness, leaves quiet sound and silence alone", () => {
    for (const soft of [0, 0.5, 1]) {
      const c = clipCurve(-6, soft), top = 10 ** (-6 / 20);
      expect(Math.max(...c)).toBeLessThanOrEqual(top + 1e-6);
      expect(at(c, 20)).toBeCloseTo(top, 3);
      expect(at(c, 0)).toBe(0);
      expect(at(c, 0.04)).toBeCloseTo(0.04, 2);
    }
  });
});

describe("OTT worklet", () => {
  const RATE = 48000;
  /** the real worklet file, run block by block outside the browser */
  const run = (params: Record<string, number>, signal: (i: number) => number, sec = 2) => {
    let Proc: any;
    const src = readFileSync(new URL("../../../public/worklets/ott.js", import.meta.url), "utf8");
    new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", src)(class { port = {}; }, (_: string, c: unknown) => { Proc = c; }, RATE);
    const node = new Proc(), p = Object.fromEntries(Proc.parameterDescriptors.map((d: any) => [d.name, [params[d.name] ?? d.defaultValue]]));
    const wet = new Float32Array(sec * RATE), dry = new Float32Array(sec * RATE);
    for (let at = 0; at + 128 <= wet.length; at += 128) {
      const x = Float32Array.from({ length: 128 }, (_, i) => signal(at + i));
      const out = [[new Float32Array(128), new Float32Array(128)], [new Float32Array(128), new Float32Array(128)]];
      node.process([[x, x]], out, p);
      wet.set(out[0]![0]!, at); dry.set(out[1]![0]!, at);
    }
    return { wet, dry };
  };
  const rms = (x: Float32Array) => { const end = x.subarray(x.length >> 1); return 10 * Math.log10(end.reduce((s, v) => s + v * v, 0) / end.length + 1e-20); };
  const tone = (hz: number, amp: number) => (i: number) => amp * Math.sin((2 * Math.PI * hz * i) / RATE);

  it("depth 0 changes no level at any frequency, crossovers included", () => {
    for (const hz of [40, 120, 700, 2500, 9000]) expect(rms(run({ depth: 0 }, tone(hz, 0.25)).wet)).toBeCloseTo(rms(new Float32Array(RATE).map((_, i) => tone(hz, 0.25)(i))), 1);
  });
  it("brings quiet and loud closer together", () => {
    const loud = rms(run({ depth: 1 }, tone(700, 0.5)).wet), quiet = rms(run({ depth: 1 }, tone(700, 0.005)).wet);
    expect(loud - quiet).toBeLessThan(20); // 40 dB apart going in
    expect(loud).toBeGreaterThan(quiet);
  });
  it("never passes full scale, never makes noise out of silence, and shrugs off broken samples", () => {
    const hit = run({ depth: 1, out: 24, in: 24 }, (i) => (i % 12000 < 2000 ? Math.sin(i * 0.05) * 2 : 0));
    expect(Math.max(...hit.wet.map(Math.abs))).toBeLessThanOrEqual(1);
    expect(rms(run({ depth: 1 }, () => 0).wet)).toBeLessThan(-120);
    const bad = run({ depth: 1 }, (i) => (i === 500 ? NaN : i === 900 ? Infinity : tone(700, 0.2)(i)));
    expect(bad.wet.every(Number.isFinite) && bad.dry.every(Number.isFinite)).toBe(true);
    expect(rms(bad.wet)).toBeGreaterThan(-30);
  });
});
