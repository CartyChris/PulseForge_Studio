/**
 * How loud a part will be, worked out from its notes: the loudness of every built-in sound was measured once
 * (part-levels.generated.ts, made by scripts/make-part-levels.mjs) and adds up over the hits and notes that play.
 * With it the producer sets a balanced mix without rendering anything: each part to its place against the kick.
 */
import type { GenreId, Production, ProducedPart } from "./producer";
import { KIT_ENERGY, PRESET_ENERGY } from "./part-levels.generated";
import { TICKS_PER_STEP } from "./time";

/** The two pitches a preset is measured at. */
export const levelPitches = (category: string): [number, number] => (category === "Bass" ? [33, 45] : [60, 74]);
/** Note lengths it is measured with, seconds. */
const LENGTHS = [0.1, 0.5, 2] as const;
const REF_VELOCITY = 0.8;

const power = (db: number) => 10 ** (db / 10);
const db = (p: number) => 10 * Math.log10(Math.max(p, 1e-12));
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (v: number) => Math.round(v * 2) / 2;

/** Energy (1 = a second at 0 LUFS) of one note of a preset; null for one that was never measured. */
export function noteEnergy(presetId: string, category: string, pitch: number, sec: number, velocity: number): number | null {
  const m = PRESET_ENERGY[presetId];
  if (!m) return null;
  const [lo, hi] = levelPitches(category), t = clamp((pitch - lo) / (hi - lo), -0.75, 1.5);
  const at = (i: number) => power(m[i]! + (m[i + 3]! - m[i]!) * t);
  const e = LENGTHS.map((_, i) => at(i));
  const k = sec < LENGTHS[1] ? 0 : 1, slope = Math.max(0, (e[k + 1]! - e[k]!) / (LENGTHS[k + 1]! - LENGTHS[k]!));
  return Math.max(e[0]! * 0.3, e[k]! + slope * (sec - LENGTHS[k]!)) * (velocity / REF_VELOCITY) ** 2;
}
export const hitEnergy = (kitId: string, role: string, velocity: number): number => power(KIT_ENERGY[kitId]?.[role] ?? -20) * 2 * velocity ** 2;

const toLufs = (energyPerSec: number) => -0.691 + db(energyPerSec);

/** The section a part is judged by: the biggest one it plays in. */
function loudest(prod: Production, role: string, drumRole?: string): ProducedPart | undefined {
  const energy = (p: ProducedPart) => prod.sections.find((s) => s.name === p.section)?.energy ?? 0;
  return prod.parts.filter((p) => p.role === role && (!drumRole || p.drums?.[drumRole]?.some((h) => !h.every))).sort((a, b) => energy(b) - energy(a))[0];
}

// ───────────────────────────── the balance ─────────────────────────────

/** Where each kind of part sits against the kick, in LU. */
export interface Balance { snare: number; hats: number; open: number; perc: number; bass: number; chords: number; melody: number; counter: number }
const BASE: Balance = { snare: -2, hats: -12, open: -14, perc: -13.5, bass: -2, chords: -9.5, melody: -5.5, counter: -12 };
export const BALANCE: Record<GenreId, Balance> = {
  trap: { ...BASE, bass: -1, chords: -11, hats: -11 },
  drill: { ...BASE, bass: -1, chords: -11, hats: -11 },
  "boom-bap": { ...BASE, bass: -3, chords: -8, melody: -6 },
  lofi: { ...BASE, bass: -3, chords: -5, melody: -6, hats: -13, perc: -15, snare: -3 },
  rnb: { ...BASE, bass: -2.5, chords: -7, melody: -6 },
  pop: { ...BASE, bass: -3, chords: -8, melody: -4.5 },
  house: { ...BASE, bass: -2.5, chords: -8, melody: -6, open: -11, snare: -3 },
  techno: { ...BASE, bass: -2, chords: -10, melody: -7, hats: -11, open: -11, snare: -3 },
  dnb: { ...BASE, bass: -1.5, chords: -9, melody: -6, snare: -1, hats: -11 },
  dubstep: { ...BASE, bass: -1, chords: -10, melody: -5, snare: -1 },
  afrobeats: { ...BASE, bass: -2.5, chords: -8.5, perc: -12, snare: -3 },
  reggaeton: { ...BASE, bass: -2, melody: -5, snare: -2 },
  dancehall: { ...BASE, bass: -2, chords: -8.5 },
  phonk: { ...BASE, bass: -1, melody: -4.5, chords: -11, perc: -12 },
  screwed: { ...BASE, bass: -1.5, chords: -8, melody: -6.5 },
  "jersey-club": { ...BASE, bass: -1.5, chords: -9 },
  synthwave: { ...BASE, bass: -3, chords: -7.5, melody: -6, snare: -1.5 },
};
/** The kick's own loudness before the master. */
export const KICK_LUFS = -19;
/** What every instrument is brought to on its rack channel, so the effects of its mixer strip always get the same level. */
const NOMINAL = -20;

