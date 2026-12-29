import { describe, it, expect } from "vitest";
import { roomImpulse } from "./room";

const RATE = 8000;
const rms = (x: Float32Array, a: number, b: number) => Math.sqrt(x.slice(a * RATE, b * RATE).reduce((s, v) => s + v * v, 0) / ((b - a) * RATE));

describe("reverb impulse", () => {
  it("is the same every time, different left and right", () => {
    const [l, r] = roomImpulse(2, 0.02, RATE);
    expect(roomImpulse(2, 0.02, RATE)[0]).toEqual(l);
    let same = 0;
    for (let i = 0; i < l!.length; i++) same += l![i]! * r![i]!;
    expect(Math.abs(same)).toBeLessThan(0.1 * l!.reduce((s, v) => s + v * v, 0));
  });
  it("waits for the pre-delay, a 2 s one falls 42 dB in its first second, and it ends at nothing", () => {
    const [l] = roomImpulse(2, 0.1, RATE);
    expect(l!.length).toBe(Math.ceil(2.1 * RATE));
    expect(rms(l!, 0, 0.1)).toBe(0);
    expect(Math.abs(20 * Math.log10(rms(l!, 1.1, 1.2) / rms(l!, 0.1, 0.2)) + 41.9)).toBeLessThan(1.5); // ln 200 / ln 3 nepers a second
    expect(Math.abs(l![l!.length - 1]!)).toBeLessThan(1e-3);
  });
});
