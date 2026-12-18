import { describe, expect, it } from "vitest";
import { splitStems, STEM_NAMES } from "./stem-split";

const RATE = 44100, SEC = 3, LEN = RATE * SEC;
const sine = (hz: number, g: number) => Float32Array.from({ length: LEN }, (_, i) => Math.sin((2 * Math.PI * hz * i) / RATE) * g);
const mix = (...p: Float32Array[]) => Float32Array.from({ length: LEN }, (_, i) => p.reduce((a, x) => a + x[i]!, 0));
const rms = (x: Float32Array) => { let s = 0; const a = x.subarray(RATE / 2, LEN - RATE / 2); for (const v of a) s += v * v; return Math.sqrt(s / a.length); };
let seed = 1; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
const clicks = Float32Array.from({ length: LEN }, (_, i) => { const t = i % (RATE / 4); return t < 400 ? rnd() * 0.8 * Math.exp(-t / 80) : 0; });

describe("on-device stem split", () => {
  it("the four stems add back up to the song", () => {
    const l = mix(sine(80, 0.3), sine(440, 0.2), clicks), r = mix(sine(80, 0.3), sine(440, 0.2), sine(900, 0.2), clicks);
    const s = splitStems([l, r], RATE);
    let worst = 0;
    for (let i = 0; i < LEN; i++) worst = Math.max(worst, Math.abs(STEM_NAMES.reduce((a, n) => a + s[n][0]![i]!, 0) - l[i]!), Math.abs(STEM_NAMES.reduce((a, n) => a + s[n][1]![i]!, 0) - r[i]!));
    expect(worst).toBeLessThan(1e-3);
  });
  it("puts each kind of sound in its own stem", () => {
    const loudest = (l: Float32Array, r: Float32Array) => { const s = splitStems([l, r], RATE); return [...STEM_NAMES].sort((a, b) => rms(s[b][0]!) + rms(s[b][1]!) - rms(s[a][0]!) - rms(s[a][1]!))[0]; };
    const wide = sine(1500, 0.05); // something off-centre, so the song counts as stereo
    expect(loudest(mix(clicks, wide), clicks)).toBe("drums");
    expect(loudest(mix(sine(70, 0.4), wide), sine(70, 0.4))).toBe("bass");
    expect(loudest(mix(sine(600, 0.4), wide), sine(600, 0.4))).toBe("vocals");
    expect(loudest(sine(600, 0.4), sine(601, 0.02))).toBe("other");
  });
  it("mono songs get no invented vocal", () => {
    const s = splitStems([sine(600, 0.4)], RATE);
    expect(rms(s.vocals[0]!)).toBeLessThan(1e-4);
    expect(rms(s.other[0]!)).toBeGreaterThan(0.2);
  });
  it("no clicks or level change where 20-second blocks meet", () => {
    const n = RATE * 22;
    const x = Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * 600 * i) / RATE) * 0.4);
    const s = splitStems([x], RATE);
    let worst = 0;
    for (let i = RATE * 19; i < RATE * 21; i++) worst = Math.max(worst, Math.abs(STEM_NAMES.reduce((a, m) => a + s[m][0]![i]!, 0) - x[i]!));
    expect(worst).toBeLessThan(1e-3);
  });
});
