/** Piano-roll geometry: which rows exist, what is on screen, zoom and scroll sums. Pure. */
import type { Channel, Note } from "../../../shared/project";
import { clamp, inScale } from "../../../shared/time";

export const KEYS_W = 56;
export const STRIP_H = 24;
export const MIN_ROW = 6, MAX_ROW = 32;
export const MIN_PPT = 0.03, MAX_PPT = 8;

/** Which rows the roll shows: all, only the scale's, or only the ones with notes. */
export type Fold = "all" | "scale" | "used";

/** The pitch of each row, top to bottom. A folded view never hides a note: its row stays even when it is outside the scale. */
export function rowsFor(fold: Fold, notes: Note[], rootPc: number, scale: number[]): number[] {
  const used = new Set(notes.map((n) => n.pitch));
  const lo = Math.min(21, ...used), hi = Math.max(108, ...used);
  const rows: number[] = [];
  for (let p = hi; p >= lo; p--) if (fold === "all" || used.has(p) || (fold === "scale" && inScale(p, rootPc, scale))) rows.push(p);
  return fold === "used" && !used.size ? rowsFor("all", notes, rootPc, scale) : rows;
}

/** Pitch → row number; pitches without a row get the place they would have (used for other parts' ghost notes). */
export function rowIndex(rows: number[]): (pitch: number) => number {
  const at = new Map(rows.map((p, i) => [p, i]));
  return (pitch) => at.get(pitch) ?? -1;
}

export interface View { pxPerTick: number; rowH: number; scrollX: number; scrollY: number; /** size of the note area, without the keys */ w: number; h: number }

/** The notes at least partly on screen. */
export function visibleNotes(notes: Note[], v: View, rowOf: (pitch: number) => number): Note[] {
  const t0 = v.scrollX / v.pxPerTick, t1 = (v.scrollX + v.w) / v.pxPerTick;
  const r0 = Math.floor(v.scrollY / v.rowH), r1 = Math.floor((v.scrollY + v.h) / v.rowH);
  return notes.filter((n) => {
    if (n.startTick > t1 || n.startTick + n.lengthTicks < t0) return false;
    const r = rowOf(n.pitch);
    return r >= 0 && r >= r0 && r <= r1;
  });
}

/** Zoom and scroll that show these notes (with a little air), or the whole pattern when there are none. */
export function fitView(notes: Note[], rowOf: (pitch: number) => number, rowCount: number, patternTicks: number, w: number, h: number, wholePattern: boolean): Omit<View, "w" | "h"> {
  const from = notes.length && !wholePattern ? Math.min(...notes.map((n) => n.startTick)) : 0;
  const to = notes.length && !wholePattern ? Math.max(...notes.map((n) => n.startTick + n.lengthTicks)) : Math.max(patternTicks, ...notes.map((n) => n.startTick + n.lengthTicks));
  const pad = Math.min(24, w * 0.04);
  const pxPerTick = clamp((w - pad * 2) / Math.max(24, to - from), MIN_PPT, MAX_PPT);
  const at = notes.map((n) => rowOf(n.pitch)).filter((r) => r >= 0);
  const top = at.length ? Math.min(...at) : rowOf(60) - 12, bottom = at.length ? Math.max(...at) : rowOf(60) + 12;
  const rowH = clamp(Math.floor(h / (bottom - top + 5)), MIN_ROW, 22);
  const mid = ((top + bottom + 1) / 2) * rowH;
  return { pxPerTick, rowH, scrollX: Math.max(0, from * pxPerTick - pad), scrollY: clamp(mid - h / 2, 0, Math.max(0, rowCount * rowH - h)) };
}

/** Where to scroll so the playhead stays in view: turn the page when it runs off the edge it was moving towards, and leave the view alone if you scrolled away. */
export function followScroll(prevX: number, x: number, scrollX: number, w: number): number | null {
  const seen = (at: number) => at >= scrollX && at <= scrollX + w;
  return seen(prevX) && !seen(x) ? Math.max(0, x - 12) : null;
}

/** Can this channel's sound glide between pitches? One-shot drums and unpitched samples cannot. */
export function canSlide(channel: Channel | undefined): boolean {
  const i = channel?.instrument;
  return !!i && (i.type === "synth" || (i.type === "sampler" && i.params.pitchTrack));
}

/** Drag-painting: which stamps a move from one cell to the next passes over, with the pitch row the hand had there. */
export function paintedCells(from: { cell: number; row: number }, to: { cell: number; row: number }): Array<{ cell: number; row: number }> {
  const n = Math.abs(to.cell - from.cell);
  if (!n) return [to];
  const dir = Math.sign(to.cell - from.cell);
  return Array.from({ length: n }, (_, i) => ({ cell: from.cell + dir * (i + 1), row: Math.round(from.row + ((to.row - from.row) * (i + 1)) / n) }));
}

/** Notes touched by a selection box in ticks and rows. */
export function notesInBox(notes: Note[], rowOf: (pitch: number) => number, a: { tick: number; row: number }, b: { tick: number; row: number }): Note[] {
  const t0 = Math.min(a.tick, b.tick), t1 = Math.max(a.tick, b.tick);
  const r0 = Math.min(a.row, b.row), r1 = Math.max(a.row, b.row);
  return notes.filter((n) => { const r = rowOf(n.pitch); return n.startTick <= t1 && n.startTick + n.lengthTicks >= t0 && r + 1 >= r0 && r <= r1; });
}
