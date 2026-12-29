import { describe, expect, it } from "vitest";
import { LoudnessMeter, kWeighting, measureLoudness } from "./loudness";

const sine = (hz: number, amp: number, sec: number, rate: number) => Float32Array.from({ length: Math.round(sec * rate) }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate + 0.6));
/** xorshift noise, so ffmpeg measured the very same samples */
const noise = (n: number, seed: number, amp: (i: number) => number) => {
  let s = seed;
  return Float32Array.from({ length: n }, (_, i) => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) / 2147483648 - 1) * amp(i); });
};

/** Integrated, range, true peak as printed by ffmpeg 6.1's ebur128=peak=true for these exact signals. */
const FFMPEG: Array<[string, number, () => Float32Array[], { i: number; lra: number; tp: number }]> = [
  ["tone 997 Hz", 44100, () => [sine(997, 0.1, 6, 44100), sine(997, 0.1, 6, 44100)], { i: -20, lra: 0, tp: -20 }],
  ["tone 997 Hz", 48000, () => [sine(997, 0.1, 6, 48000), sine(997, 0.1, 6, 48000)], { i: -20, lra: 0, tp: -20 }],
  ["bass and air", 96000, () => [sine(60, 0.3, 5, 96000), sine(9000, 0.2, 5, 96000)], { i: -12, lra: 0, tp: -10.5 }],
  ["quiet then loud noise", 44100, () => [noise(44100 * 12, 1, (i) => (i < 44100 * 6 ? 0.05 : 0.4)), noise(44100 * 12, 7, (i) => (i < 44100 * 6 ? 0.05 : 0.4))], { i: -6.7, lra: 18.1, tp: -2.6 }],
  ["pulsing beat", 48000, () => [0, 1].map((c) => { const t = sine(55, 0.8, 10, 48000), h = noise(480000, 3 + c, (i) => 0.3 * Math.exp(-(i % 12000) / 900)); return t.map((v, i) => v * Math.exp(-(i % 24000) / 5000) + h[i]!); }), { i: -15.1, lra: 0, tp: 1.3 }],
];

describe("loudness", () => {
  it("K-weighting at 48 kHz is the table printed in BS.1770", () => {
    const [shelf, high] = kWeighting(48000);
    expect(shelf.b0).toBeCloseTo(1.53512485958697, 6);
    expect(shelf.a1).toBeCloseTo(-1.69065929318241, 6);
    expect(shelf.a2).toBeCloseTo(0.73248077421585, 6);
    expect(high.a1).toBeCloseTo(-1.99004745483398, 6);
    expect(high.a2).toBeCloseTo(0.99007225036621, 6);
  });
  for (const [name, rate, make, want] of FFMPEG) {
    it(`agrees with ffmpeg: ${name} at ${rate}`, () => {
      const got = measureLoudness(make(), rate);
      expect(Math.abs(got.integrated - want.i)).toBeLessThan(0.11); // ffmpeg prints one decimal
      expect(Math.abs(got.range - want.lra)).toBeLessThan(0.16);
      expect(Math.abs(got.truePeak - want.tp)).toBeLessThan(0.2);
    });
  }
  it("a full-scale 997 Hz tone in one channel reads -3.01 LUFS", () => {
    const one = measureLoudness([sine(997, 1, 5, 48000), new Float32Array(5 * 48000)], 48000);
    expect(one.integrated).toBeCloseTo(-3.01, 1);
    expect(one.momentaryMax).toBeCloseTo(-3.01, 1);
    expect(one.shortTermMax).toBeCloseTo(-3.01, 1);
  });
  it("finds the peak between samples", () => {
    const x = Float32Array.from({ length: 44100 }, (_, i) => 0.5 * Math.sin((Math.PI / 2) * i + Math.PI / 4)); // every sample at 0.354, the wave at 0.5
    const got = measureLoudness([x], 44100);
    expect(got.samplePeak).toBeCloseTo(-9.03, 1);
    expect(Math.abs(got.truePeak - -6.02)).toBeLessThan(0.2);
  });
  it("gives the same answer in any chunk size", () => {
    const [, rate, make] = FFMPEG[3]!, data = make(), whole = measureLoudness(data, rate), m = new LoudnessMeter(rate, 2);
    for (let at = 0, n = 1; at < data[0]!.length; at += n, n = (n * 7) % 5003) m.push(data, at, Math.min(data[0]!.length, at + n));
    const parts = m.result();
    expect(parts.integrated).toBeCloseTo(whole.integrated, 6);
    expect(parts.truePeak).toBeCloseTo(whole.truePeak, 6);
  });
  it("silence is -Infinity, and a short hit is still measured", () => {
    expect(measureLoudness([new Float32Array(44100)], 44100).integrated).toBe(-Infinity);
    expect(measureLoudness([sine(997, 0.1, 0.2, 44100)], 44100).integrated).toBeCloseTo(-23, 0);
  });
});
