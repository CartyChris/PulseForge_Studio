import { describe, it, expect } from "vitest";
import { panGain } from "./stereo-pan";

/** the Web Audio spec's equal-power panner for a one-channel and a two-channel input */
const monoLaw = (m: number, pan: number) => { const x = ((pan + 1) / 2) * (Math.PI / 2); return [m * Math.cos(x), m * Math.sin(x)]; };
const stereoLaw = (l: number, r: number, pan: number) => {
  const x = (pan <= 0 ? pan + 1 : pan) * (Math.PI / 2);
  return pan <= 0 ? [l + r * Math.cos(x), r * Math.sin(x)] : [l * Math.cos(x), r + l * Math.sin(x)];
};
const now = (l: number, r: number, pan: number) => stereoLaw(l * panGain(pan), r * panGain(pan), pan);
const PANS = Array.from({ length: 41 }, (_, i) => i / 20 - 1);

describe("pan law", () => {
  it("sound that is the same on both sides lands exactly where and as loud as before", () => {
    for (const p of PANS) {
      const [l, r] = now(0.6, 0.6, p), [ol, or] = monoLaw(0.6, p);
      expect(l).toBeCloseTo(ol!, 12);
      expect(r).toBeCloseTo(or!, 12);
    }
  });
  it("what differs between the sides survives; the old way lost it", () => {
    const [l, r] = now(0.5, -0.5, 0);
    expect(l! - r!).toBeCloseTo(Math.SQRT1_2, 12); // the same 3 dB as the middle
    expect(monoLaw((0.5 - 0.5) / 2, 0)).toEqual([0, 0]);
  });
});
