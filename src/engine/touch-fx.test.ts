import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TOUCH_MODES, type TouchMode } from "./touch-fx";

vm.runInThisContext(fs.readFileSync(fileURLToPath(new URL("../../public/worklets/touch-fx.js", import.meta.url)), "utf8"));
const { TouchFx, TFX_REPEATS, TFX_GATES, TFX_ECHOES } = (globalThis as any).pfTouchFx;
const SR = 48000, B = 128;
type Ev = [sec: number, msg: object];

/** Play `sec` seconds of a mix through the pad, doing things to it on the way. Returns what is heard (mix + change) and the change alone. */
function play(mix: (i: number, c: number) => number, sec: number, events: Ev[] = []) {
  const fx = new TouchFx(SR), n = Math.round((sec * SR) / B) * B, heard = [new Float32Array(n), new Float32Array(n)], change = [new Float32Array(n), new Float32Array(n)];
  const todo = [...events];
  for (let at = 0; at < n; at += B) {
    while (todo[0] && todo[0][0] * SR <= at) fx.set(todo.shift()![1]);
    const io = [0, 1, 2, 3].map(() => new Float32Array(B));
    for (let i = 0; i < B; i++) { io[0]![i] = mix(at + i, 0); io[1]![i] = mix(at + i, 1); }
    fx.process(io[0], io[1], io[2], io[3], at);
    for (let c = 0; c < 2; c++) for (let i = 0; i < B; i++) { change[c]![at + i] = io[2 + c]![i]!; heard[c]![at + i] = io[c]![i]! + io[2 + c]![i]!; }
  }
  return { fx, heard, change };
}
const sine = (hz: number, amp = 0.4) => (i: number) => amp * Math.sin((2 * Math.PI * hz * i) / SR);
const rms = (a: Float32Array, from: number, to: number) => { let s = 0; const p = a.subarray(Math.round(from * SR), Math.round(to * SR)); for (const v of p) s += v * v; return Math.sqrt(s / p.length); };
const peak = (a: Float32Array, from = 0, to = a.length / SR) => a.subarray(Math.round(from * SR), Math.round(to * SR)).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
/** a click at the start of every beat at 120 BPM, each a different height */
const clicks = (i: number) => { const beat = Math.floor(i / 24000); return i % 24000 < 200 ? (0.2 + 0.1 * (beat % 5)) * Math.sin(i % 24000) : 0; };
/** a drum-ish mix with everything in it */
const busy = (i: number, c: number) => 0.35 * Math.sin(i * 0.011) + 0.25 * Math.sin(i * (c ? 0.131 : 0.127)) + 0.3 * Math.exp(-(i % 12000) / 900) * Math.sin(i * 0.9);

