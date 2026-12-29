import { describe, expect, it } from "vitest";
import { limitTruePeak, masterTo, normalizePeak } from "./limiter";
import { measureLoudness } from "./loudness";

const RATE = 44100;
/** a beat: decaying kicks, hats and a chord */
const beat = (sec: number, level = 0.8): Float32Array[] => {
  let s = 5;
  const hat = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 2147483648 - 1; };
  return [0.9, 1].map((side) => Float32Array.from({ length: sec * RATE }, (_, i) => {
    const t = i / RATE, k = t % 0.5, h = t % 0.25;
    return level * side * (0.7 * Math.exp(-k * 9) * Math.sin(330 * k + 25 * (1 - Math.exp(-k * 30))) + 0.2 * Math.exp(-h * 60) * hat() + 0.06 * (Math.sin(1382 * t) + Math.sin(1741 * t) + Math.sin(2071 * t)));
  }));
};
const sine = (hz: number, amp: number) => Float32Array.from({ length: 2 * RATE }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / RATE));
const distortion = (y: Float32Array, hz: number) => { // everything that isn't the tone, over a whole number of its periods
  const from = RATE / 2, n = RATE;
  let a = 0, b = 0, all = 0;
  for (let i = from; i < from + n; i++) { const w = (2 * Math.PI * hz * i) / RATE; a += y[i]! * Math.sin(w); b += y[i]! * Math.cos(w); all += y[i]! ** 2; }
  return Math.sqrt(Math.max(0, all - (2 * (a * a + b * b)) / n) / all);
};

describe("limiter", () => {
  it("never lets a true peak over the ceiling, however hard it is driven", () => {
    for (const gain of [0, 3, 9, 20]) for (const ceiling of [-1, -0.3]) {
      const out = limitTruePeak(beat(3), RATE, ceiling, gain), l = measureLoudness(out.data, RATE);
      expect(l.truePeak).toBeLessThanOrEqual(ceiling);
      expect(l.samplePeak).toBeLessThanOrEqual(ceiling);
    }
  });
  it("leaves audio under the ceiling alone, sample for sample", () => {
    const x = beat(1, 0.3), out = limitTruePeak(x, RATE, -1);
    expect(out.reductionDb).toBe(0);
    expect(out.data[0]!.every((v, i) => v === x[0]![i])).toBe(true);
  });
  it("keeps steady notes clean: under 0.1% distortion with 4 dB of limiting", () => {
    for (const hz of [45, 100, 1000, 5000]) expect(distortion(limitTruePeak([sine(hz, 0.9)], RATE, -1, 4).data[0]!, hz)).toBeLessThan(0.001);
  });
  it("turns both sides down together", () => {
    const loud = sine(200, 1), quiet = loud.map((v) => v * 0.25), [l, r] = limitTruePeak([loud, quiet], RATE, -6).data as [Float32Array, Float32Array];
    for (let i = 1000; i < 5000; i++) if (Math.abs(l[i]!) > 0.01) expect(r[i]! / l[i]!).toBeCloseTo(0.25, 4);
  });
  it("survives broken samples, silence and nothing", () => {
    const out = limitTruePeak([Float32Array.of(0, NaN, Infinity, 5, -5, 0)], RATE, -1, 6);
    expect(out.data[0]!.every(Number.isFinite)).toBe(true);
    expect(masterTo([new Float32Array(RATE)], RATE, -14, -1).data[0]!.every((v) => v === 0)).toBe(true);
    expect(limitTruePeak([new Float32Array(0)], RATE, -1).data[0]).toHaveLength(0);
  });
});

describe("loudness targets", () => {
  it("lands within 0.1 LU, up or down, under the ceiling", () => {
    const mix = beat(6);
    for (const lufs of [-20, -16, -14, -11]) {
      const m = masterTo(mix, RATE, lufs, -1);
      expect(Math.abs(measureLoudness(m.data, RATE).integrated - lufs)).toBeLessThan(0.1);
      expect(m.after.truePeak).toBeLessThanOrEqual(-1);
    }
  });
  it("says how much it had to limit", () => {
    expect(masterTo(beat(6), RATE, -22, -1).reductionDb).toBe(0);
    expect(masterTo(beat(6), RATE, -9, -1).reductionDb).toBeGreaterThan(4);
  });
  it("peak only: the true peak lands on the number and nothing is squashed", () => {
    const x = beat(2), m = normalizePeak(x, RATE, -1), g = m.data[0]![5000]! / x[0]![5000]!;
    expect(measureLoudness(m.data, RATE).truePeak).toBeCloseTo(-1, 2);
    expect(m.data[1]![9999]! / x[1]![9999]!).toBeCloseTo(g, 4);
  });
});
