import { describe, expect, it } from "vitest";
import { quantize } from "./dither";

const RATE = 44100;
const tone = (hz: number, amp: number) => Float32Array.from({ length: RATE }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / RATE));
const level = (x: ArrayLike<number>, hz: number) => { let a = 0, b = 0; for (let i = 0; i < x.length; i++) { a += x[i]! * Math.sin((2 * Math.PI * hz * i) / RATE); b += x[i]! * Math.cos((2 * Math.PI * hz * i) / RATE); } return (2 * Math.hypot(a, b)) / x.length; };

describe("rounding to whole samples", () => {
  it("rounds to the nearest step, not towards zero", () => {
    expect([...quantize([0.6 / 32768, -0.6 / 32768, 0.4 / 32768, 1, -1, 7, NaN], 16, "off")]).toEqual([1, -1, 0, 32767, -32768, 32767, 0]);
  });
  it("a tone smaller than one step survives with dither, and vanishes without", () => {
    const x = tone(1000, 0.4 / 32768);
    expect(level(quantize(x, 16, "off"), 1000)).toBe(0);
    expect(level(quantize(x, 16, "tpdf"), 1000)).toBeCloseTo(0.4, 1);
    expect(level(quantize(x, 16, "shaped"), 1000)).toBeCloseTo(0.4, 1);
  });
  it("breaks up the harmonics that rounding adds to a quiet tone", () => {
    const x = tone(1000, 1.2 / 32768);
    expect(level(quantize(x, 16, "off"), 3000)).toBeGreaterThan(0.05);
    expect(level(quantize(x, 16, "tpdf"), 3000)).toBeLessThan(0.03);
  });
  it("shaping moves the hiss out of the 2-5 kHz range", () => {
    const hiss = (d: "tpdf" | "shaped") => { const q = quantize(new Float32Array(RATE), 16, d); let p = 0; for (let hz = 2003; hz < 5000; hz += 41) p += level(q, hz) ** 2; return p; };
    expect(10 * Math.log10(hiss("shaped") / hiss("tpdf"))).toBeLessThan(-8);
  });
  it("is the same every time, and different in each channel", () => {
    const x = tone(100, 0.1);
    const a = quantize(x, 16, "tpdf", 1), same = quantize(x, 16, "tpdf", 1), other = quantize(x, 16, "tpdf", 2);
    expect(a.every((v, i) => v === same[i])).toBe(true);
    expect(a.every((v, i) => v === other[i])).toBe(false);
  });
});
