import { describe, expect, it } from "vitest";
import {
  chopToRhythm, CHOP_RHYTHMS, columnAt, compressVelocity, cutNote, glue, humanize, knifeCuts, laneFromHeight, laneScope, laneStroke, legato, limitRange, nearestGrid, quantize,
  randomizeVelocity, scaleLane, seeded, splitAt, splitInto, thinOut, tightenStrum, timeScale, toggleMuted,
} from "./rolltools";
import { strum } from "./notetools";
import type { Note } from "./project";

const n = (id: string, pitch: number, startTick = 0, lengthTicks = 96, velocity = 0.8): Note => ({ id, pitch, startTick, lengthTicks, velocity, pan: 0, probability: 1 });
const span = (x: Note[]) => x.map((a) => [a.startTick, a.lengthTicks]);
const total = (x: Note[]) => x.reduce((s, a) => s + a.lengthTicks, 0);

describe("glue and cut", () => {
  it("joins touching and overlapping notes of one pitch, not gaps, other pitches or muted ones", () => {
    expect(span(glue([n("a", 60, 0, 48), n("b", 60, 48, 48), n("c", 60, 90, 60)]))).toEqual([[0, 150]]);
    expect(glue([n("a", 60, 0, 40), n("b", 60, 48, 48)])).toHaveLength(2);
    expect(glue([n("a", 60, 0, 48), n("b", 61, 48, 48)])).toHaveLength(2);
    expect(glue([n("a", 60, 0, 48), { ...n("b", 60, 48, 48), muted: true }])).toHaveLength(2);
    expect(span(glue([n("a", 60, 0, 96), n("b", 60, 24, 24)]))).toEqual([[0, 96]]); // a short note inside a long one doesn't shorten it
    expect(glue([])).toEqual([]);
  });
  it("cuts into pieces that add up, with fresh ids after the first, and is undone by glue", () => {
    const pieces = cutNote(n("a", 60, 10, 100), [110, 10, 40, 40.2, 0, 70]);
    expect(span(pieces)).toEqual([[10, 30], [40, 30], [70, 40]]);
    expect(new Set(pieces.map((p) => p.id)).size).toBe(3);
    expect(pieces[0]!.id).toBe("a");
    expect(span(glue(pieces))).toEqual([[10, 100]]);
    expect(splitAt([n("a", 60, 0, 96), n("b", 62, 96, 96)], 48)).toHaveLength(3);
  });
  it("splits into equal parts without losing a tick, even when it doesn't divide", () => {
    for (const parts of [2, 3, 4, 6, 8]) {
      const out = splitInto([n("a", 60, 5, 97)], parts);
      expect(out).toHaveLength(parts);
      expect(total(out)).toBe(97);
      expect(Math.max(...out.map((x) => x.lengthTicks)) - Math.min(...out.map((x) => x.lengthTicks))).toBeLessThanOrEqual(1);
    }
    expect(splitInto([n("a", 60, 0, 3)], 8)).toHaveLength(3); // no zero-length crumbs
  });
  it("a knife stroke cuts the rows it crosses on the slant, a tap only the note under it", () => {
    const notes = [n("hi", 62, 0, 192), n("mid", 61, 0, 192), n("low", 60, 0, 192)];
    const row = (x: Note) => 62 - x.pitch;
    const free = (t: number) => t;
    const slant = knifeCuts(notes, { tick: 24, row: 0.5 }, { tick: 120, row: 2.5 }, row, free);
    expect([...slant]).toEqual([["hi", 24], ["mid", 72], ["low", 120]]);
    const back = knifeCuts(notes, { tick: 120, row: 2.5 }, { tick: 24, row: 0.5 }, row, free);
    expect([...back]).toEqual([...slant]);
    const grid = (t: number) => Math.round(t / 48) * 48;
    expect([...knifeCuts(notes, { tick: 100, row: 1.2 }, { tick: 100, row: 1.2 }, row, grid)]).toEqual([["mid", 96]]);
    // a note shorter than the grid is still cut, where the knife is
    expect([...knifeCuts([n("s", 60, 0, 20)], { tick: 9, row: 2.5 }, { tick: 9, row: 2.5 }, row, grid)]).toEqual([["s", 9]]);
    expect(knifeCuts(notes, { tick: 500, row: 0 }, { tick: 500, row: 3 }, row, free).size).toBe(0);
  });
});

