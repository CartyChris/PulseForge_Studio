/** Chord names from pitches (Cm7, F/A, Gsus4, Bb6/9), with every note spelled for the song's key (Eb, not D#). */
import { NOTE_NAMES, SCALES } from "./time";

const mod12 = (n: number) => ((n % 12) + 12) % 12;

// ---------- spelling: notes as places on the circle of fifths (… Bb -2, F -1, C 0, G 1 …) ----------
const LETTERS = "FCGDAEB";
const LETTER_PC = [5, 0, 7, 2, 9, 4, 11];

function fifthsName(pos: number): string {
  const i = pos + 1;
  const acc = Math.floor(i / 7);
  return LETTERS[i - acc * 7]! + (acc > 0 ? "#".repeat(acc) : "b".repeat(-acc));
}
/** the place of this pitch class that lies in the 12 places starting at `from` */
const placeIn = (pc: number, from: number) => from + mod12(mod12(pc * 7) - from);

/** How many semitones above the matching major scale's tonic each mode starts. */
const MODE_OFFSET: Record<string, number> = { dorian: 2, phrygian: 4, lydian: 5, mixolydian: 7 };

/** "Eb" / "D#" / "F" → pitch class (0 when it isn't a note name). */
export function keyPc(key: string): number {
  const m = /^([A-G])(#|b)?/.exec(key.trim());
  if (!m) return 0;
  return mod12(LETTER_PC[LETTERS.indexOf(m[1]!)]! + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0));
}

export function isMinorScale(scale: string): boolean {
  const s = SCALES[scale] ?? SCALES.minor!;
  return s.includes(3) && !s.includes(4);
}

/** Sharps (+) or flats (-) in the key signature: C minor = -3, E major = 4. Six of either: F# major, but Eb minor. */
export function keySignature(key: string, scale: string): number {
  const minor = isMinorScale(scale);
  const major = keyPc(key) - (MODE_OFFSET[scale] ?? (minor ? 9 : 0));
  const pos = placeIn(mod12(major), -5);
  return pos === 6 && minor ? -6 : pos;
}

/** Name one pitch class the way the key writes it. */
export function spellPc(pc: number, key: string, scale: string): string {
  return fifthsName(placeInKey(pc, key, scale));
}
/** no double sharps or double flats */
const plain = (place: number) => (place > 12 ? place - 12 : place < -8 ? place + 12 : place);
function placeInKey(pc: number, key: string, scale: string): number {
  return plain(placeIn(pc, keySignature(key, scale) - (isMinorScale(scale) ? 3 : 5)));
}

