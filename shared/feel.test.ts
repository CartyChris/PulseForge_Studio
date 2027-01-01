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
    expect(applyFeelToNotes([mk(0), mk(24), { ...mk(32), lengthTicks: 16 }], feel, 0).map((n) => n.startTick)).toEqual([0, 30, 32]); // a triplet-length note stays
  });
  it("factory feels are full bars inside the micro-timing range", () => {
    for (const f of FACTORY_FEELS) {
      expect([f.timing.length, f.accent.length]).toEqual([16, 16]);
      expect(Math.max(...f.timing.map(Math.abs))).toBeLessThanOrEqual(12);
    }
  });
});

describe("feel on piano-roll notes, heard the way the engine plays them", () => {
  const mk = (startTick: number, lengthTicks = 12) => ({ id: String(startTick), pitch: 60, startTick, lengthTicks, velocity: 0.8, pan: 0, probability: 1 });
  const heard = (ns: { startTick: number }[], swing: number) => ns.map((n) => swungTick(n.startTick, swing));
  const feel = (id: string) => FACTORY_FEELS.find((f) => f.id === id)!;
  it("Straight under 50% swing takes the swing back out (as near as the engine can play: a tick early)", () => {
    const h = heard(applyFeelToNotes([0, 24, 48, 72].map((t) => mk(t)), feel("straight"), 0.5), 0.5);
    [0, 24, 48, 72].forEach((t, i) => expect(Math.abs(h[i]! - t)).toBeLessThanOrEqual(1)); // it was 30 and 78 before
  });
  it("MPC swing lands late, never early, whatever the pattern's own swing", () => {
    for (const sw of [0, 0.3, 0.5]) {
      const h = heard(applyFeelToNotes([0, 24, 48, 72].map((t) => mk(t)), feel("mpc-58"), sw), sw);
      expect(h[1]).toBeGreaterThan(24); expect(h[3]).toBeGreaterThan(72);
      // 58% = 3.84 ticks late; at 50% swing the off-16ths can't be heard earlier than +6, so that is the nearest
      expect(Math.abs(h[1]! - 24 - Math.max(3.84, sw * 12))).toBeLessThanOrEqual(1);
    }
  });
  it("a feel can always be changed again, back to straight included", () => {
    const shuffled = applyFeelToNotes([0, 24, 48, 72].map((t) => mk(t)), feel("mpc-66"), 0);
    expect(heard(applyFeelToNotes(shuffled, feel("straight"), 0), 0)).toEqual([0, 24, 48, 72]);
  });
  it("triplet notes stay where they are", () => {
    const trip = [0, 16, 32].map((t) => mk(t, 16));
    expect(applyFeelToNotes(trip, feel("mpc-62"), 0.4)).toEqual(trip);
  });
});