describe("touch effects", () => {
  it("an untouched pad adds nothing at all", () => {
    const { change } = play(busy, 1);
    expect(peak(change[0]!)).toBe(0);
    expect(peak(change[1]!)).toBe(0);
  });

  it.each(TOUCH_MODES.map((m) => m.id))("%s: changes the sound, never blows up or clicks, and is gone after you let go", (mode: TouchMode) => {
    for (const [x, y] of [[0, 0], [1, 1], [0, 1], [1, 0], [0.5, 0.5]] as const) {
      const { heard, change, fx } = play(busy, 15, [[0.6, { bpm: 120, beat: 1.2, frame: 0.6 * SR, mode, x, y, on: true }], [1.1, { x: 1 - x, y: 1 - y }], [1.7, { x, y }], [2.1, { on: false }]]);
      for (const ch of heard) for (const v of ch) if (!Number.isFinite(v)) throw new Error(`${mode} ${x},${y}: not a number`);
      expect(peak(heard[0]!), `${mode} ${x},${y} is not louder than the meters can take`).toBeLessThan(3.2);
      if (x !== 0.5) expect(rms(change[0]!, 0.65, 2), `${mode} ${x},${y} does something`).toBeGreaterThan(0.004);
      expect(peak(change[0]!, 0, 0.59)).toBe(0);
      expect(fx.idle, `${mode} ${x},${y} ends`).toBe(true);
      expect(peak(change[0]!, 14.5, 15)).toBe(0);
      // in and out without a jump: no step in the change bigger than the mix itself makes
      const d = change[0]!; let jump = 0;
      for (const at of [0.6, 2.1]) for (let i = Math.round(at * SR) - 2; i < at * SR + 200; i++) jump = Math.max(jump, Math.abs(d[i]! - d[i - 1]!));
      if (mode !== "crush") expect(jump, `${mode} ${x},${y} starts and ends smoothly`).toBeLessThan(0.2);
    }
  });

  it("filter: left takes the top away, right takes the bottom away, the middle leaves both", () => {
    const level = (hz: number, x: number) => rms(play(sine(hz), 1, [[0, { mode: "filter", x, y: 0.3, on: true }]]).heard[0]!, 0.5, 1) / rms(play(sine(hz), 1).heard[0]!, 0.5, 1);
    expect(level(5000, 0.1)).toBeLessThan(0.05);
    expect(level(60, 0.1)).toBeGreaterThan(0.7);
    expect(level(60, 0.9)).toBeLessThan(0.05);
    expect(level(9000, 0.9)).toBeGreaterThan(0.7);
    expect(level(60, 0.5)).toBeCloseTo(1, 2);
    expect(level(5000, 0.5)).toBeCloseTo(1, 2);
  });

  it("repeat: the beat you caught comes round again, in time, and nothing newer", () => {
    // pressed a little late, in beat 2: it still starts at the top of that beat
    const { heard } = play(clicks, 5, [[1.05, { bpm: 120, beat: 2.1, frame: 1.05 * SR, mode: "repeat", x: 0.1, y: 0.5, on: true }]]);
    const want = 0.2 + 0.1 * 2; // the height of beat 2's click
    for (const beat of [3, 4, 5, 6, 7]) {
      const at = beat * 0.5;
      expect(peak(heard[0]!, at - 0.002, at + 0.006), `beat ${beat}`).toBeGreaterThan(want * 0.7);
      expect(peak(heard[0]!, at - 0.002, at + 0.006), `beat ${beat} is still the caught one`).toBeLessThan(want * 1.02);
      expect(peak(heard[0]!, at + 0.02, at + 0.48), `nothing between, beat ${beat}`).toBeLessThan(0.02);
    }
  });

  it("repeat: further right is shorter, and the steps are the ones on the pad", () => {
    const hits = (x: number) => { const { heard } = play(clicks, 3, [[1.001, { bpm: 120, beat: 2.002, frame: 1.001 * SR, mode: "repeat", x, y: 0.5, on: true }]]); let n = 0; for (let t = 2; t < 2.999; t += 0.03125) if (peak(heard[0]!, t, t + 0.03125) > 0.1) n++; return n; };
    expect(hits(0.1)).toBe(2);
    expect(hits(0.3)).toBe(4);
    expect(hits(0.5)).toBe(8);
    expect(TFX_REPEATS).toHaveLength(TOUCH_MODES.find((m) => m.id === "repeat")!.steps!.length);
    expect(TFX_GATES).toHaveLength(TOUCH_MODES.find((m) => m.id === "gate")!.steps!.length);
    expect(TFX_ECHOES).toHaveLength(TOUCH_MODES.find((m) => m.id === "echo")!.steps!.length);
  });

  it("echo: a click thrown in comes back a step later, and after you let go", () => {
    const one = (i: number) => (i >= 0 && i < 200 ? 0.5 * Math.sin(i) : 0);
    const { heard } = play((i) => one(i - 48000), 4, [[0.9, { bpm: 120, beat: 1.8, frame: 0.9 * SR, mode: "echo", x: 0.7, y: 0.6, on: true }], [1.1, { on: false }]]);
    for (const k of [1, 2, 3]) expect(peak(heard[0]!, 1 + k * 0.5 - 0.01, 1 + k * 0.5 + 0.02), `echo ${k}`).toBeGreaterThan(0.02);
    expect(peak(heard[0]!, 1.1, 1.45)).toBeLessThan(0.005);
  });

  it("chop: opens on the step and closes halfway", () => {
    const { heard } = play(sine(440), 2, [[0, { bpm: 120, beat: 0, frame: 0, mode: "gate", x: 0.1, y: 1, on: true }]]);
    expect(rms(heard[0]!, 1.02, 1.11)).toBeGreaterThan(0.2);
    expect(rms(heard[0]!, 1.14, 1.24)).toBeLessThan(0.01);
  });

  it("tape stop: falls silent, and letting go is straight back on the beat", () => {
    const { heard } = play(sine(440), 3, [[0.5, { mode: "stop", x: 0.8, y: 0.3, on: true }], [2, { on: false }]]);
    expect(rms(heard[0]!, 1.4, 1.95)).toBeLessThan(0.002);
    const now = play(sine(440), 3).heard[0]!;
    for (let i = Math.round(2.05 * SR); i < 2.2 * SR; i++) expect(heard[0]![i]).toBeCloseTo(now[i]!, 5);
  });

  it("a broken sound in the mix does not stay in the echo", () => {
    const { change } = play((i) => (i > 52000 && i < 52100 ? NaN : busy(i, 0)), 3, [[1, { mode: "echo", x: 0.3, y: 0.9, on: true }], [1.5, { on: false }]]);
    expect([...change[0]!].every(Number.isFinite)).toBe(true);
  });

  it("a recording is exactly what is heard", () => {
    const { fx, heard } = play(busy, 2, [[0.5, { take: true }], [0.8, { mode: "crush", x: 0.5, y: 0.5, on: true }]]);
    const t = fx.took, all = t.l.flatMap((p: Float32Array) => [...p]);
    const from = Math.ceil((0.5 * SR) / B) * B;
    expect(t.n).toBe(heard[0]!.length - from);
    for (let i = 0; i < t.n; i += 7) expect(all[i]).toBeCloseTo(heard[0]![from + i]!, 6);
  });
});
