import { describe, it, expect } from "vitest";
import { dragRange, moveRange, resizeRange, isDrag } from "./ruler-loop";

const BEAT = 96, BAR = 384;
describe("ruler loop gestures", () => {
  it("a press that barely moves is a click (seek), a real drag is a drag", () => {
    expect(isDrag(100, 102)).toBe(false);
    expect(isDrag(100, 110)).toBe(true);
    expect(isDrag(100, 90)).toBe(true);
  });
  it("drag right or left gives the same snapped region", () => {
    expect(dragRange(BAR + 10, 3 * BAR - 20, BEAT)).toEqual({ startTick: BAR, endTick: 3 * BAR });
    expect(dragRange(3 * BAR - 20, BAR + 10, BEAT)).toEqual({ startTick: BAR, endTick: 3 * BAR });
  });
  it("a tiny drag still yields a one-grid region (never empty, which would silently disable looping)", () => {
    const r = dragRange(BAR, BAR + 5, BEAT);
    expect(r.endTick - r.startTick).toBe(BEAT);
    const l = dragRange(BAR + 5, BAR, BEAT); // leftward tiny drag extends left
    expect(l).toEqual({ startTick: BAR - BEAT, endTick: BAR });
    expect(dragRange(0, 3, BEAT)).toEqual({ startTick: 0, endTick: BEAT }); // clamped at 0
  });
  it("move keeps the length and stops at 0", () => {
    expect(moveRange({ startTick: BAR, endTick: 3 * BAR }, BAR, BEAT)).toEqual({ startTick: 2 * BAR, endTick: 4 * BAR });
    expect(moveRange({ startTick: BAR, endTick: 3 * BAR }, -5 * BAR, BEAT)).toEqual({ startTick: 0, endTick: 2 * BAR });
  });
  it("resizing an end never inverts or collapses the region", () => {
    const r = { startTick: BAR, endTick: 2 * BAR };
    expect(resizeRange(r, "end", 4 * BAR, BEAT)).toEqual({ startTick: BAR, endTick: 4 * BAR });
    expect(resizeRange(r, "end", 0, BEAT)).toEqual({ startTick: BAR, endTick: BAR + BEAT });
    expect(resizeRange(r, "start", 3 * BAR, BEAT)).toEqual({ startTick: 2 * BAR - BEAT, endTick: 2 * BAR });
    expect(resizeRange(r, "start", 0, BEAT)).toEqual({ startTick: 0, endTick: 2 * BAR });
  });
});
