/** Piano-roll edits: cut, glue, quantize, humanize, thin and friends. Pure: notes in, new notes out, input never touched. */
import type { Note } from "./project";
import { newId } from "./project";
import { clamp } from "./time";
import { chordGroups } from "./harmony";

const end = (n: Note) => n.startTick + n.lengthTicks;
const byStart = (a: Note, b: Note) => a.startTick - b.startTick || a.pitch - b.pitch;
const vel = (v: number) => clamp(v, 0.05, 1);

/** A repeatable random source, so a preview keeps still while you move a slider. */
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Join notes of the same pitch that touch or overlap. A gap of `slack` ticks or less still counts as touching. */
export function glue(notes: Note[], slack = 1): Note[] {
  const open = new Map<string, Note>();
  const out: Note[] = [];
  for (const n of [...notes].sort(byStart)) {
    const key = `${n.pitch}|${!!n.muted}|${!!n.slide}`;
    const cur = open.get(key);
    if (cur && n.startTick <= end(cur) + slack) cur.lengthTicks = Math.max(end(cur), end(n)) - cur.startTick;
    else { const c = { ...n }; open.set(key, c); out.push(c); }
  }
  return out;
}

/** Cut one note at these ticks. Cuts on or outside its edges, or leaving a sliver under a tick (a song can't hold one), do nothing; the first piece keeps the note's id. */
export function cutNote(note: Note, ticks: number[]): Note[] {
  const at = [...new Set(ticks.map(Math.round))].filter((t) => t - note.startTick >= 1 && end(note) - t >= 1).sort((a, b) => a - b);
  const edges = [note.startTick, ...at, end(note)];
  return edges.slice(0, -1).map((t, i) => ({ ...note, id: i ? newId("n") : note.id, startTick: t, lengthTicks: edges[i + 1]! - t }));
}
export const splitAt = (notes: Note[], tick: number): Note[] => notes.flatMap((n) => cutNote(n, [tick]));
/** Cut every note into `parts` equal pieces (fewer when the note is too short). */
export const splitInto = (notes: Note[], parts: number): Note[] =>
  notes.flatMap((n) => cutNote(n, Array.from({ length: Math.max(1, Math.round(parts)) - 1 }, (_, i) => n.startTick + ((i + 1) * n.lengthTicks) / Math.round(parts))));

/** Where a knife stroke cuts: the stroke goes from (tick, row) to (tick, row); rows count down the screen, `rowOf` places a note. */
export function knifeCuts(notes: Note[], a: { tick: number; row: number }, b: { tick: number; row: number }, rowOf: (n: Note) => number, snap: (t: number) => number): Map<string, number> {
  const cuts = new Map<string, number>();
  const [top, bot] = a.row <= b.row ? [a, b] : [b, a];
  for (const n of notes) {
    const row = rowOf(n) + 0.5;
    if (row < Math.floor(top.row) || row > Math.floor(bot.row) + 1) continue;
    const f = bot.row - top.row < 0.01 ? 0 : clamp((row - top.row) / (bot.row - top.row), 0, 1);
    const line = top.tick + (bot.tick - top.tick) * f;
    if (line <= n.startTick || line >= end(n)) continue;
    let t = Math.round(snap(line));
    if (t <= n.startTick || t >= end(n)) t = Math.round(line); // the nearest grid line is outside the note: cut right where the knife is
    if (t > n.startTick && t < end(n)) cuts.set(n.id, t);
  }
  return cuts;
}