const SNARES = new Set(["snare", "clap", "rimshot", "snap"]);
const TOMS = new Set(["tom-low", "tom-mid", "tom-high"]);
/** what a one-off is worth against the kick, as if it rang for three seconds */
const ONE_OFF: Record<string, number> = { crash: -8, impact: -5, riser: -11, "reverse-cymbal": -11 };
export const kindOf = (role: string): keyof Balance | "kick" | "tom" | "fx" =>
  role === "kick" || role === "kick-808" ? "kick" : SNARES.has(role) ? "snare" : role === "hat-closed" || role === "ride" ? "hats" : role === "hat-open" ? "open" : TOMS.has(role) ? "tom" : role in ONE_OFF ? "fx" : "perc";

/** Loudness targets by genre (LUFS). */
export function loudnessTarget(spec: { genre: GenreId }): number {
  return LOUDNESS[spec.genre];
}
const LOUDNESS: Record<GenreId, number> = {
  trap: -9, drill: -9, "boom-bap": -10, lofi: -12, rnb: -10.5, pop: -9, house: -8.5, techno: -8.5, dnb: -8, dubstep: -8, afrobeats: -9.5,
  reggaeton: -9, dancehall: -9.5, phonk: -8, screwed: -10.5, "jersey-club": -9, synthwave: -9.5,
};

/** What a strip's effects take off (or add), measured per genre: [drums, bass, chords, melody, counter, master]. */
const STRIPS: Partial<Record<GenreId, [number, number, number, number, number, number]>> = {};
const ORDER = { drums: 0, bass: 1, chords: 2, melody: 3, counter: 4 } as const;

export interface Levels {
  /** rack channel volumes, by drum role */
  drums: Record<string, number>;
  /** [rack channel volume, mixer strip volume] of the pitched parts */
  parts: Partial<Record<"bass" | "chords" | "melody" | "counter", [number, number]>>;
  /** gain into the limiter */
  driveDb: number;
}

/** Balanced levels for a production played on this kit and these presets. */
export function balance(prod: Production, kitId: string, presets: Partial<Record<string, { id: string; category: string }>>): Levels {
  const genre = prod.spec.genre, want = BALANCE[genre], strip = STRIPS[genre] ?? [0, 0, 0, 0, 0, 0], tickSec = 60 / prod.spec.bpm / 96;
  const out: Levels = { drums: {}, parts: {}, driveDb: 0 };
  const roles = new Set(prod.parts.flatMap((p) => Object.keys(p.drums ?? {})));
  let mix = 0;
  const snares = Math.max(1, new Set([...roles].filter((r) => SNARES.has(r) && (loudest(prod, "drums", r)?.drums?.[r]?.length ?? 0) > 2)).size);
  for (const role of roles) {
    const kind = kindOf(role), part = loudest(prod, "drums", role);
    if (kind === "tom" || !part) { out.drums[role] = round(clamp(KICK_LUFS - 5 - toLufs(hitEnergy(kitId, role, 0.75) * 2 / 3), -30, 12)); continue; } // a fill: two hits of each in the three seconds around it
    if (kind === "fx") { out.drums[role] = oneOff(kitId, role); continue; }
    const sec = part.lengthSteps * TICKS_PER_STEP * tickSec;
    const played = part.drums![role]!.filter((h) => !h.every).reduce((sum, h) => sum + hitEnergy(kitId, role, h.velocity) * (h.ratchet ?? 1), 0) / sec;
    // a sound that comes round less than once in two seconds is placed as if it did, so it never jumps out
    const est = toLufs(Math.max(played, hitEnergy(kitId, role, 0.8) * 0.5));
    // two sounds on the backbeat share its place
    const target = KICK_LUFS + (kind === "kick" ? 0 : want[kind] - (kind === "snare" ? 10 * Math.log10(snares) : 0) + strip[0]);
    out.drums[role] = round(clamp(target - est, -30, 12));
    mix += power(target);
  }
  for (const role of ["bass", "chords", "melody", "counter"] as const) {
    const preset = presets[role], part = loudest(prod, role);
    if (!preset || !part) continue;
    const sec = part.lengthSteps * TICKS_PER_STEP * tickSec;
    let energy = 0, known = true;
    for (const n of part.notes ?? []) {
      if (n.slide) continue;
      const e = noteEnergy(preset.id, preset.category, n.pitch, n.lengthTicks * tickSec, n.velocity);
      if (e === null) known = false; else energy += e;
    }
    const est = known && energy > 0 ? toLufs(energy / sec) : NOMINAL - 4;
    const channel = round(clamp(NOMINAL - est, -30, 12));
    const target = KICK_LUFS + want[role] + strip[ORDER[role]];
    out.parts[role] = [channel, round(clamp(target - (est + channel), -40, 12))];
    mix += power(target);
  }
  out.driveDb = round(clamp(loudnessTarget(prod.spec) - (toLufs(mix) + 0.691) + strip[5], 0, 24));
  return out;
}

export const oneOff = (kitId: string, role: string): number => round(clamp(KICK_LUFS + (ONE_OFF[role] ?? -8) - toLufs(hitEnergy(kitId, role, 0.85) / 3), -30, 12));
