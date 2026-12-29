import { describe, it, expect } from "vitest";
import { passesInCycle, stepHits, stepsPerBar, stepsPerBeat, trackLength } from "./stepplay";
import type { Step } from "./project";

const s = (index: number, more: Partial<Step> = {}): Step => ({ index, velocity: 0.8, probability: 1, micro: 0, ...more });
const ticks = (steps: Step[], o: { len?: number; own?: number; pass?: number; swing?: number } = {}) =>
  stepHits({ lengthSteps: o.len ?? 16, steps: { c: steps }, ...(o.own ? { channelLengths: { c: o.own } } : {}) }, "c", o.pass ?? 0, o.swing ?? 0).map((h) => h.tick);

describe("what a row of steps plays", () => {
  it("a short row loops inside the pattern and parks what lies past its end", () => {
    expect(ticks([s(0), s(2), s(9)], { own: 6 })).toEqual([0, 48, 144, 192, 288, 336]);
    expect(trackLength({ lengthSteps: 16, channelLengths: { c: 40 } }, "c")).toBe(16);
  });
  it("plays '2 of 4' on the second pass of every four", () => {
    const heard = [0, 1, 2, 3, 4, 5].filter((pass) => ticks([s(0, { every: [2, 4] })], { pass }).length);
    expect(heard).toEqual([1, 5]);
  });
  it("swing pushes the whole roll, by where the step sits in the pattern", () => {
    expect(ticks([s(1, { ratchet: 3 })], { swing: 1 })).toEqual([36, 44, 52]);
    // a 5-step row: its step 1 lands on 5 the second time round, which is swung too, but on 10 not
    expect(ticks([s(0)], { own: 5, swing: 1 })).toEqual([0, 132, 240, 372]);
  });
  it("one full cycle covers every 'x of y', and stays bounded", () => {
    const p = (steps: Step[]) => ({ lengthSteps: 16, steps: { c: steps } });
    expect(passesInCycle(p([s(0)]))).toBe(1);
    expect(passesInCycle(p([s(0, { every: [1, 4] }), s(4, { every: [1, 3] })]))).toBe(12);
    expect(passesInCycle(p([5, 7, 8, 3].map((n, i) => s(i, { every: [1, n] }))))).toBe(256);
  });
  it("beats are shaded by the time signature", () => {
    expect([[4, 4], [3, 4], [6, 8], [7, 8], [12, 8], [5, 16], [2, 2]].map(([num, den]) => [stepsPerBeat({ num: num!, den: den! }), stepsPerBar({ num: num!, den: den! })]))
      .toEqual([[4, 16], [4, 12], [6, 12], [2, 14], [6, 24], [1, 5], [8, 16]]);
  });
});
