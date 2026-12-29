/**
 * Pure step-pattern generators for the Channel Rack. Separate from React so they can be
 * unit-tested and reused by AI edit commands.
 */
import type { Step } from "./project";
import { clamp } from "./time";

const mkStep = (index: number, velocity = 0.85, probability = 1, micro = 0): Step => ({ index, velocity, probability, micro });

/** Deterministic PRNG so generated patterns are reproducible from a seed. */
function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 0xffffffff;
  };
}

/** Dense burst over the final `fillSteps` of the pattern (classic end-of-bar fill). */
export function fillEnding(lengthSteps: number, fillSteps = 4, density = 0.8, seed = 1): Step[] {
  const r = rng(seed);
  const start = Math.max(0, lengthSteps - fillSteps);
  const out: Step[] = [];
  for (let i = start; i < lengthSteps; i++) {
    if (r() < density) out.push(mkStep(i, clamp(0.6 + r() * 0.4, 0.2, 1)));
  }
  return out;
}

/** Quiet off-grid hits between existing steps — adds groove without changing the pattern. */
export function ghostNotes(existing: Step[], lengthSteps: number, amount = 0.3, seed = 7): Step[] {
  const r = rng(seed);
  const taken = new Set(existing.map((s) => s.index));
  const out = [...existing];
  for (let i = 0; i < lengthSteps; i++) {
    if (taken.has(i)) continue;
    if (i % 4 === 0) continue; // keep downbeats clear
    if (r() < amount) out.push(mkStep(i, clamp(0.15 + r() * 0.2, 0.05, 0.45), 0.85, Math.round((r() - 0.5) * 6)));
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Rotate a pattern in time, wrapping around the pattern length (step-shift). */
export function shiftSteps(steps: Step[], by: number, lengthSteps: number): Step[] {
  if (lengthSteps <= 0) return [];
  return steps
    .map((s) => ({ ...s, index: (((s.index + by) % lengthSteps) + lengthSteps) % lengthSteps }))
    .sort((a, b) => a.index - b.index);
}

/** Every Nth step, offset — polyrhythm against the main grid (e.g. 3-against-4). */
export function polyrhythm(lengthSteps: number, everyN: number, offset = 0, velocity = 0.8): Step[] {
  const n = Math.max(1, Math.round(everyN));
  const out: Step[] = [];
  for (let i = offset % n; i < lengthSteps; i += n) if (i >= 0) out.push(mkStep(i, velocity));
  return out;
}

/** Accent a repeating subdivision (e.g. boost every 4th step) without adding steps. */
export function accentEvery(steps: Step[], everyN: number, boost = 0.2, offset = 0): Step[] {
  const n = Math.max(1, Math.round(everyN));
  return steps.map((s) =>
    (s.index - offset) % n === 0 ? { ...s, velocity: clamp(s.velocity + boost, 0.05, 1) } : s,
  );
}

/** Thin a busy pattern by removing a fraction of its non-downbeat steps. */
export function thin(steps: Step[], fraction = 0.4, seed = 11): Step[] {
  const r = rng(seed);
  return steps.filter((s) => s.index % 4 === 0 || r() > fraction);
}

/** Mirror the pattern in time within its own length (palindrome / reverse). */
export function reverseSteps(steps: Step[], lengthSteps: number): Step[] {
  return steps
    .map((s) => ({ ...s, index: clamp(lengthSteps - 1 - s.index, 0, lengthSteps - 1) }))
    .sort((a, b) => a.index - b.index);
}

/** Roll: make one step play `count` even hits inside its slot. Steps can hold 1-8. */
export function ratchet(steps: Step[], index: number, count = 3): Step[] {
  if (count < 2) return steps;
  return patchSteps(steps, index, index, { ratchet: Math.min(8, Math.round(count)) });
}

// ── editing a range of steps (both ends included) ────────────────────────────────────────────
export type StepPatch = Partial<Omit<Step, "index" | "every">> & { every?: Step["every"] | null };

/** Drop the optional fields that say nothing, so an edited-and-reset step is the same as a fresh one. */
function tidy(s: Step): Step {
  const out = { ...s };
  if (!out.ratchet || out.ratchet < 2) delete out.ratchet;
  if (!out.pitch) delete out.pitch;
  if (!out.pan) delete out.pan;
  if (!out.every) delete out.every;
  return out;
}

const inRange = (s: Step, from: number, to: number) => s.index >= from && s.index <= to;

/** Change every step in the range. A recorded roll keeps several hits on one step: timing moves them
 *  together, and setting a roll replaces them with one step that rolls. */
export function patchSteps(steps: Step[], from: number, to: number, patch: StepPatch): Step[] {
  const first = new Map<number, Step>();
  for (const s of steps) if (!first.has(s.index)) first.set(s.index, s);
  return steps
    .filter((s) => patch.ratchet === undefined || !inRange(s, from, to) || first.get(s.index) === s)
    .map((s) => {
      if (!inRange(s, from, to)) return s;
      const micro = patch.micro === undefined ? s.micro : clamp(s.micro + patch.micro - first.get(s.index)!.micro, -12, 12);
      return tidy({ ...s, ...patch, micro, every: patch.every === undefined ? s.every : patch.every ?? undefined });
    });
}

export const clearSteps = (steps: Step[], from: number, to: number): Step[] => steps.filter((s) => !inRange(s, from, to));

/** Turn a run of steps on (keeping the ones already there) or off: one move of a paint stroke. */
export function paintSteps(steps: Step[], indices: readonly number[], on: boolean): Step[] {
  const want = new Set(indices);
  if (!on) return steps.some((s) => want.has(s.index)) ? steps.filter((s) => !want.has(s.index)) : steps;
  for (const s of steps) want.delete(s.index);
  return want.size ? [...steps, ...[...want].map((i) => mkStep(i))].sort((a, b) => a.index - b.index) : steps;
}

/** Copied steps count from the start of the copied range. */
export const copySteps = (steps: Step[], from: number, to: number): Step[] => steps.filter((s) => inRange(s, from, to)).map((s) => ({ ...s, index: s.index - from }));

/** Paste over `width` steps starting at `at`: what was there is replaced, what would fall past the end is left off. */
export function pasteSteps(steps: Step[], clip: Step[], at: number, width: number, lengthSteps: number): Step[] {
  const added = clip.map((s) => ({ ...s, index: s.index + at })).filter((s) => s.index < lengthSteps);
  return [...clearSteps(steps, at, at + width - 1), ...added].sort((a, b) => a.index - b.index);
}

/** Move the steps in a range by whole steps, over whatever is in the way. It stops at the pattern's edges; a whole row goes round. */
export function nudgeSteps(steps: Step[], from: number, to: number, by: number, lengthSteps: number): Step[] {
  if (from <= 0 && to >= lengthSteps - 1) return [...shiftSteps(steps.filter((s) => s.index < lengthSteps), by, lengthSteps), ...steps.filter((s) => s.index >= lengthSteps)];
  if (from + by < 0 || to + by > lengthSteps - 1) return steps;
  return pasteSteps(clearSteps(steps, from, to), copySteps(steps, from, to), from + by, to - from + 1, lengthSteps);
}

/** A hit every N steps. Hits already on that grid keep their velocity, roll and the rest. */
export function fillEvery(steps: Step[], everyN: number, offset: number, lengthSteps: number): Step[] {
  const at = polyrhythm(lengthSteps, everyN, offset).map((s) => s.index);
  return paintSteps(steps.filter((s) => at.includes(s.index) || s.index >= lengthSteps), at, true);
}

/** A build on the last beat: every step, rising, with a roll at the end. The rest of the row is kept. */
export function fillLastBeat(steps: Step[], lengthSteps: number, beatSteps = 4, seed = 1): Step[] {
  const r = rng(seed);
  const n = Math.min(beatSteps, lengthSteps), start = lengthSteps - n;
  const build = Array.from({ length: n }, (_, k): Step => mkStep(start + k, Math.round((0.55 + 0.4 * ((k + 1) / n)) * 100) / 100));
  build[n - 1]!.ratchet = 2 + Math.floor(r() * 2.99);
  if (n > 2 && r() < 0.5) build[n - 2]!.ratchet = 2;
  return pasteSteps(steps, build.map((s) => ({ ...s, index: s.index - start })), start, n, lengthSteps);
}

/** The whole kit's fill on the last beat: snare build, toms falling, a kick to land on, hats out of the way.
 *  Returns the rows that change, by role; a role that sits the fill out is absent. */
export function kitFill(rows: Partial<Record<string, Step[]>>, lengthSteps: number, beatSteps = 4, seed = 1): Partial<Record<string, Step[]>> {
  const start = Math.max(0, lengthSteps - beatSteps), end = lengthSteps - 1;
  const out: Partial<Record<string, Step[]>> = {};
  const lead = ["snare", "clap", "rimshot", "perc"].find((r) => rows[r]);
  if (lead) out[lead] = fillLastBeat(rows[lead]!, lengthSteps, beatSteps, seed);
  if (rows.kick) out.kick = paintSteps(clearSteps(rows.kick, start, end), [start], true);
  ["tom-high", "tom-mid", "tom-low"].forEach((r, k) => {
    if (rows[r]) out[r] = paintSteps(clearSteps(rows[r]!, start, end), [Math.min(end, start + Math.floor(((k + 1) * beatSteps) / 4))], true);
  });
  for (const r of ["hat-closed", "hat-open", "ride", "shaker"]) if (rows[r]) out[r] = clearSteps(rows[r]!, start, end);
  return out;
}

// ── live pad recording & note repeat ─────────────────────────────────────────────────────────
/** Note-repeat rates (MPC-style), in ticks (PPQ 96: a 16th = 24). */
export const REPEAT_RATES = [
  { id: "1/4", ticks: 96 }, { id: "1/8", ticks: 48 }, { id: "1/8T", ticks: 32 },
  { id: "1/16", ticks: 24 }, { id: "1/16T", ticks: 16 }, { id: "1/32", ticks: 12 },
] as const;
export type RepeatRate = (typeof REPEAT_RATES)[number]["id"];

/**
 * Write a pad hit played live at `tick` (transport position) into a looping pattern.
 * quantize=true snaps to the nearest 16th; off keeps the feel as a micro-offset (±half a step).
 * A step that already has a hit keeps it (the louder velocity wins), so overdub passes never erase.
 * `repeatTicks` = the hit comes from Note Repeat: it is written exactly on that grid. Two to a step
 * becomes a roll, and a triplet that falls between steps keeps its place as timing.
 */
export function recordTap(steps: Step[], tick: number, lengthSteps: number, velocity: number, quantize = true, repeatTicks = 0): Step[] {
  const per = 24;
  const total = lengthSteps * per;
  if (repeatTicks && repeatTicks % per !== 0) {
    const t = (Math.round(tick / repeatTicks) * repeatTicks) % total;
    const roll = per / repeatTicks;
    const even = Number.isInteger(roll);
    const at = even ? Math.floor(t / per) : Math.round(t / per);
    const micro = t - at * per;
    const v = clamp(velocity, 0.05, 1);
    const same = steps.find((s) => s.index === at && (s.micro === micro || (s.ratchet ?? 1) > 1 || (even && micro === 0 && s.micro < per / roll)));
    if (same) return steps.map((s) => (s === same ? { ...s, velocity: Math.max(s.velocity, v) } : s));
    if (even && steps.some((s) => s.index === at)) return patchSteps(steps, at, at, { ratchet: roll, micro: 0 });
    return [...steps, { index: at, velocity: v, probability: 1, micro }].sort((a, b) => a.index - b.index || a.micro - b.micro);
  }
  const local = ((tick % total) + total) % total;
  const raw = Math.round(local / per);
  const index = raw % lengthSteps;
  const micro = quantize ? 0 : Math.max(-12, Math.min(12, Math.round(local - raw * per)));
  const v = Math.max(0.05, Math.min(1, velocity));
  const existing = steps.find((s) => s.index === index);
  if (existing) return steps.map((s) => (s.index === index ? { ...s, velocity: Math.max(s.velocity, v) } : s));
  return [...steps, { index, velocity: v, probability: 1, micro }].sort((a, b) => a.index - b.index);
}

/** The next grid tick at or after `tick` for a repeat rate — repeats lock to the beat, not to when you pressed. */
export const nextRepeatTick = (tick: number, rateTicks: number) => Math.ceil(tick / rateTicks - 1e-9) * rateTicks + 0; // + 0 turns -0 into 0
