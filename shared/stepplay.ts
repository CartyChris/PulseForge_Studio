/**
 * What a row of steps sounds like, hit by hit: rolls, swing, timing, "only on some passes" and a row
 * that is shorter than its pattern. Used by the MIDI export and by the rack's drawing of repeats.
 */
import type { Pattern, Step } from "./project";
import { TICKS_PER_STEP, swungTick } from "./time";

export interface StepHit {
  /** ticks from the start of the pattern */
  tick: number;
  /** ticks until the next hit of a roll, or one step */
  lengthTicks: number;
  velocity: number;
  probability: number;
  /** semitones from the channel's normal pitch */
  pitch: number;
  /** column in the pattern (a repeat of a short row counts on) */
  step: number;
  /** which hit of a roll, from 0 */
  roll: number;
  pan: number;
  /** only with `pass` null: the condition is left for whoever plays it */
  every?: Step["every"];
}

type Row = Pick<Pattern, "lengthSteps" | "steps" | "channelLengths">;

/** Steps before this channel starts over: its own length, or the pattern's. */
export const trackLength = (p: Pick<Pattern, "lengthSteps" | "channelLengths">, channelId: string): number =>
  Math.max(1, Math.min(p.channelLengths?.[channelId] ?? p.lengthSteps, p.lengthSteps));

/** Does the step play the `pass`-th time (from 0) the pattern comes round? */
export const playsOnPass = (every: Step["every"], pass: number): boolean => !every || pass % every[1] === every[0] - 1;

/** Every hit of one channel in one pass of the pattern (null = whatever the pass). A short row loops inside the pattern and starts over with it. */
export function stepHits(pattern: Row, channelId: string, pass: number | null, swing: number): StepHit[] {
  const len = trackLength(pattern, channelId);
  const out: StepHit[] = [];
  for (const s of pattern.steps[channelId] ?? []) {
    if (s.index >= len || (pass !== null && !playsOnPass(s.every, pass))) continue;
    const n = Math.max(1, s.ratchet ?? 1);
    for (let at = s.index; at < pattern.lengthSteps; at += len) {
      const start = swungTick(at * TICKS_PER_STEP, swing) + s.micro;
      for (let k = 0; k < n; k++) out.push({ tick: start + (k * TICKS_PER_STEP) / n, lengthTicks: TICKS_PER_STEP / n, velocity: s.velocity, probability: s.probability, pitch: s.pitch ?? 0, step: at, roll: k, pan: s.pan ?? 0, ...(pass === null && s.every ? { every: s.every } : {}) });
    }
  }
  return out.sort((a, b) => a.tick - b.tick);
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** Passes until everything has been heard once: "1 of 4" and "1 of 3" together take 12. */
export function passesInCycle(pattern: Row, maxSteps = 4096): number {
  let n = 1;
  for (const [id, steps] of Object.entries(pattern.steps)) {
    const len = trackLength(pattern, id);
    for (const s of steps) if (s.every && s.index < len) n = (n * s.every[1]) / gcd(n, s.every[1]);
  }
  return Math.max(1, Math.min(n, Math.floor(maxSteps / pattern.lengthSteps)));
}

/** 16ths in one beat, for shading: a quarter in 4/4 or 3/4, a dotted quarter in 6/8 or 12/8, an eighth in 7/8. */
export function stepsPerBeat(sig: { num: number; den: number }): number {
  if (sig.den === 8 && sig.num > 3 && sig.num % 3 === 0) return 6;
  return Math.max(1, 16 / sig.den);
}
export const stepsPerBar = (sig: { num: number; den: number }): number => Math.max(1, (16 / sig.den) * sig.num);
