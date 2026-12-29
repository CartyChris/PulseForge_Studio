/**
 * Timing rules for playing live: from "a key went down now" to notes in a looping pattern.
 * Pure functions, so latency, loop wraps, the sustain pedal, input quantize and Capture are pinned by tests.
 */
import type { Note, Pattern, Step } from "./project";
import { recordTap } from "./patterntools";
import { clamp, NOTE_NAMES, secondsToTicks, TICKS_PER_STEP } from "./time";

export const INPUT_GRIDS = [
  { id: "off", ticks: 0 }, { id: "1/4", ticks: 96 }, { id: "1/4T", ticks: 64 }, { id: "1/8", ticks: 48 }, { id: "1/8T", ticks: 32 },
  { id: "1/16", ticks: 24 }, { id: "1/16T", ticks: 16 }, { id: "1/32", ticks: 12 },
] as const;
export type InputGrid = (typeof INPUT_GRIDS)[number]["id"];
export interface Quantize { grid: InputGrid; /** 0–1: how far a note is pulled to the grid */ strength: number }

const gridTicks = (g: InputGrid) => INPUT_GRIDS.find((x) => x.id === g)?.ticks ?? 0;
const wrap = (t: number, len: number) => ((t % len) + len) % len;

/** Where the player was in the loop when they hit the key. The transport runs `latencySec` ahead of the ear:
 *  scheduling lookahead + output latency + however long the key press waited to be handled. */
export function heardTick(transportTicks: number, latencySec: number, bpm: number, loopTicks: number): number {
  return wrap(transportTicks - secondsToTicks(latencySec, bpm), loopTicks);
}

/** Playback delays every off 16th by the swing. Take that back out of a played position, or it is swung twice. */
export function unswing(tick: number, swing: number): number {
  const step = Math.floor(tick / TICKS_PER_STEP);
  if (swing <= 0 || step % 2 === 0) return tick;
  return Math.max(step * TICKS_PER_STEP, tick - swing * (TICKS_PER_STEP / 2));
}

export function quantizeTick(tick: number, { grid, strength }: Quantize): number {
  const g = gridTicks(grid);
  return g ? tick + (Math.round(tick / g) * g - tick) * clamp(strength, 0, 1) : tick;
}

/** Shorter leftovers past the loop end are a late release, not a note. */
const MIN_TAIL = 12;
/** A key hit up to a 16th before the count-in ends is an early first beat; earlier than that is warming up. */
export const EARLY_TICKS = TICKS_PER_STEP;

/** One played note as the note(s) it leaves in a loop: moved to the grid, its length kept, cut at the loop end
 *  and picked up again at the start. Empty when it was played before the recording began. */
export function placeNote(startTick: number, durTicks: number, loopTicks: number, q: Quantize, swing = 0): Array<{ startTick: number; lengthTicks: number }> {
  if (startTick < -EARLY_TICKS || loopTicks <= 0) return [];
  const played = Math.max(0, startTick);
  const len = clamp(Math.round(startTick < 0 ? durTicks + startTick : durTicks), 1, loopTicks);
  const start = wrap(Math.round(quantizeTick(unswing(played, swing), q)), loopTicks);
  const over = start + len - loopTicks;
  if (over <= 0) return [{ startTick: start, lengthTicks: len }];
  const out = [{ startTick: start, lengthTicks: loopTicks - start }];
  if (over >= MIN_TAIL) out.push({ startTick: 0, lengthTicks: over });
  return out;
}

/** A played drum hit as a step: on the step when the grid puts it there, else with micro-timing. */
export function placeHit(steps: Step[], tick: number, lengthSteps: number, velocity: number, q: Quantize, swing = 0): Step[] {
  if (tick < -EARLY_TICKS) return steps;
  return recordTap(steps, quantizeTick(unswing(Math.max(0, tick), swing), q), lengthSteps, velocity, false);
}