export interface QuantizeOptions {
  /** grid in ticks (24 = 1/16, 32 = 1/8 triplet) */
  grid: number;
  /** 0 = leave alone, 1 = right on the grid */
  strength: number;
  /** 0 = straight, 1 = every second grid line half a grid late (0.67 = triplet feel) */
  swing?: number;
  what?: "starts" | "ends" | "both";
}
/** Nearest line of a grid whose every second line is late by swing. */
export function nearestGrid(tick: number, grid: number, swing = 0): number {
  const i = Math.floor(tick / grid);
  let best = 0, dist = Infinity;
  for (let k = Math.max(0, i - 1); k <= i + 1; k++) {
    const at = k * grid + (k % 2 ? (swing * grid) / 2 : 0);
    if (Math.abs(at - tick) < dist) { dist = Math.abs(at - tick); best = at; }
  }
  return best;
}
export function quantize(notes: Note[], o: QuantizeOptions): Note[] {
  const what = o.what ?? "starts";
  const grid = Math.max(1, o.grid);
  const pull = (t: number) => t + (nearestGrid(t, grid, o.swing) - t) * clamp(o.strength, 0, 1);
  return notes.map((n) => {
    const startTick = what === "ends" ? n.startTick : Math.max(0, Math.round(pull(n.startTick)));
    if (what === "starts") return { ...n, startTick };
    const stop = Math.round(pull(end(n)));
    // a short note whose end lands on its own start keeps one grid of length (or its own, when that is shorter)
    return { ...n, startTick, lengthTicks: stop > startTick ? stop - startTick : Math.max(1, Math.min(n.lengthTicks, grid)) };
  });
}

/** Stretch each note to the start of the next one (chords stay together; the last keeps its length). */
export function legato(notes: Note[]): Note[] {
  const starts = [...new Set(notes.map((n) => n.startTick))].sort((a, b) => a - b);
  const next = new Map(starts.map((t, i) => [t, starts[i + 1]]));
  return notes.map((n) => {
    const to = next.get(n.startTick);
    return to === undefined ? { ...n } : { ...n, lengthTicks: Math.max(1, to - n.startTick) };
  });
}

/** Pull a strum back towards one hit: 1 = all together, 0 = as it was. Only starts move; ends stay. */
export function tightenStrum(notes: Note[], amount = 0.5): Note[] {
  const to = new Map<string, number>();
  for (const g of chordGroups(notes)) {
    const first = Math.min(...g.map((n) => n.startTick));
    for (const n of g) to.set(n.id, Math.round(n.startTick + (first - n.startTick) * clamp(amount, 0, 1)));
  }
  return notes.map((n) => ({ ...n, startTick: to.get(n.id)!, lengthTicks: Math.max(1, end(n) - to.get(n.id)!) }));
}

/** Double speed = factor 0.5, half speed = factor 2, measured from `origin` (default: the first note). */
export function timeScale(notes: Note[], factor: number, origin?: number): Note[] {
  if (!notes.length) return [];
  const o = origin ?? Math.min(...notes.map((n) => n.startTick));
  return notes.map((n) => ({ ...n, startTick: Math.max(0, Math.round(o + (n.startTick - o) * factor)), lengthTicks: Math.max(1, Math.round(n.lengthTicks * factor)) }));
}

/** Bring every note between two pitches by whole octaves; a range under an octave takes the closest edge when no octave fits. */
export function limitRange(notes: Note[], low: number, high: number): Note[] {
  const [lo, hi] = low <= high ? [low, high] : [high, low];
  return notes.map((n) => {
    let p = n.pitch;
    while (p < lo) p += 12;
    while (p > hi) p -= 12;
    if (p < lo) p = Math.abs(p - lo) <= Math.abs(p + 12 - hi) ? lo : hi;
    return { ...n, pitch: p };
  });
}

