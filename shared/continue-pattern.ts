/**
 * "Continue this pattern": write the next pattern as an answer to the current one, the way a
 * producer would play the B-phrase. Deterministic for a given seed, offline, no AI needed.
 *
 * Drums: the backbone (kick, snare/clap) is kept, because changing it makes the song sound
 * like a different track. Hats get a new 16th variation, ghost notes get new velocities, and the
 * final beat gets a fill so the loop turns over.
 * Melodic channels: the first half restates the phrase; the second half answers it: same rhythm,
 * contour inverted or stepped within the pitches the phrase already uses, so it stays in key.
 */
import { newId, type Channel, type Note, type Pattern, type Step } from "./project";

type Role = "kick" | "snare" | "hat" | "perc" | "other";

/** Which drum role a channel plays, from its sound id or name. Melodic channels return null. */
export function drumRole(ch: Pick<Channel, "name" | "instrument">): Role | null {
  const inst = ch.instrument;
  if (inst.type === "synth") return null;
  const key = `${inst.type === "drum-sound" ? inst.soundId : ""} ${ch.name}`.toLowerCase();
  if (/kick|\bbd\b|808 ?kick/.test(key)) return "kick";
  if (/snare|clap|\bsd\b|rim/.test(key)) return "snare";
  if (/hat|hh|shaker|ride|cym/.test(key)) return "hat";
  if (/tom|perc|conga|bongo|cowbell|tamb|block|shaker/.test(key)) return "perc";
  return "other";
}

function rng(seed: number) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const byIndex = (a: Step, b: Step) => a.index - b.index;

function varyHats(steps: Step[], len: number, r: () => number): Step[] {
  const on = new Map(steps.map((s) => [s.index, s]));
  const base = steps[0]?.velocity ?? 0.7;
  const out: Step[] = [];
  for (let i = 0; i < len; i++) {
    const had = on.get(i);
    const lastBeat = i >= len - 4;
    if (had) {
      // occasionally drop an off-beat hat for air, never the downbeats
      if (i % 4 !== 0 && r() < 0.12) continue;
      out.push({ ...had, velocity: clamp(had.velocity * (0.85 + r() * 0.3), 0.25, 1) });
    } else if (lastBeat && r() < 0.6) {
      out.push({ index: i, velocity: clamp(base * 0.7, 0.2, 1), probability: 1, micro: 0 }); // roll into the turnaround
    } else if (i % 2 === 1 && r() < 0.15) {
      out.push({ index: i, velocity: clamp(base * 0.55, 0.2, 1), probability: 1, micro: 0 }); // ghost 16th
    }
  }
  return out;
}

function fill(steps: Step[], len: number, r: () => number, role: Role): Step[] {
  const keep = steps.filter((s) => s.index < len - 4);
  const tail: Step[] = [];
  const start = len - 4;
  const density = role === "snare" ? 0.55 : 0.4;
  for (let i = start; i < len; i++) {
    if (r() < density || i === len - 1) tail.push({ index: i, velocity: clamp(0.45 + ((i - start) / 4) * 0.5, 0.2, 1), probability: 1, micro: 0 });
  }
  return [...keep, ...tail];
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Answer a melodic phrase: keep the first half, rewrite the second half within the phrase's own pitches. */
export function answerPhrase(notes: Note[], lengthTicks: number, r: () => number): Note[] {
  if (notes.length === 0) return [];
  const sorted = [...notes].sort((a, b) => a.startTick - b.startTick);
  const pool = [...new Set(sorted.map((n) => n.pitch))].sort((a, b) => a - b);
  const half = lengthTicks / 2;
  const first = sorted.filter((n) => n.startTick < half);
  const source = first.length ? first : sorted;
  const invert = r() < 0.5;
  const shift = r() < 0.5 ? 1 : -1;
  const idxOf = (p: number) => {
    let best = 0;
    for (let i = 0; i < pool.length; i++) if (Math.abs(pool[i]! - p) < Math.abs(pool[best]! - p)) best = i;
    return best;
  };
  const pivot = idxOf(source[0]!.pitch);
  const answer = source.map((n, k) => {
    const i = idxOf(n.pitch);
    let j = invert ? pivot - (i - pivot) : i + shift;
    if (k === source.length - 1) j = pivot; // resolve home on the last note
    j = Math.max(0, Math.min(pool.length - 1, j));
    const startTick = (first.length ? n.startTick : n.startTick / 2) + half;
    return { ...n, id: newId("n"), pitch: pool[j]!, startTick, lengthTicks: Math.min(n.lengthTicks, lengthTicks - startTick), velocity: clamp(n.velocity * (0.9 + r() * 0.15), 0.2, 1) };
  }).filter((n) => n.startTick < lengthTicks && n.lengthTicks >= 1);
  const keep = first.length ? first.map((n) => ({ ...n, id: newId("n") })) : [];
  return [...keep, ...answer];
}

export function continuePattern(pattern: Pattern, channels: Pick<Channel, "id" | "name" | "instrument">[], seed = Date.now(), ticksPerStep = 24): Pattern {
  const r = rng(seed);
  const len = pattern.lengthSteps;
  const steps: Record<string, Step[]> = {};
  for (const [chId, st] of Object.entries(pattern.steps)) {
    const ch = channels.find((c) => c.id === chId);
    const role = ch ? drumRole(ch) : "other";
    const sorted = [...st].sort(byIndex);
    if (role === "hat") steps[chId] = varyHats(sorted, len, r);
    else if ((role === "snare" || role === "perc") && sorted.length) steps[chId] = fill(sorted, len, r, role).sort(byIndex);
    else steps[chId] = sorted.map((s) => ({ ...s }));
  }
  const notes: Record<string, Note[]> = {};
  for (const [chId, ns] of Object.entries(pattern.notes)) notes[chId] = answerPhrase(ns, len * ticksPerStep, r);
  const base = pattern.name.replace(/ \(answer( \d+)?\)$/, "");
  return { ...pattern, id: newId("pat"), name: `${base} (answer)`, steps, notes };
}
