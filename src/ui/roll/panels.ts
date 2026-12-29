/** The edits with settings (Quantize…, Strum…, …): their defaults and what they do to the target notes. Pure, so a preview is just a call. */
import type { Note } from "../../../shared/project";
import { strum, velocityRamp } from "../../../shared/notetools";
import {
  chopToRhythm, compressVelocity, humanize, limitRange, quantize, randomizeVelocity, scaleLane, seeded, splitInto, thinOut, tightenStrum,
} from "../../../shared/rolltools";

export type Panel =
  | { kind: "quantize"; grid: number; strength: number; swing: number; what: "starts" | "ends" | "both" }
  | { kind: "strum"; how: "up" | "down" | "tighter"; ticks: number; tighten: number }
  | { kind: "split"; parts: number }
  | { kind: "chop"; rhythm: string }
  | { kind: "humanize"; ticks: number; velocity: number; seed: number }
  | { kind: "velocity"; ramp: boolean; from: number; to: number; scale: number; compress: number; random: number; seed: number }
  | { kind: "range"; low: number; high: number }
  | { kind: "thin"; amount: number };
export type PanelKind = Panel["kind"];

export const PANEL_TITLE: Record<PanelKind, string> = {
  quantize: "Quantize", strum: "Strum chords", split: "Split into equal parts", chop: "Chop chords to a rhythm",
  humanize: "Humanize", velocity: "Shape velocity", range: "Limit range", thin: "Thin out",
};

export function newPanel(kind: PanelKind, grid: number, notes: Note[]): Panel {
  switch (kind) {
    case "quantize": return { kind, grid: grid >= 6 ? grid : 24, strength: 1, swing: 0, what: "starts" };
    case "strum": return { kind, how: "up", ticks: 6, tighten: 0.5 };
    case "split": return { kind, parts: 2 };
    case "chop": return { kind, rhythm: "tresillo" };
    case "humanize": return { kind, ticks: 4, velocity: 0.1, seed: 1 };
    case "velocity": return { kind, ramp: false, from: 0.35, to: 1, scale: 1, compress: 0, random: 0, seed: 1 };
    case "range": {
      const mid = notes.length ? Math.round(notes.reduce((s, n) => s + n.pitch, 0) / notes.length) : 60;
      return { kind, low: Math.max(0, mid - 7), high: Math.min(127, mid + 7) };
    }
    case "thin": return { kind, amount: 0.25 };
  }
}

export function applyPanel(p: Panel, notes: Note[], ticksPerBar: number): Note[] {
  switch (p.kind) {
    case "quantize": return quantize(notes, p);
    case "strum": return p.how === "tighter" ? tightenStrum(notes, p.tighten) : strum(notes, p.ticks, p.how);
    case "split": return splitInto(notes, p.parts);
    case "chop": return chopToRhythm(notes, p.rhythm);
    case "humanize": return humanize(notes, p, seeded(p.seed));
    case "velocity": {
      let out = p.ramp ? velocityRamp(notes, p.from, p.to) : notes;
      if (p.compress) out = compressVelocity(out, p.compress);
      if (p.scale !== 1) out = scaleLane(out, "velocity", p.scale, new Set(out.map((n) => n.id)));
      return p.random ? randomizeVelocity(out, p.random, seeded(p.seed)) : out;
    }
    case "range": return limitRange(notes, p.low, p.high);
    case "thin": return thinOut(notes, p.amount, ticksPerBar);
  }
}

/** Replace the target notes (the selection, or all of them) with an edited version. Returns the part and the ids that are new or changed hands. */
export function editTargets(notes: Note[], selected: Set<string>, fn: (target: Note[]) => Note[]): { notes: Note[]; ids: string[] | null } {
  const target = notes.filter((n) => selected.has(n.id));
  if (!target.length) return { notes: fn(notes), ids: null };
  const out = fn(target);
  return { notes: [...notes.filter((n) => !selected.has(n.id)), ...out], ids: out.map((n) => n.id) };
}
