import { describe, expect, it } from "vitest";
import { canSlide, fitView, followScroll, notesInBox, paintedCells, rowIndex, rowsFor, visibleNotes } from "./geometry";
import { SCALES } from "../../../shared/time";
import type { Channel, Note } from "../../../shared/project";

const n = (id: string, pitch: number, startTick = 0, lengthTicks = 24): Note => ({ id, pitch, startTick, lengthTicks, velocity: 0.8, pan: 0, probability: 1 });
const all = rowsFor("all", [], 0, SCALES.major!);

describe("rows", () => {
  it("shows the whole piano, and more when notes go past it", () => {
    expect([all[0], all[all.length - 1], all.length]).toEqual([108, 21, 88]);
    expect(rowsFor("all", [n("a", 5), n("b", 120)], 0, SCALES.major!)).toHaveLength(116);
  });
  it("folds to the scale but keeps the row of a note outside it", () => {
    const r = rowsFor("scale", [n("a", 61)], 0, SCALES.major!);
    expect(r.filter((p) => p >= 60 && p < 72)).toEqual([71, 69, 67, 65, 64, 62, 61, 60]);
    expect(rowsFor("used", [n("a", 61), n("b", 70), n("c", 61)], 0, SCALES.major!)).toEqual([70, 61]);
    expect(rowsFor("used", [], 0, SCALES.major!)).toHaveLength(88);
    expect(rowIndex(r)(63)).toBe(-1);
  });
});

describe("what gets drawn", () => {
  it("only the notes on screen, out of thousands", () => {
    const many = Array.from({ length: 4000 }, (_, i) => n(`${i}`, 40 + (i % 48), (i % 1000) * 24));
    const v = { pxPerTick: 1, rowH: 14, scrollX: 4800, scrollY: 14 * 30, w: 800, h: 400 };
    const seen = visibleNotes(many, v, rowIndex(all));
    expect(seen.length).toBeGreaterThan(20);
    expect(seen.length).toBeLessThan(150);
    expect(seen.every((x) => x.startTick + 24 >= 4800 && x.startTick <= 5600)).toBe(true);
  });
  it("a long note that began off screen still shows", () => {
    expect(visibleNotes([n("a", 108, 0, 9999)], { pxPerTick: 1, rowH: 14, scrollX: 5000, scrollY: 0, w: 100, h: 100 }, rowIndex(all))).toHaveLength(1);
  });
});

describe("zoom and scroll", () => {
  it("fits the whole pattern across, and the used rows down", () => {
    const notes = [n("a", 60, 0), n("b", 84, 1500)];
    const v = fitView(notes, rowIndex(all), all.length, 1536, 1000, 500, true);
    expect(v.scrollX).toBe(0);
    expect(1536 * v.pxPerTick).toBeLessThanOrEqual(1000);
    expect(1536 * v.pxPerTick).toBeGreaterThan(900);
    for (const x of notes) { const y = rowIndex(all)(x.pitch) * v.rowH - v.scrollY; expect(y >= 0 && y + v.rowH <= 500).toBe(true); }
  });
  it("fits a selection tightly, and an empty pattern around middle C", () => {
    const v = fitView([n("a", 60, 960, 96)], rowIndex(all), all.length, 6144, 1000, 400, false);
    expect(v.scrollX / v.pxPerTick).toBeGreaterThan(900);
    expect(visibleNotes([n("a", 60, 960, 96)], { ...v, w: 1000, h: 400 }, rowIndex(all))).toHaveLength(1);
    const e = fitView([], rowIndex(all), all.length, 384, 1000, 400, true);
    const y = rowIndex(all)(60) * e.rowH - e.scrollY;
    expect(y > 100 && y < 300).toBe(true);
    expect(fitView([], rowIndex(all), all.length, 6144, 300, 400, true).pxPerTick * 6144).toBeLessThanOrEqual(300);
  });
  it("turns the page with the playhead, and lets you look elsewhere", () => {
    expect(followScroll(795, 805, 0, 800)).toBe(793);
    expect(followScroll(400, 410, 0, 800)).toBeNull();
    expect(followScroll(1500, 0, 1000, 800)).toBe(0); // the loop came round
    expect(followScroll(100, 110, 2000, 800)).toBeNull(); // you scrolled away on purpose
  });
});

describe("drag helpers", () => {
  it("a fast paint stroke skips no cell, in either direction", () => {
    expect(paintedCells({ cell: 1, row: 4 }, { cell: 4, row: 7 })).toEqual([{ cell: 2, row: 5 }, { cell: 3, row: 6 }, { cell: 4, row: 7 }]);
    expect(paintedCells({ cell: 3, row: 2 }, { cell: 1, row: 2 }).map((c) => c.cell)).toEqual([2, 1]);
    expect(paintedCells({ cell: 3, row: 2 }, { cell: 3, row: 5 })).toEqual([{ cell: 3, row: 5 }]);
  });
  it("a box selects what it touches, drawn from any corner", () => {
    const row = rowIndex([62, 61, 60]);
    const notes = [n("a", 62, 0), n("b", 61, 48), n("c", 60, 96)];
    expect(notesInBox(notes, row, { tick: 60, row: 1.9 }, { tick: 10, row: 0.5 }).map((x) => x.id)).toEqual(["a", "b"]);
  });
  it("slides are for pitched sounds", () => {
    const ch = (instrument: unknown) => ({ instrument }) as Channel;
    expect(canSlide(ch({ type: "synth", synthId: "bass808" }))).toBe(true);
    expect(canSlide(ch({ type: "drum-sound" }))).toBe(false);
    expect(canSlide(ch({ type: "drum-kit" }))).toBe(false);
    expect(canSlide(ch({ type: "sampler", params: { pitchTrack: false } }))).toBe(false);
    expect(canSlide(undefined)).toBe(false);
  });
});