describe("timing", () => {
  it("quantizes by strength: half way is half way", () => {
    expect(quantize([n("a", 60, 30, 50)], { grid: 24, strength: 1 })).toEqual([n("a", 60, 24, 50)]);
    expect(quantize([n("a", 60, 30, 50)], { grid: 24, strength: 0.5 })[0]!.startTick).toBe(27);
    expect(quantize([n("a", 60, 30, 50)], { grid: 24, strength: 0 })[0]!.startTick).toBe(30);
  });
  it("swings only every second grid line, and a swung part stays put when quantized again", () => {
    const run = [0, 24, 48, 72].map((t, i) => n(`r${i}`, 60, t, 24));
    const swung = quantize(run, { grid: 24, strength: 1, swing: 0.5 });
    expect(swung.map((x) => x.startTick)).toEqual([0, 30, 48, 78]);
    expect(quantize(swung, { grid: 24, strength: 1, swing: 0.5 }).map((x) => x.startTick)).toEqual([0, 30, 48, 78]);
    expect(quantize(swung, { grid: 24, strength: 1 }).map((x) => x.startTick)).toEqual([0, 24, 48, 72]);
    expect(nearestGrid(35, 24, 1)).toBe(36);
  });
  it("ends too: lengths land on the grid and never vanish; ends only leaves starts", () => {
    expect(span(quantize([n("a", 60, 3, 40)], { grid: 24, strength: 1, what: "both" }))).toEqual([[0, 48]]);
    expect(span(quantize([n("a", 60, 25, 5)], { grid: 24, strength: 1, what: "both" }))).toEqual([[24, 5]]);
    expect(span(quantize([n("a", 60, 3, 40)], { grid: 24, strength: 1, what: "ends" }))).toEqual([[3, 45]]);
    expect(quantize([n("a", 60, 20, 20)], { grid: 32, strength: 1 })[0]!.startTick).toBe(32); // triplets
  });
  it("legato reaches the next start and keeps chords and the last note", () => {
    const out = legato([n("a", 60, 0, 10), n("b", 64, 0, 200), n("c", 62, 96, 20)]);
    expect(span(out)).toEqual([[0, 96], [0, 96], [96, 20]]);
  });
  it("tightens a strum back together without moving the ends", () => {
    const loose = strum([n("a", 60), n("b", 64), n("c", 67)], 10, "down");
    expect(loose.find((x) => x.id === "c")!.startTick).toBe(0); // down = highest first
    expect(span(tightenStrum(loose, 1))).toEqual([[0, 96], [0, 96], [0, 96]]);
    expect(Math.max(...tightenStrum(loose, 0.5).map((x) => x.startTick))).toBe(10);
  });
  it("double and half speed keep the first note in place and undo each other", () => {
    const tune = [n("a", 60, 96, 48), n("b", 62, 192, 96)];
    expect(span(timeScale(tune, 0.5))).toEqual([[96, 24], [144, 48]]);
    expect(span(timeScale(timeScale(tune, 0.5), 2))).toEqual(span(tune));
    expect(span(timeScale(tune, 2, 0))).toEqual([[192, 96], [384, 192]]);
    expect(timeScale([n("a", 60, 0, 1)], 0.5)[0]!.lengthTicks).toBe(1);
  });
  it("humanize stays in bounds and repeats with the same seed", () => {
    const many = Array.from({ length: 200 }, (_, i) => n(`h${i}`, 60, i * 24, 24, 0.5));
    const a = humanize(many, { ticks: 6, velocity: 0.1 }, seeded(4));
    expect(a).toEqual(humanize(many, { ticks: 6, velocity: 0.1 }, seeded(4)));
    expect(a).not.toEqual(humanize(many, { ticks: 6, velocity: 0.1 }, seeded(5)));
    expect(a.every((x, i) => x.startTick >= 0 && Math.abs(x.startTick - i * 24) <= 6 && Math.abs(x.velocity - 0.5) <= 0.1)).toBe(true);
    expect(new Set(a.map((x, i) => x.startTick - i * 24)).size).toBeGreaterThan(8);
  });
});

