/** Working in a key: scale steps, chords that fit, and moving chords with the least hand movement. Pure. */
import type { Note } from "./project";
import { newId } from "./project";
import { SCALES, clamp } from "./time";
import { snapToScale } from "./notetools";
import { isMinorScale, nameChord } from "./chord-name";

const mod12 = (n: number) => ((n % 12) + 12) % 12;
const sorted = (scale: number[]) => [...new Set(scale.map(mod12))].sort((a, b) => a - b);

/** Position on the scale's ladder: every scale note is a whole rung; `off` = semitones above it for notes in between. */
export function scaleRung(pitch: number, rootPc: number, scale: number[]): { rung: number; off: number } {
  const s = sorted(scale);
  if (!s.length) return { rung: pitch, off: 0 };
  const rel = pitch - rootPc, oct = Math.floor(rel / 12), iv = mod12(rel);
  let i = s.length - 1;
  while (i >= 0 && s[i]! > iv) i--;
  if (i < 0) return { rung: oct * s.length - 1, off: iv + 12 - s[s.length - 1]! };
  return { rung: oct * s.length + i, off: iv - s[i]! };
}
export function rungPitch(rung: number, rootPc: number, scale: number[]): number {
  const s = sorted(scale);
  if (!s.length) return rung;
  const oct = Math.floor(rung / s.length);
  return rootPc + oct * 12 + s[rung - oct * s.length]!;
}

/** Move one pitch by scale steps. A note between scale notes keeps its distance to the one below. */
export function stepInKey(pitch: number, steps: number, rootPc: number, scale: number[]): number {
  const { rung, off } = scaleRung(pitch, rootPc, scale);
  return rungPitch(rung + steps, rootPc, scale) + off;
}

/** Transpose by scale steps. Nothing moves if any note would leave the keyboard, so chords never collapse at the edge. */
export function transposeInKey(notes: Note[], steps: number, rootPc: number, scale: number[]): Note[] {
  const moved = notes.map((n) => ({ ...n, pitch: stepInKey(n.pitch, steps, rootPc, scale) }));
  return moved.every((n) => n.pitch >= 0 && n.pitch <= 127) ? moved : notes;
}
export function transpose(notes: Note[], semitones: number): Note[] {
  const moved = notes.map((n) => ({ ...n, pitch: n.pitch + semitones }));
  return moved.every((n) => n.pitch >= 0 && n.pitch <= 127) ? moved : notes;
}

/** Turn the tune upside down without leaving the key: up two scale steps becomes down two. Turns around the first note. */
export function mirrorInKey(notes: Note[], rootPc: number, scale: number[]): Note[] {
  if (!notes.length) return [];
  const first = notes.reduce((a, n) => (n.startTick < a.startTick || (n.startTick === a.startTick && n.pitch < a.pitch) ? n : a));
  const axis = scaleRung(first.pitch, rootPc, scale).rung;
  return snapToScale(notes, rootPc, scale).map((n) => {
    let p = rungPitch(2 * axis - scaleRung(n.pitch, rootPc, scale).rung, rootPc, scale);
    while (p < 0) p += 12;
    while (p > 127) p -= 12;
    return { ...n, pitch: p };
  });
}

/** Notes struck together (or strummed: each start within a 16th of the last, all ringing at once), in time order, low to high. */
export function chordGroups(notes: Note[], gap = 24): Note[][] {
  const out: Note[][] = [];
  for (const n of [...notes].sort((a, b) => a.startTick - b.startTick || a.pitch - b.pitch)) {
    const g = out[out.length - 1];
    const last = g?.[g.length - 1];
    const rings = !!g && g.every((m) => m.startTick + m.lengthTicks > n.startTick + Math.min(gap, m.lengthTicks / 2) || m.startTick === n.startTick);
    if (g && last && n.startTick - last.startTick < gap && rings && !g.some((m) => m.pitch === n.pitch)) g.push(n);
    else out.push([n]);
  }
  return out.map((g) => g.sort((a, b) => a.pitch - b.pitch));
}

