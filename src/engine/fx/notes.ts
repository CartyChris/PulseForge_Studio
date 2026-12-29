/** Note lengths for effects that follow the tempo: pure maths, shared by the live graph, exports and the editors. */
import type { EffectInstance, EffectType } from "../../../shared/project";

/** Shortest to longest. "d" = dotted (half as long again), "t" = triplet (three in the space of two). */
export const NOTE_LENGTHS = ["1/32", "1/16t", "1/16", "1/8t", "1/16d", "1/8", "1/4t", "1/8d", "1/4", "1/2t", "1/4d", "1/2", "1/2d", "1/1", "2/1", "4/1"] as const;

/** Quarter notes in a note length; null for anything that isn't one (imported songs can hold any text). */
export function noteBeats(length: string): number | null {
  if (!(NOTE_LENGTHS as readonly string[]).includes(length)) return null;
  const [n, d] = length.replace(/[dt]$/, "").split("/").map(Number) as [number, number];
  return ((n * 4) / d) * (length.endsWith("d") ? 1.5 : length.endsWith("t") ? 2 / 3 : 1);
}

/** The one parameter of each effect that can follow the tempo: a time in seconds, or a speed in Hz. */
export const SYNC_PARAM: Partial<Record<EffectType, "time" | "rate">> = {
  delay: "time", pingpong: "time",
  tremolo: "rate", autopan: "rate", phaser: "rate", flanger: "rate", chorus: "rate", vibrato: "rate",
};

/** Longest echo the delay lines hold. */
export const MAX_DELAY_SEC = 2;

/** Seconds (delay times) or Hz (speeds) of a note length at a tempo. An echo too long for the delay line is halved until it fits, so it stays on the grid. */
export function syncedValue(kind: "time" | "rate", length: string, bpm: number): number | null {
  const beats = noteBeats(length);
  if (beats === null) return null;
  let sec = (beats * 60) / bpm;
  if (kind === "rate") return 1 / sec;
  while (sec > MAX_DELAY_SEC) sec /= 2;
  return sec;
}

type Fx = Pick<EffectInstance, "type" | "params" | "sync">;

/** The numbers the effect really runs at: defaults, then the saved ones, then whatever follows the tempo. */
export function effectiveParams(fx: Fx, defaults: Record<string, number>, bpm: number): Record<string, number> {
  const out = { ...defaults, ...fx.params };
  const key = SYNC_PARAM[fx.type];
  const length = key && fx.sync?.[key];
  const v = key && length ? syncedValue(key, length, bpm) : null;
  if (key && v !== null) out[key] = v;
  return out;
}

/** The note length nearest to a time or speed, for switching a control from free to synced. */
export function nearestNote(kind: "time" | "rate", value: number, bpm: number): string {
  const sec = kind === "rate" ? 1 / Math.max(0.001, value) : value;
  const off = (l: string) => Math.abs(Math.log2((noteBeats(l)! * 60) / bpm / Math.max(0.001, sec)));
  return NOTE_LENGTHS.reduce((best, l) => (off(l) < off(best) ? l : best));
}

/** A fresh delay starts on the dotted eighth, unless a time was asked for. */
export function startingSync(type: EffectType, params: Record<string, number>): Record<string, string> | undefined {
  return SYNC_PARAM[type] === "time" && params.time === undefined ? { time: "1/8d" } : undefined;
}

/** Set one number on an effect. "mix" is the effect's own dry/wet; a number for a synced control takes it off the tempo. */
export function withEffectParam(fx: EffectInstance, param: string, value: number): EffectInstance {
  if (param === "mix") return { ...fx, mix: Math.min(1, Math.max(0, value)) };
  const next = { ...fx, params: { ...fx.params, [param]: value } };
  if (fx.sync?.[param]) { const { [param]: _, ...rest } = fx.sync; next.sync = Object.keys(rest).length ? rest : undefined; }
  return next;
}