/** Which notes are sounding, with the sustain pedal: letting go of a key while the pedal is down keeps the note. */
export class HeldKeys {
  private down = new Set<number>();
  private ringing = new Set<number>();
  private pedalDown = false;
  /** returns true when the same pitch was still ringing (end that note first) */
  press(pitch: number): boolean {
    const again = this.down.has(pitch) || this.ringing.delete(pitch);
    this.down.add(pitch);
    return again;
  }
  /** returns true when the note ends now */
  lift(pitch: number): boolean {
    if (!this.down.delete(pitch)) return false;
    if (this.pedalDown) this.ringing.add(pitch);
    return !this.pedalDown;
  }
  /** returns the notes that end now */
  pedal(on: boolean): number[] {
    this.pedalDown = on;
    const ended = on ? [] : [...this.ringing];
    if (!on) this.ringing.clear();
    return ended;
  }
  clear(): void { this.down.clear(); this.ringing.clear(); this.pedalDown = false; }
  get sounding(): number[] { return [...this.down, ...this.ringing].sort((a, b) => a - b); }
  get fingers(): number { return this.down.size; }
}

/** One thing played, whether or not it was being recorded. */
export interface Played {
  channelId: string;
  drum: boolean;
  pitch: number;
  velocity: number;
  /** seconds on the audio clock */
  startSec: number;
  endSec: number;
  /** place in the pattern if it was looping at the time */
  tick: number | null;
}

/** A pause this long starts a new idea. */
const PHRASE_GAP_SEC = 4;

/** The part Capture keeps: what came after the last long pause, at most one time round the pattern. */
export function captureWindow(played: readonly Played[], loopTicks: number, bpm: number): Played[] {
  const all = [...played].sort((a, b) => a.startSec - b.startSec);
  let from = 0, end = -Infinity;
  all.forEach((p, i) => {
    if (i && p.startSec - end > PHRASE_GAP_SEC) from = i;
    end = Math.max(end, p.endSec);
  });
  const last = all[all.length - 1];
  return last ? all.slice(from).filter((p) => secondsToTicks(last.startSec - p.startSec, bpm) < loopTicks) : [];
}

export type NewNote = Omit<Note, "id">;

/** Write played things into a pattern. Played while it looped: where they were heard. Played while stopped:
 *  the first one lands on `atTick`, the rest keep their distance. */
export function writePlayed(pattern: Pattern, played: readonly Played[], opts: { bpm: number; swing: number; q: Quantize; atTick?: number; newId: () => string }): { pattern: Pattern; written: number } {
  const loop = pattern.lengthSteps * TICKS_PER_STEP;
  const swing = pattern.swing || opts.swing;
  const steps = { ...pattern.steps }, notes = { ...pattern.notes };
  const looped = played.every((p) => p.tick !== null);
  const t0 = Math.min(...played.map((p) => p.startSec));
  let written = 0;
  for (const p of played) {
    const tick = looped ? p.tick! : (opts.atTick ?? 0) + secondsToTicks(p.startSec - t0, opts.bpm);
    if (tick < -EARLY_TICKS) continue;
    if (p.drum) steps[p.channelId] = placeHit(steps[p.channelId] ?? [], tick, pattern.lengthSteps, p.velocity, opts.q, swing);
    else {
      const made = placeNote(tick, secondsToTicks(p.endSec - p.startSec, opts.bpm), loop, opts.q, swing)
        .map((n): Note => ({ id: opts.newId(), pitch: p.pitch, ...n, velocity: clamp(p.velocity, 0.01, 1), pan: 0, probability: 1 }));
      notes[p.channelId] = [...(notes[p.channelId] ?? []), ...made];
    }
    written++;
  }
  return { pattern: { ...pattern, steps, notes }, written };
}

/** Ticks a note is pulled forward by the grid. It must not be written sooner, or this pass plays it a second time. */
export function pulledForward(tick: number, q: Quantize, swing = 0): number {
  const t = unswing(Math.max(0, tick), swing);
  return Math.max(0, quantizeTick(t, q) - t);
}