/** Every way to stack these notes in the same order of the hand: the lowest up an octave, again and again (and the other way). */
function inversions(pitches: number[], reach = 6): number[][] {
  const base = [...pitches].sort((a, b) => a - b);
  const all = [base];
  let up = base, down = base;
  for (let i = 0; i < reach; i++) {
    up = [...up.slice(1), up[0]! + 12 * Math.max(1, Math.ceil((up[up.length - 1]! - up[0]!) / 12))].sort((a, b) => a - b);
    down = [down[down.length - 1]! - 12 * Math.max(1, Math.ceil((down[down.length - 1]! - down[0]!) / 12)), ...down.slice(0, -1)].sort((a, b) => a - b);
    all.push(up, down);
  }
  return all.filter((v) => v[0]! >= 0 && v[v.length - 1]! <= 127);
}
/** total semitones the hands travel between two chords (each note to the nearest free finger, low to high) */
export function handTravel(a: number[], b: number[]): number {
  if (!a.length || !b.length) return 0;
  if (a.length === b.length) return a.reduce((s, p, i) => s + Math.abs(p - b[i]!), 0);
  const near = (from: number[], to: number[]) => from.reduce((s, p) => s + Math.min(...to.map((q) => Math.abs(p - q))), 0);
  return near(a, b) + near(b, a);
}

/** A lone low note under a chord is the bass: leave it where it is. */
function splitBass(g: Note[]): { bass: Note[]; hand: Note[] } {
  return g.length >= 3 && g[1]!.pitch - g[0]!.pitch >= 10 ? { bass: [g[0]!], hand: g.slice(1) } : { bass: [], hand: g };
}

/** Choose each chord's inversion so the hands move least from the one before. The first chord, single notes and bass notes stay. */
export function voiceLead(notes: Note[]): Note[] {
  const pitchOf = new Map<string, number>();
  let prev: number[] | null = null;
  for (const g of chordGroups(notes)) {
    const { hand } = splitBass(g);
    if (hand.length < 2) continue;
    const now = hand.map((n) => n.pitch);
    let best = now;
    if (prev) {
      const from = prev;
      for (const v of inversions(now)) if (handTravel(from, v) < handTravel(from, best)) best = v;
    }
    // keep each note on its own letter: the note that was the third stays the third
    const free = [...best];
    for (const n of hand) {
      const i = free.findIndex((p) => mod12(p) === mod12(n.pitch));
      pitchOf.set(n.id, free.splice(i, 1)[0]!);
    }
    prev = best;
  }
  return notes.map((n) => ({ ...n, pitch: pitchOf.get(n.id) ?? n.pitch }));
}

/** Drop the second-highest note of each chord by an octave: wide, open chords. */
export function openVoicing(notes: Note[]): Note[] {
  const drop = new Set<string>();
  for (const g of chordGroups(notes)) {
    const { hand } = splitBass(g);
    const n = hand[hand.length - 2];
    if (hand.length >= 3 && hand[hand.length - 1]!.pitch - hand[0]!.pitch <= 12 && n && n.pitch >= 12 && !g.some((m) => m.pitch === n.pitch - 12)) drop.add(n.id);
  }
  return notes.map((n) => (drop.has(n.id) ? { ...n, pitch: n.pitch - 12 } : n));
}

/** Add the seventh the key gives each plain triad (C → Cmaj7, G → G7 in C major). Other chords are left alone. */
export function addSevenths(notes: Note[], rootPc: number, scale: number[]): Note[] {
  const seven = sevenNote(scale);
  const added: Note[] = [];
  for (const g of chordGroups(notes)) {
    const name = nameChord(g.map((n) => n.pitch));
    if (!name || !["", "m", "dim"].includes(name.suffix)) continue;
    const root = 60 + name.rootPc;
    const { rung, off } = scaleRung(root, rootPc, seven);
    const pc = mod12(off === 0 ? rungPitch(rung + 6, rootPc, seven) : root + 10);
    const { hand } = splitBass(g);
    const top = hand[hand.length - 1]!;
    // inside the hand, just under the top note, or on top when the root is on top
    const low = hand[0]!.pitch;
    let pitch = low + mod12(pc - low);
    if (pitch > 127) pitch -= 12;
    if (!g.some((n) => n.pitch === pitch)) added.push({ ...top, id: newId("n"), pitch });
  }
  return [...notes, ...added];
}

