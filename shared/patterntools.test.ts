import { describe, it, expect } from "vitest";
import { fillEnding, ghostNotes, shiftSteps, polyrhythm, accentEvery, thin, reverseSteps, ratchet, recordTap, nextRepeatTick, REPEAT_RATES, patchSteps, paintSteps, copySteps, pasteSteps, nudgeSteps, fillEvery, fillLastBeat, kitFill } from "./patterntools";
import type { Step } from "./project";
import { stepHits } from "./stepplay";

const s = (index: number, velocity = 0.85): Step => ({ index, velocity, probability: 1, micro: 0 });

describe("pattern tools", () => {
  it("fillEnding only writes into the last N steps and stays in range", () => {
    const out = fillEnding(16, 4, 1, 3);
    expect(out.length).toBeGreaterThan(0);
    for (const st of out) {
      expect(st.index).toBeGreaterThanOrEqual(12);
      expect(st.index).toBeLessThan(16);
      expect(st.velocity).toBeGreaterThan(0);
      expect(st.velocity).toBeLessThanOrEqual(1);
    }
  });

  it("fillEnding is deterministic for a seed and varies across seeds", () => {
    expect(fillEnding(16, 6, 0.5, 42)).toEqual(fillEnding(16, 6, 0.5, 42));
    const a = JSON.stringify(fillEnding(16, 8, 0.5, 1));
    const b = JSON.stringify(fillEnding(16, 8, 0.5, 999));
    expect(a).not.toBe(b);
  });

  it("ghostNotes keeps every original step and only adds quiet off-downbeat hits", () => {
    const orig = [s(0), s(4), s(8)];
    const out = ghostNotes(orig, 16, 1, 5);
    for (const o of orig) expect(out).toContainEqual(o);
    const added = out.filter((x) => !orig.some((o) => o.index === x.index));
    expect(added.length).toBeGreaterThan(0);
    for (const g of added) {
      expect(g.index % 4).not.toBe(0);       // downbeats stay clear
      expect(g.velocity).toBeLessThan(0.5);  // ghosts are quiet
    }
    expect(new Set(out.map((x) => x.index)).size).toBe(out.length); // no duplicate slots
  });

  it("shiftSteps rotates and wraps without losing steps", () => {
    const out = shiftSteps([s(0), s(15)], 1, 16);
    expect(out.map((x) => x.index).sort((a, b) => a - b)).toEqual([0, 1]); // 15 wrapped to 0
    expect(out).toHaveLength(2);
    // full rotation is identity
    expect(shiftSteps([s(3), s(7)], 16, 16).map((x) => x.index)).toEqual([3, 7]);
    // negative shift wraps the other way
    expect(shiftSteps([s(0)], -1, 16)[0]!.index).toBe(15);
  });

  it("polyrhythm places hits every N steps against the grid", () => {
    expect(polyrhythm(16, 3).map((x) => x.index)).toEqual([0, 3, 6, 9, 12, 15]);
    expect(polyrhythm(16, 3, 1).map((x) => x.index)).toEqual([1, 4, 7, 10, 13]);
    expect(polyrhythm(8, 1)).toHaveLength(8);
  });

  it("accentEvery boosts only matching steps and clamps at 1", () => {
    const out = accentEvery([s(0, 0.5), s(2, 0.5), s(4, 0.95)], 4, 0.3);
    const byIdx = Object.fromEntries(out.map((x) => [x.index, x.velocity]));
    expect(byIdx[0]).toBeCloseTo(0.8);
    expect(byIdx[2]).toBeCloseTo(0.5);  // not on the accent grid
    expect(byIdx[4]).toBe(1);           // clamped
  });

  it("thin never removes downbeats", () => {
    const dense = Array.from({ length: 16 }, (_, i) => s(i));
    const out = thin(dense, 1, 2); // fraction 1 = drop everything droppable
    expect(out.map((x) => x.index)).toEqual([0, 4, 8, 12]);
  });

  it("reverseSteps mirrors within the pattern length", () => {
    expect(reverseSteps([s(0), s(15)], 16).map((x) => x.index)).toEqual([0, 15]);
    expect(reverseSteps([s(1)], 16)[0]!.index).toBe(14);
    // double reverse is identity
    expect(reverseSteps(reverseSteps([s(2), s(5)], 16), 16).map((x) => x.index)).toEqual([2, 5]);
  });

  it("ratchet makes one step roll evenly, for every count (triples used to land at 0, 8, 12)", () => {
    for (const n of [2, 3, 4, 6, 8]) {
      const out = ratchet([s(0), s(4, 1)], 4, n);
      expect(out).toEqual([s(0), { ...s(4, 1), ratchet: n }]);
      const ticks = stepHits({ lengthSteps: 16, steps: { c: out } }, "c", 0, 0).filter((h) => h.step === 4).map((h) => h.tick);
      expect(ticks).toEqual(Array.from({ length: n }, (_, k) => 96 + (k * 24) / n));
    }
  });

  it("ratchet is a no-op for a missing step or count < 2", () => {
    const src = [s(0)];
    expect(ratchet(src, 9, 3)).toEqual(src);
    expect(ratchet(src, 0, 1)).toEqual(src);
  });
});