/** Put the channels a take touched back as they were (one undo for the whole take), leaving every other edit alone. */
export function restoreChannels(now: Pattern, before: Pattern, channelIds: Iterable<string>): Pattern {
  const notes = { ...now.notes }, steps = { ...now.steps };
  for (const id of channelIds) {
    if (before.notes[id]) notes[id] = before.notes[id]!; else delete notes[id];
    if (before.steps[id]) steps[id] = before.steps[id]!; else delete steps[id];
  }
  return { ...now, notes, steps };
}

export type VelocityCurve = "soft" | "normal" | "hard" | "fixed";
/** Controller velocity 1–127 to 0–1. Soft gets loud with a light touch, hard needs a heavy one. */
export function velocityOf(v: number, curve: VelocityCurve, fixed = 0.8): number {
  const x = clamp(v, 1, 127) / 127;
  return curve === "fixed" ? fixed : curve === "soft" ? Math.pow(x, 0.55) : curve === "hard" ? Math.pow(x, 1.8) : x;
}

/** Soft takeover: a knob does nothing until it reaches or passes the control's value, so the sound never jumps. */
export interface Takeover { last: number | null; sent: number | null }
export function takeover(state: Takeover, incoming: number, current: number): { apply: boolean; state: Takeover } {
  const holding = state.sent !== null && Math.abs(state.sent - current) < 0.03; // still where this knob put it
  const crossed = state.last !== null && (state.last - current) * (incoming - current) <= 0;
  const apply = holding || crossed || Math.abs(incoming - current) < 0.03;
  return { apply, state: { last: incoming, sent: apply ? incoming : null } };
}

const CHORDS: Array<[string, number[]]> = [
  ["", [0, 4, 7]], ["m", [0, 3, 7]], ["dim", [0, 3, 6]], ["aug", [0, 4, 8]], ["sus2", [0, 2, 7]], ["sus4", [0, 5, 7]], ["5", [0, 7]],
  ["maj7", [0, 4, 7, 11]], ["m7", [0, 3, 7, 10]], ["7", [0, 4, 7, 10]], ["m7b5", [0, 3, 6, 10]], ["dim7", [0, 3, 6, 9]], ["mMaj7", [0, 3, 7, 11]],
  ["6", [0, 4, 7, 9]], ["m6", [0, 3, 7, 9]], ["7sus4", [0, 5, 7, 10]], ["add9", [0, 2, 4, 7]], ["madd9", [0, 2, 3, 7]],
  ["maj9", [0, 2, 4, 7, 11]], ["m9", [0, 2, 3, 7, 10]], ["9", [0, 2, 4, 7, 10]],
];
/** "Am7", "C/E", or the note names when it is no chord we know. */
export function chordName(pitches: readonly number[]): string {
  if (!pitches.length) return "";
  const bass = Math.min(...pitches) % 12;
  const pcs = [...new Set(pitches.map((p) => p % 12))];
  const names = [...pitches].sort((a, b) => a - b).map((p) => NOTE_NAMES[p % 12]!);
  if (pcs.length < 2) return [...new Set(names)].join(" ");
  for (const root of [bass, ...pcs.filter((p) => p !== bass)]) {
    const shape = pcs.map((p) => (p - root + 12) % 12).sort((a, b) => a - b).join();
    const hit = CHORDS.find(([, c]) => c.join() === shape);
    if (hit) return `${NOTE_NAMES[root]}${hit[0]}${root === bass ? "" : `/${NOTE_NAMES[bass]}`}`;
  }
  return [...new Set(names)].join(" ");
}

/** Typing keyboard: physical keys, so the piano shape survives any language layout. Semitones above C. */
export const TYPING_KEYS: Record<string, number> = {
  KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11,
  KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16,
};