/** How strong a moment is in the bar: downbeat 5, beats 4 or 3, eighths 2, sixteenths 1, the rest 0. */
function weight(tick: number, bar: number): number {
  const t = tick % bar;
  const on = (g: number) => Math.min(t % g, g - (t % g)) <= 3;
  return on(bar) ? 5 : on(192) ? 4 : on(96) ? 3 : on(48) ? 2 : on(24) ? 1 : 0;
}
/** Take notes away, weakest moments first (off-beat and quiet), whole chords at a time. The first hit always stays. */
export function thinOut(notes: Note[], amount: number, ticksPerBar = 384): Note[] {
  const groups = chordGroups(notes);
  const drop = Math.min(groups.length - 1, Math.round(groups.length * clamp(amount, 0, 1)));
  if (drop <= 0) return [...notes];
  const loud = (g: Note[]) => Math.max(...g.map((n) => n.velocity));
  const order = groups.slice(1).map((g, i) => ({ g, i, s: weight(g[0]!.startTick, ticksPerBar) * 2 + loud(g) }));
  const gone = new Set(order.sort((a, b) => a.s - b.s || b.i - a.i).slice(0, drop).flatMap((x) => x.g.map((n) => n.id)));
  return notes.filter((n) => !gone.has(n.id));
}

/** Small timing and loudness wobble. Notes struck together move together a little less tightly than a machine would. */
export function humanize(notes: Note[], o: { ticks: number; velocity: number }, rand: () => number = Math.random): Note[] {
  return notes.map((n) => ({
    ...n,
    startTick: Math.max(0, Math.round(n.startTick + (rand() * 2 - 1) * o.ticks)),
    velocity: vel(n.velocity + (rand() * 2 - 1) * o.velocity),
  }));
}

/** Pull loud and quiet towards their average: 0 = as it was, 1 = all the same. Negative = more contrast. */
export function compressVelocity(notes: Note[], amount: number): Note[] {
  if (!notes.length) return [];
  const mean = notes.reduce((s, n) => s + n.velocity, 0) / notes.length;
  return notes.map((n) => ({ ...n, velocity: vel(mean + (n.velocity - mean) * (1 - amount)) }));
}
export const randomizeVelocity = (notes: Note[], amount: number, rand: () => number = Math.random): Note[] =>
  notes.map((n) => ({ ...n, velocity: vel(n.velocity + (rand() * 2 - 1) * amount) }));

/** Rhythms for held chords: hits in 16ths of a 4/4 bar. */
export const CHOP_RHYTHMS: Array<{ id: string; name: string; hits: number[]; /** hit length in 16ths; none = until the next hit */ len?: number }> = [
  { id: "quarters", name: "On every beat", hits: [0, 4, 8, 12], len: 3 },
  { id: "eighths", name: "Straight 8ths", hits: [0, 2, 4, 6, 8, 10, 12, 14], len: 1.5 },
  { id: "offbeat", name: "Offbeats (house)", hits: [2, 6, 10, 14], len: 2 },
  { id: "tresillo", name: "3-3-2 (Latin, trap)", hits: [0, 3, 6, 8, 11, 14] },
  { id: "charleston", name: "Charleston (jazz)", hits: [0, 6], len: 2 },
  { id: "dembow", name: "Dembow (reggaeton)", hits: [0, 3, 4, 7, 8, 11, 12, 15], len: 1 },
  { id: "gate", name: "16th gate (trance)", hits: [0, 2, 3, 4, 6, 7, 8, 10, 11, 12, 14, 15], len: 0.75 },
];
/** Replay each note on the rhythm's hits for as long as it was held. Notes no hit falls into stay as they are. */
export function chopToRhythm(notes: Note[], rhythmId: string): Note[] {
  const r = CHOP_RHYTHMS.find((x) => x.id === rhythmId) ?? CHOP_RHYTHMS[0]!;
  const BAR = 384, SIX = 24;
  return notes.flatMap((n) => {
    const hits: number[] = [];
    for (let bar = Math.floor(n.startTick / BAR); bar * BAR < end(n); bar++) for (const h of r.hits) hits.push(bar * BAR + h * SIX);
    const inside = hits.filter((t) => t >= n.startTick && t < end(n));
    if (!inside.length) return [{ ...n }];
    return inside.map((t, i) => {
      const stop = Math.min(end(n), inside[i + 1] ?? Infinity, r.len ? t + r.len * SIX : Infinity);
      return { ...n, id: i ? newId("n") : n.id, startTick: t, lengthTicks: Math.max(1, Math.round(stop - t)) };
    });
  });
}