/** "Eb4": the octave belongs to the letter, so B3 written as Cb is Cb4. */
export function spellMidi(midi: number, key: string, scale: string): string {
  const name = spellPc(midi, key, scale);
  const acc = (name.match(/#/g)?.length ?? 0) - (name.match(/b/g)?.length ?? 0);
  return `${name}${Math.floor((midi - acc) / 12) - 1}`;
}

/** For screen readers: "E flat 4". */
export function speakMidi(midi: number, key: string, scale: string): string {
  return spellMidi(midi, key, scale).replace(/^([A-G])([#b]*)(-?\d+)$/, (_m, l: string, a: string, o: string) =>
    `${l}${a[0] === "#" ? " sharp" : a[0] === "b" ? " flat" : ""} ${o}`);
}

// ---------- chord names ----------
/** [suffix, semitones above the root, how unusual (a lower number wins a tie), semitones → fifths where it isn't the usual spelling] */
type Shape = [suffix: string, ivs: number[], cost: number, spell?: Record<number, number>];
const SHAPES: Shape[] = [
  ["", [0, 4, 7], 0], ["m", [0, 3, 7], 0], ["dim", [0, 3, 6], 1], ["aug", [0, 4, 8], 1, { 8: 8 }],
  ["sus4", [0, 5, 7], 1], ["sus2", [0, 2, 7], 1.5],
  ["7", [0, 4, 7, 10], 1], ["maj7", [0, 4, 7, 11], 1], ["m7", [0, 3, 7, 10], 1], ["m(maj7)", [0, 3, 7, 11], 2],
  ["6", [0, 4, 7, 9], 2], ["m6", [0, 3, 7, 9], 2], ["dim7", [0, 3, 6, 9], 1, { 9: -9 }], ["m7b5", [0, 3, 6, 10], 1],
  ["7sus4", [0, 5, 7, 10], 2], ["7#5", [0, 4, 8, 10], 3, { 8: 8 }], ["7b5", [0, 4, 6, 10], 3], ["maj7#5", [0, 4, 8, 11], 3, { 8: 8 }],
  ["add9", [0, 2, 4, 7], 2], ["m(add9)", [0, 2, 3, 7], 2],
  ["6/9", [0, 2, 4, 7, 9], 2], ["m6/9", [0, 2, 3, 7, 9], 3],
  ["9", [0, 2, 4, 7, 10], 2], ["maj9", [0, 2, 4, 7, 11], 2], ["m9", [0, 2, 3, 7, 10], 2], ["9sus4", [0, 2, 5, 7, 10], 3],
  ["7b9", [0, 1, 4, 7, 10], 3], ["7#9", [0, 3, 4, 7, 10], 3, { 3: 9 }], ["7#11", [0, 4, 6, 7, 10], 4, { 6: 6 }], ["maj7#11", [0, 4, 6, 7, 11], 4, { 6: 6 }],
  ["m11", [0, 2, 3, 5, 7, 10], 3], ["maj9#11", [0, 2, 4, 6, 7, 11], 4, { 6: 6 }], ["9#11", [0, 2, 4, 6, 7, 10], 4, { 6: 6 }],
  ["13", [0, 2, 4, 7, 9, 10], 3], ["maj13", [0, 2, 4, 7, 9, 11], 3], ["m13", [0, 2, 3, 7, 9, 10], 4],
  // played without the fifth, as most hands do
  ["7", [0, 4, 10], 2], ["maj7", [0, 4, 11], 2], ["m7", [0, 3, 10], 2],
  ["9", [0, 2, 4, 10], 3], ["maj9", [0, 2, 4, 11], 3], ["m9", [0, 2, 3, 10], 3], ["13", [0, 4, 9, 10], 3], ["7b9", [0, 1, 4, 10], 4], ["7#9", [0, 3, 4, 10], 4, { 3: 9 }],
  ["5", [0, 7], 0],
];
const FIFTHS = [0, -5, 2, -3, 4, -1, -6, 1, -4, 3, -2, 5];
/** an upside-down reading (C6 heard as Am7/C) must be this much simpler to win */
const SLASH_COST = 3;
const SHAPE_BY_KEY = new Map<number, Shape>();
const maskOf = (pcs: Iterable<number>) => { let m = 0; for (const p of pcs) m |= 1 << mod12(p); return m; };
for (const s of SHAPES) { const k = maskOf(s[1]); if (!SHAPE_BY_KEY.has(k)) SHAPE_BY_KEY.set(k, s); }

export interface ChordName {
  /** "F/A" */
  label: string;
  rootPc: number;
  bassPc: number;
  /** "m7", "" for a plain major chord */
  suffix: string;
  /** its tones as semitones above the root */
  intervals: number[];
}

/** Root place on the circle of fifths: as the key writes it, but C#dim and G#m rather than Dbdim and Abm outside the key. */
function rootPlace(pc: number, suffix: string, key: string, scale: string): number {
  const pos = placeInKey(pc, key, scale);
  const inKey = (SCALES[scale] ?? []).includes(mod12(pc - keyPc(key)));
  if (inKey || !/^(m(?!aj)|dim)/.test(suffix)) return pos;
  return pos <= (/^(dim|m7b5)/.test(suffix) ? -1 : -4) ? pos + 12 : pos;
}

/** Name the chord these notes make; null for single notes, plain intervals and clusters with no usual name. */
export function nameChord(pitches: number[], key = "C", scale = "major"): ChordName | null {
  if (!pitches.length) return null;
  const pcs = [...new Set(pitches.map(mod12))];
  if (pcs.length < 2) return null;
  const bassPc = mod12(Math.min(...pitches));
  const read = (set: number[], bassInChord: boolean) => {
    let best: { rootPc: number; shape: Shape; cost: number } | null = null;
    for (const rootPc of set) {
      const shape = SHAPE_BY_KEY.get(maskOf(set.map((p) => p - rootPc)));
      if (!shape) continue;
      const cost = shape[2] + (bassInChord && rootPc !== bassPc ? SLASH_COST : 0);
      if (!best || cost < best.cost) best = { rootPc, shape, cost };
    }
    return best;
  };
  // the whole set first, then "a chord over another bass note" (D/C)
  const hit = read(pcs, true) ?? (pcs.length > 3 ? read(pcs.filter((p) => p !== bassPc), false) : null);
  if (!hit) return null;
  const [suffix, intervals, , spell] = hit.shape;
  const root = rootPlace(hit.rootPc, suffix, key, scale);
  let label = fifthsName(root) + suffix;
  if (bassPc !== hit.rootPc) {
    const iv = mod12(bassPc - hit.rootPc);
    const inChord = intervals.includes(iv);
    label += `/${fifthsName(plain(inChord ? root + (spell?.[iv] ?? FIFTHS[iv]!) : placeInKey(bassPc, key, scale)))}`;
  }
  return { label, rootPc: hit.rootPc, bassPc, suffix, intervals };
}

/** The notes of a cluster with no name, low to high: "C-Db-D". */
export function pitchList(pitches: number[], key: string, scale: string): string {
  const seen = new Set<number>();
  return [...pitches].sort((a, b) => a - b).filter((p) => !seen.has(mod12(p)) && seen.add(mod12(p))).map((p) => spellPc(p, key, scale)).join("-");
}

// ---------- chords over time ----------
export interface ChordSpan { startTick: number; endTick: number; noteIds: string[]; pitches: number[]; label: string; name: ChordName | null }
interface Sounding { id: string; pitch: number; startTick: number; lengthTicks: number; muted?: boolean; slide?: boolean }

/** Shorter than this (a 16th) while a chord is being strummed or let go belongs to that chord. */
const BLUR = 24;
/** The same chord hit again after a rest shorter than this (a beat) is still one entry. */
const REPEAT = 96;

/** The chords of a part, one entry per change. A strum, a small overlap or a pulsed chord counts once; longer silences leave gaps. */
export function chordSpans(notes: Sounding[], key: string, scale: string): ChordSpan[] {
  const live = notes.filter((n) => !n.muted && !n.slide);
  const starts = [...live].sort((a, b) => a.startTick - b.startTick);
  const times = [...new Set(live.flatMap((n) => [n.startTick, n.startTick + n.lengthTicks]))].sort((a, b) => a - b);
  type Raw = { startTick: number; endTick: number; notes: Sounding[]; mask: number; /** when its newest note began */ hit: number };
  const raw: Raw[] = [];
  let next = 0, on: Sounding[] = [];
  for (let i = 0; i + 1 < times.length; i++) {
    const t = times[i]!;
    on = on.filter((n) => n.startTick + n.lengthTicks > t);
    while (next < starts.length && starts[next]!.startTick <= t) on.push(starts[next++]!);
    if (!on.length) continue;
    const mask = maskOf(on.map((n) => n.pitch)), last = raw[raw.length - 1];
    const hit = on.some((n) => n.startTick === t) ? t : last?.hit ?? t;
    // an octave joining a strum adds no new note name: still the same moment
    if (last && last.endTick === t && last.mask === mask && hit === t && t - last.hit < BLUR) Object.assign(last, { endTick: times[i + 1]!, notes: [...on], hit });
    else raw.push({ startTick: t, endTick: times[i + 1]!, notes: [...on], mask, hit });
  }
  // strummed in (a subset that grows) goes to the chord that follows, a ragged ending to the chord before
  const inside = (a: number, b: number) => (a & b) === a;
  const out: Raw[] = [];
  let lead: number | null = null; // where a strum that hasn't fully arrived began
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i]!, after = raw[i + 1], prev = out[out.length - 1];
    const short = s.endTick - Math.max(s.startTick, s.hit) < BLUR;
    const touches = !!after && after.startTick === s.endTick;
    if (short && touches && (inside(s.mask, after.mask) && s.mask !== after.mask || (s.endTick - s.startTick < BLUR / 2 && inside(after.mask, s.mask) && !!prev && !inside(s.mask, prev.mask)))) {
      lead ??= s.startTick;
      continue;
    }
    if (short && prev && prev.endTick === s.startTick && inside(s.mask, prev.mask) && lead === null) { prev.endTick = s.endTick; continue; }
    const startTick = lead ?? s.startTick;
    lead = null;
    const low = Math.min(...s.notes.map((n) => n.pitch)) % 12;
    if (prev && startTick - prev.endTick < REPEAT && prev.mask === s.mask && Math.min(...prev.notes.map((n) => n.pitch)) % 12 === low) {
      prev.endTick = s.endTick;
      prev.notes = [...new Set([...prev.notes, ...s.notes])];
      continue;
    }
    out.push({ ...s, startTick });
  }
  const spans: ChordSpan[] = [];
  for (const s of out) {
    const pitches = s.notes.map((n) => n.pitch);
    const name = nameChord(pitches, key, scale);
    const pcs = new Set(pitches.map(mod12)).size;
    if (!name && pcs < 3) continue;
    spans.push({ startTick: s.startTick, endTick: s.endTick, noteIds: s.notes.map((n) => n.id), pitches, name, label: name?.label ?? pitchList(pitches, key, scale) });
  }
  return spans;
}

/** Key menu labels: "D#/Eb" (the project file keeps the sharp name). */
export const KEY_LABELS: Array<[value: string, label: string]> = NOTE_NAMES.map((n) => [n, n.includes("#") ? `${n}/${fifthsName(placeIn(keyPc(n), -5))}` : n]);