/** The seven-note scale chords are built from (pentatonics, blues and chromatic borrow their parent key's). */
function sevenNote(scale: number[]): number[] {
  const s = sorted(scale);
  return s.length === 7 ? s : s.includes(3) && !s.includes(4) ? SCALES.minor! : SCALES.major!;
}

// ---------- a palette of chords for the key ----------
export interface PaletteChord { roman: string; rootPc: number; intervals: number[]; label: string; borrowed: boolean; /** often follows the previous chord */ next: boolean }
const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII"];
function romanOf(degree: number, iv: number[], prefix = ""): string {
  const minorish = iv[1] === 3;
  return prefix + (minorish ? ROMAN[degree]!.toLowerCase() : ROMAN[degree]!) + (iv[2] === 6 && minorish ? "°" : iv[2] === 8 ? "+" : "");
}

/** The key's own chords plus the ones songs borrow from its parallel key. `after` = the root of the chord before, to mark good next moves. */
export function chordPalette(key: string, rootPc: number, scaleName: string, opts: { sevenths?: boolean; after?: number | null } = {}): PaletteChord[] {
  const s = sevenNote(SCALES[scaleName] ?? SCALES.minor!);
  const minor = isMinorScale(scaleName);
  const out: PaletteChord[] = [];
  // strongest moves of the root: up a fourth, down a third, up a step, up a fifth
  const moves = [5, 9, 8, 2, 7];
  const add = (roman: string, root: number, intervals: number[], borrowed: boolean) => {
    const pc = mod12(root);
    if (out.some((c) => c.rootPc === pc && c.intervals.join() === intervals.join())) return;
    const name = nameChord(intervals.map((iv) => 48 + pc + iv), key, scaleName);
    out.push({ roman, rootPc: pc, intervals, label: name?.label ?? roman, borrowed, next: opts.after != null && moves.includes(mod12(pc - opts.after)) });
  };
  s.forEach((iv, d) => {
    const tone = (k: number) => s[(d + k) % 7]! + (d + k >= 7 ? 12 : 0) - iv;
    const chord = [0, tone(2), tone(4), ...(opts.sevenths ? [tone(6)] : [])];
    add(romanOf(d, chord), rootPc + iv, chord, false);
  });
  const borrow: Array<[string, number, number[]]> = minor
    ? [["IV", 5, [0, 4, 7, 10]], ["V", 7, [0, 4, 7, 10]], ["bII", 1, [0, 4, 7, 11]], ["I", 0, [0, 4, 7, 11]]]
    : [["iv", 5, [0, 3, 7, 10]], ["bVII", 10, [0, 4, 7, 10]], ["bVI", 8, [0, 4, 7, 11]], ["bIII", 3, [0, 4, 7, 11]], ["II", 2, [0, 4, 7, 10]], ["III", 4, [0, 4, 7, 10]]];
  for (const [roman, up, iv] of borrow) add(roman, rootPc + up, opts.sevenths ? iv : iv.slice(0, 3), true);
  return out;
}

/** Put a chord on the keyboard near the hand's last position (or around middle C). */
export function voiceNear(rootPc: number, intervals: number[], prev: number[] | null): number[] {
  const close = intervals.map((iv) => 60 + mod12(rootPc + iv)).sort((a, b) => a - b);
  const target = prev?.length ? prev : [60, 64, 67];
  const centre = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  let best = close, cost = Infinity;
  for (const v of inversions(close)) {
    if (v[v.length - 1]! - v[0]! > 14) continue;
    const c = handTravel(target, v) + Math.abs(centre(v) - centre(target)) * 0.5;
    if (c < cost) { cost = c; best = v; }
  }
  return best.map((p) => clamp(p, 0, 127));
}
