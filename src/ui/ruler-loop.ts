/**
 * Loop-region gestures on the Song page ruler, as pure functions (see ruler-loop.test.ts):
 *  - drag across the ruler        → a new loop region over the dragged span (snapped, never empty)
 *  - drag the loop strip's body   → move the region
 *  - drag a loop strip's end      → resize from that end (the other end stays put)
 *  - a press that doesn't move    → a plain click (seek), so clicking still works as before
 */
export interface LoopRange { startTick: number; endTick: number }

/** pixels a press must travel before it counts as a drag instead of a click */
export const DRAG_SLOP_PX = 4;

export function isDrag(downX: number, x: number): boolean {
  return Math.abs(x - downX) >= DRAG_SLOP_PX;
}

const snapTo = (t: number, grid: number) => (grid > 1 ? Math.round(t / grid) * grid : Math.round(t));

/** Region spanned by a ruler drag between two ticks, in either direction; at least one grid unit long. */
export function dragRange(fromTick: number, toTick: number, grid: number): LoopRange {
  const g = Math.max(1, grid);
  let a = Math.max(0, snapTo(Math.min(fromTick, toTick), g));
  let b = Math.max(0, snapTo(Math.max(fromTick, toTick), g));
  if (b - a < g) { if (toTick < fromTick) a = Math.max(0, b - g); b = a + g; }
  return { startTick: a, endTick: b };
}

/** Move a region by a tick delta, keeping its length and never before 0. */
export function moveRange(r: LoopRange, delta: number, grid: number): LoopRange {
  const len = r.endTick - r.startTick;
  const start = Math.max(0, snapTo(r.startTick + delta, Math.max(1, grid)));
  return { startTick: start, endTick: start + len };
}

/** Drag one end of a region to a tick; the region never inverts or collapses below one grid unit. */
export function resizeRange(r: LoopRange, edge: "start" | "end", tick: number, grid: number): LoopRange {
  const g = Math.max(1, grid);
  const t = Math.max(0, snapTo(tick, g));
  return edge === "start"
    ? { startTick: Math.min(t, r.endTick - g), endTick: r.endTick }
    : { startTick: r.startTick, endTick: Math.max(t, r.startTick + g) };
}