describe("live recording & note repeat", () => {
  it("snaps taps to the nearest 16th, wrapping around the loop", () => {
    let s = recordTap([], 25, 16, 0.9); // just after step 1
    expect(s).toEqual([{ index: 1, velocity: 0.9, probability: 1, micro: 0 }]);
    s = recordTap(s, 16 * 24 + 47, 16, 0.7); // second time round the loop, near step 2
    expect(s.map((x) => x.index)).toEqual([1, 2]);
    expect(recordTap([], 16 * 24 - 5, 16, 1)[0]!.index).toBe(0); // late tap at the loop end → downbeat
  });
  it("unquantized keeps the feel as micro-timing; overdubs never erase, louder wins", () => {
    expect(recordTap([], 30, 16, 0.8, false)[0]).toMatchObject({ index: 1, micro: 6 });
    expect(recordTap([], 16, 16, 0.8, false)[0]).toMatchObject({ index: 1, micro: -8 });
    const once = recordTap([], 0, 16, 0.5);
    expect(recordTap(once, 2, 16, 0.9)).toEqual([{ index: 0, velocity: 0.9, probability: 1, micro: 0 }]);
    expect(recordTap(once, 2, 16, 0.2)[0]!.velocity).toBe(0.5);
  });
  it("note repeat locks to the grid", () => {
    expect(nextRepeatTick(0, 24)).toBe(0);
    expect(nextRepeatTick(25, 24)).toBe(48);
    expect(nextRepeatTick(33, 32)).toBe(64);
    expect(REPEAT_RATES.map((r) => r.ticks)).toEqual([96, 48, 32, 24, 16, 12]);
  });
});

