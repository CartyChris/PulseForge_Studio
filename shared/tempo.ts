/**
 * Tempo over the length of a song. An automated tempo moves in short steps (a 32nd note), so ticks and
 * seconds convert exactly, and playback, exports, durations and the MIDI file all follow the same steps.
 */
import type { Clip, Project } from "./project";
import { automationMoves } from "./automation";
import { clamp, secondsToTicks, ticksToSeconds } from "./time";

export interface TempoChange { tick: number; sec: number; bpm: number }
export interface TempoMap {
  /** the tempo at the start */
  readonly bpm: number;
  /** every change after the start, in order; empty = one tempo throughout */
  readonly changes: readonly TempoChange[];
}
/** Where a plain BPM is enough, a number will do. */
export type Tempo = number | TempoMap;

export const TEMPO_MIN = 20, TEMPO_MAX = 400;
/** Automation runs 0 to 1. */
export const tempoFromNorm = (v: number): number => clamp(TEMPO_MIN + v * (TEMPO_MAX - TEMPO_MIN), TEMPO_MIN, TEMPO_MAX);
export const tempoToNorm = (bpm: number): number => (bpm - TEMPO_MIN) / (TEMPO_MAX - TEMPO_MIN);

/** The last change at or before `x`; null = still the starting tempo. */
function segment(map: TempoMap, x: number, by: "tick" | "sec"): TempoChange | null {
  const list = map.changes;
  let lo = 0, hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid]![by] <= x) lo = mid + 1; else hi = mid; }
  return lo ? list[lo - 1]! : null;
}

export const bpmAt = (t: Tempo, tick: number): number => (typeof t === "number" ? t : segment(t, tick, "tick")?.bpm ?? t.bpm);

export function secAt(t: Tempo, tick: number): number {
  if (typeof t === "number") return ticksToSeconds(tick, t);
  const s = segment(t, tick, "tick");
  return s ? s.sec + ticksToSeconds(tick - s.tick, s.bpm) : ticksToSeconds(tick, t.bpm);
}

export function tickAt(t: Tempo, sec: number): number {
  if (typeof t === "number") return secondsToTicks(sec, t);
  const s = segment(t, sec, "sec");
  return s ? s.tick + secondsToTicks(sec - s.sec, s.bpm) : secondsToTicks(sec, t.bpm);
}

/** Seconds between two ticks. */
export const secBetween = (t: Tempo, from: number, to: number): number => (typeof t === "number" ? ticksToSeconds(to - from, t) : secAt(t, to) - secAt(t, from));

function build(bpm: number, at: Map<number, number>): TempoMap {
  const changes: TempoChange[] = [];
  let tick = 0, sec = 0, now = at.get(0) ?? bpm;
  const start = now;
  for (const [t, next] of [...at].sort((a, b) => a[0] - b[0])) {
    if (t <= 0 || next === now) continue;
    sec += ticksToSeconds(t - tick, now);
    tick = t;
    now = next;
    changes.push({ tick, sec, bpm: now });
  }
  return { bpm: start, changes };
}

const known = new WeakMap<object, TempoMap>();
/** The song's tempo: its BPM, moved by every tempo automation clip that plays. */
export function tempoOf(project: Pick<Project, "bpm" | "clips" | "tracks">): TempoMap {
  const had = known.get(project);
  if (had) return had;
  const solo = project.tracks.some((t) => t.soloed);
  const plays = new Set(project.tracks.filter((t) => !t.muted && (!solo || t.soloed)).map((t) => t.id));
  const clips = project.clips.filter((c: Clip) => c.kind === "automation" && c.automationTarget?.kind === "bpm" && !c.muted && plays.has(c.trackId)).sort((a, b) => a.startTick - b.startTick);
  const after = new Map<number, number>(), at = new Map<number, number>();
  for (const c of clips) {
    let was: number | null = null;
    for (const m of automationMoves(c.automationPoints, c.offsetTicks, c.offsetTicks + c.lengthTicks)) {
      const tick = c.startTick + m.tick - c.offsetTicks, to = tempoFromNorm(m.value);
      at.set(tick, m.rampTicks ? ((was ?? to) + to) / 2 : to); // a ramp's average over the step keeps its length right
      if (m.rampTicks) after.set(tick + m.rampTicks, to);
      was = to;
    }
  }
  const map = build(project.bpm, new Map([...after, ...at]));
  known.set(project, map);
  return map;
}

/** The same tempo seen from `tick`: what a region export or a stretch of the song starts with. */
export function tempoFrom(map: TempoMap, tick: number): TempoMap {
  if (tick <= 0 || !map.changes.length) return map;
  const zero = secAt(map, tick);
  return { bpm: bpmAt(map, tick), changes: map.changes.filter((c) => c.tick > tick).map((c) => ({ tick: c.tick - tick, sec: c.sec - zero, bpm: c.bpm })) };
}