/** Flip mute for the notes with these ids: if any of them still sounds, all go quiet; otherwise all come back. */
export function toggleMuted(notes: Note[], ids: Set<string>): Note[] {
  const muted = notes.some((n) => ids.has(n.id) && !n.muted);
  return notes.map((n) => (ids.has(n.id) ? { ...n, muted } : n));
}

// ---------- lanes: velocity, pan, chance ----------
export type Lane = "velocity" | "pan" | "chance";
const FIELD = { velocity: "velocity", pan: "pan", chance: "probability" } as const;
export const laneValue = (n: Note, lane: Lane): number => n[FIELD[lane]];
/** Height in the lane (0 = bottom, 1 = top) ↔ the note's value. Pan clicks into the middle; chance reaches a real 0 and 100%. */
export function laneFromHeight(h: number, lane: Lane): number {
  const v = clamp(h, 0, 1);
  if (lane === "velocity") return vel(v);
  if (lane === "pan") { const p = v * 2 - 1; return Math.abs(p) < 0.06 ? 0 : p; }
  return v < 0.03 ? 0 : v > 0.97 ? 1 : v;
}
export const laneHeight = (n: Note, lane: Lane): number => (lane === "pan" ? (n.pan + 1) / 2 : laneValue(n, lane));
export const setLane = (n: Note, lane: Lane, h: number): Note => ({ ...n, [FIELD[lane]]: laneFromHeight(h, lane) });

/**
 * Which notes a stroke that began at `tick` may change: starting on a selected note's column edits the selection only,
 * starting anywhere else edits everything it passes. Notes stacked in a chord always move together.
 */
export function laneScope(notes: Note[], selected: Set<string>, tick: number, reach: number): Set<string> {
  const near = columnAt(notes, tick, reach);
  const picked = near.some((n) => selected.has(n.id));
  return new Set(notes.filter((n) => !picked || selected.has(n.id)).map((n) => n.id));
}
/** The notes starting at the start time closest to `tick`, within `reach`. */
export function columnAt(notes: Note[], tick: number, reach: number): Note[] {
  let best = Infinity;
  for (const n of notes) if (Math.abs(n.startTick - tick) < Math.abs(best - tick)) best = n.startTick;
  return Math.abs(best - tick) <= reach ? notes.filter((n) => n.startTick === best) : [];
}
/** One piece of a stroke from a to b: every column it passes takes the line's height there; a tap takes the closest column. */
export function laneStroke(notes: Note[], lane: Lane, a: { tick: number; h: number }, b: { tick: number; h: number }, scope: Set<string>, reach: number): Note[] {
  const [l, r] = a.tick <= b.tick ? [a, b] : [b, a];
  const inScope = notes.filter((n) => scope.has(n.id));
  const tap = new Set(columnAt(inScope, b.tick, reach).map((n) => n.id));
  return notes.map((n) => {
    if (!scope.has(n.id)) return n;
    if (n.startTick >= l.tick && n.startTick <= r.tick && r.tick > l.tick) return setLane(n, lane, l.h + ((r.h - l.h) * (n.startTick - l.tick)) / (r.tick - l.tick));
    return tap.has(n.id) ? setLane(n, lane, b.h) : n;
  });
}
/** Raise or lower the selection (all notes when there is none) by one factor, keeping its shape. Pan widens or narrows. */
export function scaleLane(notes: Note[], lane: Lane, factor: number, scope: Set<string>): Note[] {
  const f = Math.max(0, factor);
  return notes.map((n) => {
    if (!scope.has(n.id)) return n;
    const v = laneValue(n, lane) * f;
    return { ...n, [FIELD[lane]]: lane === "velocity" ? vel(v) : clamp(v, lane === "pan" ? -1 : 0, 1) };
  });
}
