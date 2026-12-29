/** The graph under the step grid: what each lane shows, and what drawing at a height means. */
import type { Step } from "./project";
import type { StepPatch } from "./patterntools";
import { clamp } from "./time";

export const ROLLS = [1, 2, 3, 4, 6, 8] as const;
/** "Only on some passes" choices, [which, of how many]. */
export const PLAYS: ReadonlyArray<[number, number]> = [[1, 2], [2, 2], [1, 4], [2, 4], [3, 4], [4, 4], [1, 8]];

export type LaneId = "velocity" | "chance" | "timing" | "pitch" | "pan" | "roll";
export interface Lane {
  id: LaneId;
  label: string;
  tip: string;
  /** the middle is "nothing": bars grow up or down from it */
  bipolar?: boolean;
  /** height 0..1 */
  height(s: Step): number;
  /** what drawing at height 0..1 sets */
  patch(y: number): StepPatch;
  reset: StepPatch;
  text(s: Step): string;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const signed = (v: number) => (v > 0 ? `+${v}` : `${v}`);
const panText = (v: number) => (Math.abs(v) < 0.005 ? "centre" : `${Math.round(Math.abs(v) * 100)}% ${v < 0 ? "left" : "right"}`);
/** the lane covers an octave each way; the step editor goes to two */
const LANE_SEMITONES = 12;

export const LANES: Lane[] = [
  { id: "velocity", label: "Velocity", tip: "How hard each hit lands", height: (s) => s.velocity, patch: (y) => ({ velocity: Math.round(clamp(y, 0.05, 1) * 100) / 100 }), reset: { velocity: 0.85 }, text: (s) => pct(s.velocity) },
  { id: "chance", label: "Chance", tip: "How often each hit plays", height: (s) => s.probability, patch: (y) => ({ probability: Math.round(clamp(y, 0.05, 1) * 100) / 100 }), reset: { probability: 1 }, text: (s) => pct(s.probability) },
  { id: "timing", label: "Timing", tip: "Early (down) or late (up), up to half a step", bipolar: true, height: (s) => (s.micro + 12) / 24, patch: (y) => ({ micro: Math.round(clamp(y, 0, 1) * 24) - 12 }), reset: { micro: 0 }, text: (s) => (s.micro ? `${Math.abs(s.micro)} ticks ${s.micro < 0 ? "early" : "late"}` : "on time") },
  { id: "pitch", label: "Pitch", tip: "Semitones up or down", bipolar: true, height: (s) => clamp(((s.pitch ?? 0) + LANE_SEMITONES) / (2 * LANE_SEMITONES), 0, 1), patch: (y) => ({ pitch: Math.round(clamp(y, 0, 1) * 2 * LANE_SEMITONES) - LANE_SEMITONES }), reset: { pitch: 0 }, text: (s) => `${signed(s.pitch ?? 0)} st` },
  { id: "pan", label: "Pan", tip: "Left (down) or right (up)", bipolar: true, height: (s) => ((s.pan ?? 0) + 1) / 2, patch: (y) => { const v = Math.round((clamp(y, 0, 1) * 2 - 1) * 20) / 20; return { pan: Math.abs(v) < 0.075 ? 0 : v }; }, reset: { pan: 0 }, text: (s) => panText(s.pan ?? 0) },
  { id: "roll", label: "Roll", tip: "Hits inside the step: 1, 2, 3, 4, 6 or 8", height: (s) => (Math.max(0, ROLLS.findIndex((n) => n >= (s.ratchet ?? 1))) + 1) / ROLLS.length, patch: (y) => ({ ratchet: ROLLS[clamp(Math.ceil(clamp(y, 0, 1) * ROLLS.length) - 1, 0, ROLLS.length - 1)]! }), reset: { ratchet: 1 }, text: (s) => ((s.ratchet ?? 1) > 1 ? `${s.ratchet} hits` : "1 hit") },
];

export const playsLabel = (every: Step["every"]): string => (every ? `${every[0]} of ${every[1]}` : "every time");

/** One step in words, for screen readers and tooltips. `hits` = hits recorded on this one step. */
export function describeStep(s: Step, hits = 1): string {
  const roll = s.ratchet ?? hits;
  return [
    pct(s.velocity),
    s.probability < 1 && `${pct(s.probability)} chance`,
    s.micro && hits < 2 && `${Math.abs(s.micro)} ticks ${s.micro < 0 ? "early" : "late"}`,
    roll > 1 && `rolls ${roll} times`,
    s.pitch && `${signed(s.pitch)} semitones`,
    s.pan && `pan ${panText(s.pan)}`,
    s.every && `plays ${playsLabel(s.every)}`,
  ].filter(Boolean).join(", ");
}

/** One move of a drag across the lane: every step passed over gets the height on the line between the two points. */
export function drawLane(steps: Step[], lane: Lane, from: { i: number; y: number }, to: { i: number; y: number }, patchAt: (steps: Step[], index: number, patch: StepPatch) => Step[]): Step[] {
  let out = steps;
  const span = Math.abs(to.i - from.i), dir = Math.sign(to.i - from.i);
  for (let k = span ? 1 : 0; k <= span; k++) {
    const i = from.i + dir * k;
    if (steps.some((s) => s.index === i)) out = patchAt(out, i, lane.patch(span ? from.y + ((to.y - from.y) * k) / span : to.y));
  }
  return out;
}
