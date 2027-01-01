/**
 * Feel templates: the push and pull of a part, separate from which notes it plays. Saved from one
 * channel (how hard and how late each 16th lands, swing included) and laid over any other.
 */
import type { Note, Step } from "./project";
import { TICKS_PER_STEP, swungTick } from "./time";

export interface Feel {
  id: string;
  name: string;
  /** the template repeats every this many steps */
  length: number;
  /** per step of the cycle: ticks late (+) or early (−), swing already counted in */
  timing: number[];
  /** per step: loudness against the part's average; 1 = average, null = the source had no hit there */
  accent: Array<number | null>;
  tip?: string;
}

const HALF = TICKS_PER_STEP / 2;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const swingTicks = (index: number, swing: number) => (index % 2 === 1 ? swing * HALF : 0);

/** Read the feel off a channel. Null when it has no hits to learn from. */
export function feelFromSteps(steps: readonly Step[], lengthSteps: number, swing: number, name: string, id: string): Feel | null {
  const hits = steps.filter((s) => s.index < lengthSteps);
  if (!hits.length) return null;
  const length = lengthSteps % 16 === 0 ? 16 : lengthSteps;
  const mean = hits.reduce((a, s) => a + s.velocity, 0) / hits.length || 1;
  const at = (i: number) => hits.filter((s) => s.index % length === i);
  const timing: number[] = [], accent: Array<number | null> = [];
  // a 16th the source never plays borrows the lateness of the ones that share its place in the beat
  const likeIt = (i: number) => { const near = hits.filter((s) => s.index % 4 === i % 4); return near.length ? near : hits.filter((s) => s.index % 2 === i % 2); };
  const avg = (list: readonly Step[], f: (s: Step) => number) => (list.length ? list.reduce((a, s) => a + f(s), 0) / list.length : 0);
  for (let i = 0; i < length; i++) {
    const here = at(i);
    timing.push(Math.round((avg(here.length ? here : likeIt(i), (s) => s.micro) + swingTicks(i, swing)) * 10) / 10);
    accent.push(here.length ? Math.round((avg(here, (s) => s.velocity) / mean) * 100) / 100 : null);
  }
  return { id, name, length, timing, accent };
}

/** Lay a feel over steps. `patternSwing` is what the pattern already adds, so nothing swings twice. */
export function applyFeel(steps: readonly Step[], feel: Feel, patternSwing: number, amount = 1): Step[] {
  const mean = steps.reduce((a, s) => a + s.velocity, 0) / Math.max(1, steps.length);
  return steps.map((s) => {
    const i = s.index % feel.length;
    const micro = (feel.timing[i] ?? 0) - swingTicks(s.index, patternSwing);
    const accent = feel.accent[i];
    const velocity = accent == null ? s.velocity : mean * accent;
    return {
      ...s,
      micro: Math.round(clamp(s.micro + (micro - s.micro) * amount, -HALF, HALF)),
      velocity: Math.round(clamp(s.velocity + (velocity - s.velocity) * amount, 0.05, 1) * 100) / 100,
    };
  });
}

/**
 * The start to store so the engine (which swings a note by the 16th it starts in) plays it at `heard`.
 * Just after an off-16th begins nothing plays exactly there; the nearest moment that does is used.
 */
export function unswung(heard: number, swing: number): number {
  const at = (t: number) => Math.abs(swungTick(t, swing) - heard);
  const step = Math.floor(heard / TICKS_PER_STEP) * TICKS_PER_STEP;
  return [heard, heard - swing * HALF, step - 1, step].map((t) => Math.max(0, Math.round(t))).reduce((a, b) => (at(b) < at(a) ? b : a));
}

/**
 * The same for piano-roll notes: each is heard on its 16th plus the feel's lateness. Triplet notes stay put.
 * ponytail: "triplet" = a length on the triplet grid but not the straight one; a feel never changes lengths, so
 * notes it moved earlier are still recognised as 16ths and can be moved again (or straightened).
 */
export function applyFeelToNotes(notes: readonly Note[], feel: Feel, patternSwing: number, amount = 1): Note[] {
  return notes.map((n) => {
    if (n.lengthTicks % (TICKS_PER_STEP * 2 / 3) === 0 && n.lengthTicks % HALF !== 0) return n;
    const heard = swungTick(n.startTick, patternSwing);
    const index = Math.round(heard / TICKS_PER_STEP);
    const want = index * TICKS_PER_STEP + (feel.timing[index % feel.length] ?? 0);
    return { ...n, startTick: unswung(heard + (want - heard) * amount, patternSwing) };
  });
}

/** MPC-style swing: the off 16th sits at `pct` % of the way through each pair (50 = straight). */
const mpc = (pct: number) => ((pct - 50) / 100) * 2 * TICKS_PER_STEP;
const cycle = (f: (i: number) => number) => Array.from({ length: 16 }, (_, i) => Math.round(f(i) * 10) / 10);
const flat: null[] = Array.from({ length: 16 }, () => null);
const off = (late: number) => cycle((i) => (i % 2 ? late : 0));

export const FACTORY_FEELS: Feel[] = [
  { id: "straight", name: "Straight", length: 16, timing: cycle(() => 0), accent: flat, tip: "Back on the grid, accents kept" },
  { id: "mpc-54", name: "MPC swing 54%", length: 16, timing: off(mpc(54)), accent: flat, tip: "A hint of bounce: house, pop" },
  { id: "mpc-58", name: "MPC swing 58%", length: 16, timing: off(mpc(58)), accent: flat, tip: "Classic boom bap" },
  { id: "mpc-62", name: "MPC swing 62%", length: 16, timing: off(mpc(62)), accent: flat, tip: "Heavy golden-era swing" },
  { id: "mpc-66", name: "Triplet shuffle 66%", length: 16, timing: off(mpc(66)), accent: flat, tip: "Full shuffle: garage, blues" },
  { id: "drunk", name: "Drunk drummer", length: 16, timing: cycle((i) => [0, 5, -2, 7, 3, 4, -3, 6, 1, 6, -2, 8, 4, 3, -1, 5][i]!), accent: flat, tip: "Loose and human, late-90s soul" },
  { id: "laid-back", name: "Laid-back backbeat", length: 16, timing: cycle((i) => (i === 4 || i === 12 ? 5 : i % 2 ? 3 : 0)), accent: flat, tip: "Snare drags behind: R&B, lo-fi" },
  { id: "pushed", name: "Pushed", length: 16, timing: cycle((i) => (i % 4 === 0 ? 0 : -3)), accent: flat, tip: "Leans forward: punk, drum & bass" },
  { id: "hat-accents", name: "Hat accents", length: 16, timing: cycle(() => 0), accent: Array.from({ length: 16 }, (_, i) => [1.2, 0.7, 1, 0.75][i % 4]!), tip: "Loud-soft pulse for flat hi-hats" },
  { id: "samba", name: "Samba push", length: 16, timing: cycle((i) => [0, 2, 4, -2][i % 4]!), accent: Array.from({ length: 16 }, (_, i) => [1.15, 0.7, 0.8, 1.1][i % 4]!), tip: "Uneven 16ths: samba, funk carioca" },
];
