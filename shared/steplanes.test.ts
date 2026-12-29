import { describe, it, expect } from "vitest";
import { LANES, describeStep, drawLane } from "./steplanes";
import { patchSteps } from "./patterntools";
import type { Step } from "./project";

const s = (index: number, more: Partial<Step> = {}): Step => ({ index, velocity: 0.8, probability: 1, micro: 0, ...more });
const lane = (id: string) => LANES.find((l) => l.id === id)!;
const draw = (steps: Step[], id: string, a: [number, number], b: [number, number]) =>
  drawLane(steps, lane(id), { i: a[0], y: a[1] }, { i: b[0], y: b[1] }, (st, i, patch) => patchSteps(st, i, i, patch));

describe("the graph lane", () => {
  it("what you draw is what it shows: every lane reads its own values back", () => {
    for (const l of LANES) for (const y of [0.05, 0.3, 0.5, 0.75, 1]) {
      const h = l.height(patchSteps([s(0)], 0, 0, l.patch(y))[0]!);
      expect(l.patch(h)).toEqual(l.patch(y));
    }
  });
  it("top and bottom reach the ends of each range, and the middle is nothing", () => {
    expect(LANES.map((l) => [l.patch(0), l.patch(1)])).toEqual([
      [{ velocity: 0.05 }, { velocity: 1 }], [{ probability: 0.05 }, { probability: 1 }], [{ micro: -12 }, { micro: 12 }],
      [{ pitch: -12 }, { pitch: 12 }], [{ pan: -1 }, { pan: 1 }], [{ ratchet: 1 }, { ratchet: 8 }]]);
    for (const id of ["timing", "pitch", "pan"]) expect(Object.values(lane(id).patch(0.5)).map((v) => Math.abs(Number(v)))).toEqual([0]);
  });
  it("a fast drag draws a line through every hit it passed, either way, and adds none", () => {
    const row = [s(0), s(2), s(4), s(8)];
    expect(draw(row, "velocity", [0, 1], [8, 0.2]).map((x) => x.velocity)).toEqual([0.8, 0.8, 0.6, 0.2]);
    expect(draw(row, "velocity", [8, 0.2], [0, 1]).map((x) => x.velocity)).toEqual([1, 0.8, 0.6, 0.8]);
    expect(draw(row, "roll", [2, 0.5], [2, 0.5]).map((x) => x.ratchet)).toEqual([undefined, 3, undefined, undefined]);
  });
  it("describes a step in words", () => {
    expect(describeStep(s(0))).toBe("80%");
    expect(describeStep(s(0, { probability: 0.5, micro: -3, ratchet: 3, pitch: 2, pan: -0.5, every: [1, 4] })))
      .toBe("80%, 50% chance, 3 ticks early, rolls 3 times, +2 semitones, pan 50% left, plays 1 of 4");
  });
});