describe("editing a range of steps", () => {
  const row = () => [s(0), s(3, 0.5), s(4), s(12)];
  it("patches only the range, and a reset field leaves no trace", () => {
    const out = patchSteps(row(), 3, 4, { pitch: 5, every: [2, 4] });
    expect(out.map((x) => [x.index, x.pitch, x.every])).toEqual([[0, undefined, undefined], [3, 5, [2, 4]], [4, 5, [2, 4]], [12, undefined, undefined]]);
    expect(patchSteps(out, 0, 15, { pitch: 0, every: null, ratchet: 1, pan: 0 })).toEqual(row());
  });
  it("a recorded roll moves together and becomes one rolling step when a roll is set", () => {
    const two = [{ ...s(2), micro: -8 }, { ...s(2), micro: 8 }];
    expect(patchSteps(two, 2, 2, { micro: -10 }).map((x) => x.micro)).toEqual([-10, 6]);
    expect(patchSteps(two, 2, 2, { ratchet: 3 })).toHaveLength(1);
  });
  it("paints without replacing what is there, and erases", () => {
    expect(paintSteps(row(), [2, 3, 4], true).map((x) => [x.index, x.velocity])).toEqual([[0, 0.85], [2, 0.85], [3, 0.5], [4, 0.85], [12, 0.85]]);
    expect(paintSteps(row(), [3, 4, 5], false).map((x) => x.index)).toEqual([0, 12]);
    const same = row();
    expect(paintSteps(same, [0, 3], true)).toBe(same); // nothing changed: no edit, no undo step
  });
  it("copies, pastes over what is there, and never writes past the end", () => {
    const clip = copySteps(row(), 3, 6);
    expect(clip.map((x) => x.index)).toEqual([0, 1]);
    expect(pasteSteps(row(), clip, 12, 4, 16).map((x) => [x.index, x.velocity])).toEqual([[0, 0.85], [3, 0.5], [4, 0.85], [12, 0.5], [13, 0.85]]);
    expect(pasteSteps([], clip, 15, 4, 16).map((x) => x.index)).toEqual([15]);
  });
  it("nudges a selection, stops at the edges, and rolls a whole row round", () => {
    expect(nudgeSteps(row(), 3, 4, 1, 16).map((x) => x.index)).toEqual([0, 4, 5, 12]);
    expect(nudgeSteps(row(), 0, 4, -1, 16)).toEqual(row());
    expect(nudgeSteps(row(), 0, 15, -1, 16).map((x) => x.index)).toEqual([2, 3, 11, 15]);
  });
  it("fills every N steps with an offset and keeps the hits already on that grid", () => {
    expect(fillEvery(row(), 4, 0, 16).map((x) => x.index)).toEqual([0, 4, 8, 12]);
    expect(fillEvery(row(), 8, 3, 16).map((x) => [x.index, x.velocity])).toEqual([[3, 0.5], [11, 0.85]]);
  });
  it("the last-beat fill rises, ends in a roll and leaves the rest alone", () => {
    for (let seed = 1; seed < 40; seed++) {
      const out = fillLastBeat(row(), 16, 4, seed * 7919);
      expect(out.filter((x) => x.index < 12)).toEqual([s(0), s(3, 0.5), s(4)]);
      const beat = out.filter((x) => x.index >= 12);
      expect(beat.map((x) => x.index)).toEqual([12, 13, 14, 15]);
      for (let k = 1; k < 4; k++) expect(beat[k]!.velocity).toBeGreaterThan(beat[k - 1]!.velocity);
      expect([2, 3, 4]).toContain(beat[3]!.ratchet);
    }
  });
  it("the kit fill clears the hats, builds the snare and leaves other rows out", () => {
    const out = kitFill({ kick: [s(0), s(14)], snare: [s(4)], "hat-closed": [s(10), s(12), s(14)], cowbell: [s(1)] }, 16, 4, 5);
    expect(out["hat-closed"]!.map((x) => x.index)).toEqual([10]);
    expect(out.kick!.map((x) => x.index)).toEqual([0, 12]);
    expect(out.snare!.map((x) => x.index)).toEqual([4, 12, 13, 14, 15]);
    expect(out.cowbell).toBeUndefined();
  });
});

describe("note repeat writes even hits", () => {
  const played = (rate: number, jitter: number[]) => {
    let row: Step[] = [];
    for (let t = 0, k = 0; t < 16 * 24; t += rate, k++) row = recordTap(row, t + jitter[k % jitter.length]!, 16, 0.8, true, rate);
    return stepHits({ lengthSteps: 16, steps: { c: row } }, "c", 0, 0).map((h) => h.tick);
  };
  it("every rate comes back exactly on its grid, however late the timers fire", () => {
    for (const { ticks } of REPEAT_RATES) {
      expect(played(ticks, [0, 3, 1, 4])).toEqual(Array.from({ length: (16 * 24) / ticks }, (_, k) => k * ticks));
    }
  });
  it("a second pass over the same roll adds nothing", () => {
    let row = recordTap([], 0, 16, 0.8, true, 12);
    row = recordTap(row, 12, 16, 0.8, true, 12);
    expect(row).toEqual([{ ...s(0, 0.8), ratchet: 2 }]);
    expect(recordTap(recordTap(row, 384, 16, 0.6, true, 12), 396, 16, 0.6, true, 12)).toEqual(row);
  });
});
