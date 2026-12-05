import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { generateBeatTS, generateMelodyTS, instantiateBrain, scaleMask, ROLES, BRAIN_STYLES } from "./beat-brain";

const wasmBytes = readFileSync(new URL("../../public/wasm/beat-brain.wasm", import.meta.url));
const MINOR = scaleMask([0, 2, 3, 5, 7, 8, 10]);

describe("Beat Brain: Rust/WASM ⇄ TypeScript parity (golden)", async () => {
  const w = await instantiateBrain(wasmBytes);
  it("beats are bit-identical for every style, length and a spread of seeds/knobs", () => {
    let compared = 0;
    for (let style = 0; style < BRAIN_STYLES.length; style++) {
      for (const steps of [16, 32, 64]) {
        for (const [seed, dens, cx] of [[1, 50, 50], [42, 10, 90], [0xdeadbeef, 100, 0], [7, 73, 31]] as const) {
          const ptr = w.bb_generate_beat(style, steps, seed >>> 0, dens, cx, 48);
          const fromWasm = new Uint8Array(w.memory.buffer, ptr, ROLES * steps).slice();
          expect(Array.from(fromWasm)).toEqual(Array.from(generateBeatTS(style, steps, seed >>> 0, dens, cx, 48)));
          compared++;
        }
      }
    }
    expect(compared).toBe(96);
  });
  it("negative control: the comparison can fail (a different seed differs)", () => {
    const ptr = w.bb_generate_beat(0, 32, 2, 50, 50, 48);
    const fromWasm = Array.from(new Uint8Array(w.memory.buffer, ptr, ROLES * 32));
    expect(fromWasm).not.toEqual(Array.from(generateBeatTS(0, 32, 3, 50, 50, 48)));
    expect(w.bb_version()).toBe(1);
  });
  it("melodies and basslines are identical too", () => {
    for (const mode of [0, 1]) for (const seed of [3, 99, 123456]) for (const steps of [16, 64]) {
      const count = w.bb_generate_melody(mode, MINOR, 9, mode ? 36 : 60, steps, seed, 55, 64);
      const b = new Uint8Array(w.memory.buffer, w.bb_notes_ptr(), count * 4);
      const fromWasm = Array.from({ length: count }, (_, i) => ({ step: b[i * 4], len: b[i * 4 + 1], midi: b[i * 4 + 2], vel: b[i * 4 + 3] }));
      expect(fromWasm).toEqual(generateMelodyTS(mode, MINOR, 9, mode ? 36 : 60, steps, seed, 55, 64));
    }
  });
});

describe("Beat Brain heuristics", () => {
  const row = (b: Uint8Array, r: number, steps: number) => Array.from(b.slice(r * steps, (r + 1) * steps));
  it("respects each style's anchors: boom-bap backbeat, house four-on-the-floor, kick on the one", () => {
    const bb = generateBeatTS(1, 32, 5, 50, 50, 64);
    const snare = row(bb, 1, 32);
    for (const s of [4, 12, 20, 28]) expect(snare[s]).toBeGreaterThan(0);
    const house = generateBeatTS(2, 16, 5, 50, 50, 64);
    for (const s of [0, 4, 8, 12]) expect(house[s]).toBeGreaterThan(0);
    for (let style = 0; style < 8; style++) expect(generateBeatTS(style, 16, 11, 50, 50, 32)[0]).toBeGreaterThan(0);
  });
  it("density knob is wired: denser setting → more hits (threshold-at-extremes check)", () => {
    const count = (b: Uint8Array) => b.filter((v) => v > 0).length;
    let sparse = 0, dense = 0;
    for (let seed = 1; seed <= 12; seed++) { sparse += count(generateBeatTS(0, 32, seed, 0, 50, 64)); dense += count(generateBeatTS(0, 32, seed, 100, 50, 64)); }
    expect(dense).toBeGreaterThan(sparse * 1.3);
  });
  it("best-of-N actually curates: more candidates never scores worse than one random draw", async () => {
    const { scoreBeat } = await import("./beat-brain");
    for (let seed = 1; seed <= 10; seed++) {
      const one = generateBeatTS(1, 32, seed, 50, 50, 1);
      const many = generateBeatTS(1, 32, seed, 50, 50, 128);
      expect(scoreBeat(1, 32, 50, 50, many)).toBeGreaterThanOrEqual(scoreBeat(1, 32, 50, 50, one));
    }
  });
  it("different seeds give different beats (it is randomized), same seed the same beat", () => {
    expect(Array.from(generateBeatTS(0, 32, 1, 50, 50, 64))).toEqual(Array.from(generateBeatTS(0, 32, 1, 50, 50, 64)));
    const distinct = new Set(Array.from({ length: 10 }, (_, i) => generateBeatTS(0, 32, i + 1, 50, 50, 64).join(",")));
    expect(distinct.size).toBeGreaterThanOrEqual(8);
  });
  it("melody notes stay in key and in range; it ends on the tonic or the octave/fifth", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const notes = generateMelodyTS(0, MINOR, 9, 60, 64, seed, 50, 96);
      expect(notes.length).toBeGreaterThan(8);
      for (const n of notes) {
        expect(MINOR & (1 << ((n.midi - 9 + 120) % 12))).not.toBe(0);
        expect(n.step + n.len).toBeLessThanOrEqual(64);
      }
      const lastPc = (notes.at(-1)!.midi - 9 + 120) % 12;
      expect([0]).toContain(lastPc); // tonic (degree 0 or 7 = octave)
    }
  });
  it("basslines move: never one repeated note in the vast majority of rolls (regression: was 196/200 monotone)", () => {
    let mono = 0;
    for (let seed = 1; seed <= 100; seed++) if (new Set(generateMelodyTS(1, MINOR, 0, 36, 16, seed, 50, 160).map((n) => n.midi)).size < 2) mono++;
    expect(mono).toBeLessThan(10);
  });
  it("basslines sit low and lean on the root", () => {
    const notes = generateMelodyTS(1, MINOR, 9, 36, 32, 4, 50, 96);
    expect(Math.max(...notes.map((n) => n.midi))).toBeLessThan(60);
    const roots = notes.filter((n) => (n.midi - 9 + 120) % 12 === 0).length;
    expect(roots / notes.length).toBeGreaterThan(0.3);
  });
});
