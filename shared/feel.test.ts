import { describe, expect, it } from "vitest";
import { applyFeel, applyFeelToNotes, FACTORY_FEELS, feelFromSteps } from "./feel";
import { swungTick, TICKS_PER_STEP } from "./time";
import type { Step } from "./project";

const step = (index: number, velocity = 0.8, micro = 0): Step => ({ index, velocity, micro, probability: 1 });
const heard = (s: Step, swing: number) => swungTick(s.index * TICKS_PER_STEP, swing) + s.micro;

describe("feel templates", () => {
  it("a saved feel lands another part at the same moments, whatever swing either pattern has", () => {
    const source = [step(0), step(1, 0.5, 2), step(2), step(3, 0.5, 2)];
    const feel = feelFromSteps(source, 16, 0.5, "mine", "f1")!;
    for (const swing of [0, 0.5, 0.8]) {
      const out = applyFeel([step(0), step(1), step(2), step(3)], feel, swing);
      out.forEach((s, i) => expect(Math.abs(heard(s, swing) - heard(source[i]!, 0.5))).toBeLessThanOrEqual(0.51));
    }
  });
  it("copies accents, keeps the part's own loudness, and leaves unknown steps alone", () => {
    const feel = feelFromSteps([step(0, 1), step(2, 0.5)], 16, 0, "a", "a")!;
    const out = applyFeel([step(0, 0.4), step(1, 0.4), step(2, 0.4)], feel, 0);
    expect(out[0]!.velocity).toBeGreaterThan(out[2]!.velocity);
    expect(out[1]!.velocity).toBe(0.4);
  });
  it("amount 0 changes nothing, and there is nothing to learn from silence", () => {
    const s = [step(1, 0.6, 3)];
    expect(applyFeel(s, FACTORY_FEELS.find((f) => f.id === "mpc-66")!, 0, 0)).toEqual(s);
    expect(feelFromSteps([], 16, 0, "x", "x")).toBeNull();
  });
  it("moves piano-roll notes too but not triplets", () => {
    const mk = (startTick: number) => ({ id: String(startTick), pitch: 60, startTick, lengthTicks: 12, velocity: 0.8, pan: 0, probability: 1 });
    const feel = FACTORY_FEELS.find((f) => f.id === "mpc-62")!;
    expect(applyFeelToNotes([mk(0), mk(24), mk(32)], feel, 0).map((n) => n.startTick)).toEqual([0, 30, 32]);
  });
  it("factory feels are full bars inside the micro-timing range", () => {
    for (const f of FACTORY_FEELS) {
      expect([f.timing.length, f.accent.length]).toEqual([16, 16]);
      expect(Math.max(...f.timing.map(Math.abs))).toBeLessThanOrEqual(12);
    }
  });
});