describe("range, thinning, rhythm", () => {
  it("folds into a range by octaves", () => {
    expect(limitRange([n("a", 36), n("b", 90), n("c", 65)], 60, 72).map((x) => x.pitch)).toEqual([60, 66, 65]);
    expect(limitRange([n("a", 61), n("b", 58)], 72, 60).every((x) => x.pitch >= 60 && x.pitch <= 72)).toBe(true);
    for (let p = 0; p < 128; p++) { const q = limitRange([n("a", p)], 60, 64)[0]!.pitch; expect(q >= 60 && q <= 64).toBe(true); }
  });
  it("thins from the weakest beats, whole chords at a time, never the first hit", () => {
    const run = Array.from({ length: 16 }, (_, i) => n(`s${i}`, 60, i * 24, 20));
    expect(thinOut(run, 0.5).map((x) => x.startTick)).toEqual([0, 48, 96, 144, 192, 240, 288, 336]);
    expect(thinOut(run, 0.75).map((x) => x.startTick)).toEqual([0, 96, 192, 288]);
    expect(thinOut(run, 1)).toHaveLength(1);
    expect(thinOut(run, 0)).toHaveLength(16);
    expect(thinOut([n("a", 60), n("b", 64), n("c", 60, 24, 20), n("d", 64, 24, 20)], 0.5).map((x) => x.id)).toEqual(["a", "b"]);
    expect(thinOut([], 1)).toEqual([]);
  });
  it("chops a held chord to a rhythm inside its own length", () => {
    const pad = [n("a", 60, 0, 384), n("b", 64, 0, 384)];
    const out = chopToRhythm(pad, "tresillo");
    expect(out.filter((x) => x.pitch === 60).map((x) => x.startTick / 24)).toEqual([0, 3, 6, 8, 11, 14]);
    expect(Math.max(...out.map((x) => x.startTick + x.lengthTicks))).toBe(384);
    expect(new Set(out.map((x) => x.id)).size).toBe(12);
    for (const r of CHOP_RHYTHMS) {
      const one = chopToRhythm([n("a", 60, 400, 900)], r.id).sort((p, q) => p.startTick - q.startTick);
      expect(one.every((x, i) => x.startTick >= 400 && x.startTick + x.lengthTicks <= (one[i + 1]?.startTick ?? 1300)), r.id).toBe(true);
    }
    expect(chopToRhythm([n("a", 60, 25, 10)], "quarters")).toEqual([n("a", 60, 25, 10)]); // no hit falls inside
  });
  it("mutes a mixed selection first, then brings it back", () => {
    const a = toggleMuted([n("a", 60), { ...n("b", 62), muted: true }, n("c", 64)], new Set(["a", "b"]));
    expect(a.map((x) => !!x.muted)).toEqual([true, true, false]);
    expect(toggleMuted(a, new Set(["a", "b"])).map((x) => !!x.muted)).toEqual([false, false, false]);
  });
});

describe("velocity and lanes", () => {
  it("compresses towards the average and widens with a negative amount", () => {
    const v = (x: Note[]) => x.map((a) => +a.velocity.toFixed(3));
    const pair = [n("a", 60, 0, 9, 0.4), n("b", 60, 9, 9, 0.8)];
    expect(v(compressVelocity(pair, 1))).toEqual([0.6, 0.6]);
    expect(v(compressVelocity(pair, 0.5))).toEqual([0.5, 0.7]);
    expect(v(compressVelocity(pair, -0.5))).toEqual([0.3, 0.9]);
    expect(randomizeVelocity(pair, 0.5, seeded(1)).every((x) => x.velocity >= 0.05 && x.velocity <= 1)).toBe(true);
  });
  it("maps height to value: pan clicks to the middle, chance reaches 0 and 1, velocity never silent", () => {
    expect(laneFromHeight(0.51, "pan")).toBe(0);
    expect(laneFromHeight(0, "pan")).toBe(-1);
    expect(laneFromHeight(0, "chance")).toBe(0);
    expect(laneFromHeight(0.99, "chance")).toBe(1);
    expect(laneFromHeight(-1, "velocity")).toBe(0.05);
  });
  const row = [0, 96, 192, 288].map((t, i) => n(`l${i}`, 60, t, 48, 0.5));
  it("a line sets each column it passes; a tap sets the nearest one", () => {
    const all = new Set(row.map((x) => x.id));
    const line = laneStroke(row, "velocity", { tick: 288, h: 1 }, { tick: 0, h: 0.4 }, all, 20);
    expect(line.map((x) => +x.velocity.toFixed(2))).toEqual([0.4, 0.6, 0.8, 1]);
    const tap = laneStroke(row, "chance", { tick: 100, h: 0.25 }, { tick: 100, h: 0.25 }, all, 20);
    expect(tap.map((x) => x.probability)).toEqual([1, 0.25, 1, 1]);
    expect(laneStroke(row, "velocity", { tick: 140, h: 1 }, { tick: 140, h: 1 }, all, 20)).toEqual(row);
  });
  it("a stacked chord moves together; starting on a selected column changes only the selection", () => {
    const stack = [...row, n("top", 67, 96, 48, 0.5)];
    const free = laneScope(stack, new Set(), 96, 20);
    expect(laneStroke(stack, "velocity", { tick: 96, h: 0.9 }, { tick: 96, h: 0.9 }, free, 20).filter((x) => x.velocity === 0.9).map((x) => x.id)).toEqual(["l1", "top"]);
    const picked = laneScope(stack, new Set(["top"]), 96, 20);
    expect([...picked]).toEqual(["top"]);
    expect(laneScope(stack, new Set(["top"]), 192, 20).size).toBe(5); // began away from the selection: everything
    expect(columnAt([], 0, 10)).toEqual([]);
  });
  it("scales a selection and keeps its shape", () => {
    const two = [n("a", 60, 0, 9, 0.2), n("b", 60, 9, 9, 0.4), n("c", 60, 18, 9, 0.4)];
    expect(scaleLane(two, "velocity", 2, new Set(["a", "b"])).map((x) => x.velocity)).toEqual([0.4, 0.8, 0.4]);
    expect(scaleLane([{ ...two[0]!, pan: -0.8 }], "pan", 2, new Set(["a"]))[0]!.pan).toBe(-1);
  });
});
