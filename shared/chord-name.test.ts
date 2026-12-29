import { describe, expect, it } from "vitest";
import { chordSpans, keySignature, KEY_LABELS, nameChord, pitchList, speakMidi, spellMidi, spellPc } from "./chord-name";
import type { Note } from "./project";

const n = (id: string, pitch: number, startTick: number, lengthTicks: number, extra: Partial<Note> = {}): Note =>
  ({ id, pitch, startTick, lengthTicks, velocity: 0.8, pan: 0, probability: 1, ...extra });
const label = (p: number[], key = "C", scale = "major") => nameChord(p, key, scale)?.label ?? null;
const SPELLED = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const QUALITIES: Record<string, number[]> = {
  "": [0, 4, 7], m: [0, 3, 7], dim: [0, 3, 6], aug: [0, 4, 8], sus4: [0, 5, 7], sus2: [0, 2, 7],
  "7": [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], "m(maj7)": [0, 3, 7, 11], "6": [0, 4, 7, 9], m6: [0, 3, 7, 9],
  dim7: [0, 3, 6, 9], m7b5: [0, 3, 6, 10], "7sus4": [0, 5, 7, 10], add9: [0, 4, 7, 14], "m(add9)": [0, 3, 7, 14], "6/9": [0, 4, 7, 9, 14],
  "9": [0, 4, 7, 10, 14], maj9: [0, 4, 7, 11, 14], m9: [0, 3, 7, 10, 14], "7b9": [0, 4, 7, 10, 13], "7#9": [0, 4, 7, 10, 15],
  "9sus4": [0, 5, 7, 10, 14], m11: [0, 3, 7, 10, 14, 17], "13": [0, 4, 7, 10, 14, 21], maj13: [0, 4, 7, 11, 14, 21], "5": [0, 7],
  "7#5": [0, 4, 8, 10], "maj7#11": [0, 4, 7, 11, 18],
};

describe("chord names", () => {
  it("names every quality on every root when the root is in the bass", () => {
    for (let root = 0; root < 12; root++) {
      for (const [suffix, iv] of Object.entries(QUALITIES)) {
        const got = nameChord(iv.map((i) => 48 + root + i), "C", "major");
        expect(got?.suffix, `${SPELLED[root]}${suffix}`).toBe(suffix);
        expect(got?.rootPc).toBe(root);
        expect(got?.label.includes("/") && suffix !== "6/9").toBe(false);
      }
    }
  });
  it("names every inversion with its bass, and keeps the root (unless another plain chord owns those notes)", () => {
    // the same notes really are two chords here; either reading is right
    const twins = new Set(["6", "m6", "m7", "m7b5", "sus2", "sus4", "aug", "dim7", "6/9", "add9", "9sus4", "7sus4", "m9", "maj9", "m11", "13", "maj13", "9", "maj7#11", "m(add9)", "7#5"]);
    for (let root = 0; root < 12; root++) {
      for (const [suffix, iv] of Object.entries(QUALITIES)) {
        for (let k = 1; k < iv.length; k++) {
          const notes = iv.map((i, j) => 48 + root + (i % 12) + (j === k ? -12 : 12));
          const got = nameChord(notes, "C", "major");
          expect(got, `${SPELLED[root]}${suffix} inversion ${k}`).not.toBeNull();
          expect(got!.bassPc).toBe((root + iv[k]!) % 12);
          if (!twins.has(suffix)) { expect(got!.rootPc).toBe(root); expect(got!.suffix).toBe(suffix); expect(got!.label).toContain("/"); }
        }
      }
    }
  });
  it("writes them the way a player would", () => {
    expect(label([60, 63, 67, 70], "C", "minor")).toBe("Cm7");
    expect(label([57, 60, 65], "F")).toBe("F/A");
    expect(label([55, 60, 62])).toBe("Gsus4");
    expect(label([58, 62, 65, 67, 72], "F")).toBe("Bb6/9");
    expect(label([63, 67, 70], "C", "minor")).toBe("Eb");
    expect(label([52, 57, 60, 67])).toBe("Am7/E");
    expect(label([54, 62, 69], "G")).toBe("D/F#");
    expect(label([56, 64, 71, 74], "A", "minor")).toBe("E7/G#"); // the third of E is G#, never Ab
    expect(label([60, 64, 67, 69])).toBe("C6");
    expect(label([57, 60, 64, 67])).toBe("Am7");
    expect(label([48, 62, 66, 69], "C")).toBe("D7/C");
    expect(label([53, 62, 66, 69], "D")).toBe("D/F"); // a plain chord over a foreign bass note… 
  });
  it("says nothing for one note, two notes that aren't a fifth, or no notes", () => {
    expect(label([])).toBeNull();
    expect(label([60, 72])).toBeNull();
    expect(label([60, 64])).toBeNull();
    expect(label([60, 67])).toBe("C5");
    expect(label([60, 61, 62])).toBeNull();
    expect(pitchList([62, 60, 61, 72], "C", "major")).toBe("C-Db-D");
  });
});

describe("spelling", () => {
  it("knows the key signatures, and never asks for more than six accidentals", () => {
    const sig = (k: string, s = "major") => keySignature(k, s);
    expect(["C", "G", "D", "A", "E", "B", "F#", "C#", "G#", "D#", "A#", "F"].map((k) => sig(k))).toEqual([0, 1, 2, 3, 4, 5, 6, -5, -4, -3, -2, -1]);
    expect(["A", "E", "B", "F#", "C#", "G#", "D#", "A#", "F", "C", "G", "D"].map((k) => sig(k, "minor"))).toEqual([0, 1, 2, 3, 4, 5, -6, -5, -4, -3, -2, -1]);
    expect(sig("D", "dorian")).toBe(0);
    expect(sig("G", "mixolydian")).toBe(0);
    expect(sig("E", "phrygian")).toBe(0);
    expect(sig("F", "lydian")).toBe(0);
  });
  it("gives the seven notes of every major and minor key seven different letters", () => {
    for (const [scale, ivs] of [["major", [0, 2, 4, 5, 7, 9, 11]], ["minor", [0, 2, 3, 5, 7, 8, 10]], ["dorian", [0, 2, 3, 5, 7, 9, 10]]] as const) {
      for (const [i, key] of ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"].entries()) {
        const names = ivs.map((iv) => spellPc(i + iv, key, scale));
        expect(new Set(names.map((x) => x[0])).size, `${key} ${scale}: ${names}`).toBe(7);
        expect(names.every((x) => x.length <= 2)).toBe(true);
      }
    }
  });
  it("follows the key: Eb in C minor, D# in E major, the raised seventh as a sharp in minor", () => {
    expect(spellPc(3, "C", "minor")).toBe("Eb");
    expect(spellPc(3, "E", "major")).toBe("D#");
    expect(spellPc(8, "A", "minor")).toBe("G#");
    expect(spellPc(10, "F", "major")).toBe("Bb");
    expect(label([61, 64, 67], "C")).toBe("C#dim");
    for (let pc = 0; pc < 12; pc++) for (const [k] of KEY_LABELS) for (const s of ["major", "minor", "blues", "chromatic"]) expect(spellPc(pc, k, s)).toMatch(/^[A-G][#b]?$/);
  });
  it("keeps the octave with the letter and reads names aloud", () => {
    expect(spellMidi(60, "C", "major")).toBe("C4");
    expect(spellMidi(59, "D#", "minor")).toBe("Cb4");
    expect(speakMidi(61, "D", "major")).toBe("C sharp 4");
    expect(speakMidi(63, "C", "minor")).toBe("E flat 4");
    expect(KEY_LABELS.find((k) => k[0] === "D#")![1]).toBe("D#/Eb");
  });
});

describe("chords over time", () => {
  const chord = (id: string, ps: number[], at: number, len: number, spread = 0) => ps.map((p, i) => n(`${id}${i}`, p, at + i * spread, len - i * spread));
  it("lists each change with its length and notes", () => {
    const s = chordSpans([...chord("a", [60, 64, 67], 0, 192), ...chord("b", [57, 60, 64], 192, 96), n("solo", 72, 400, 24)], "C", "major");
    expect(s.map((x) => [x.label, x.startTick, x.endTick])).toEqual([["C", 0, 192], ["Am", 192, 288]]);
    expect(s[1]!.noteIds.sort()).toEqual(["b0", "b1", "b2"]);
  });
  it("reads a strum as one chord from its first note", () => {
    const s = chordSpans(chord("a", [48, 55, 60, 64], 96, 192, 12), "C", "major");
    expect(s.map((x) => [x.label, x.startTick, x.endTick])).toEqual([["C", 96, 288]]);
  });
  it("ignores a small overlap between two chords", () => {
    const s = chordSpans([...chord("a", [60, 64, 67], 0, 100), ...chord("b", [65, 69, 72], 96, 96)], "C", "major");
    expect(s.map((x) => x.label)).toEqual(["C", "F"]);
  });
  it("counts a pulsed chord once, and a chord after a long rest again", () => {
    const pulse = [0, 48, 96, 144].flatMap((t) => chord(`p${t}`, [60, 63, 67], t, 24));
    const s = chordSpans([...pulse, ...chord("z", [60, 63, 67], 600, 48)], "C", "minor");
    expect(s.map((x) => [x.label, x.startTick, x.endTick])).toEqual([["Cm", 0, 168], ["Cm", 600, 648]]);
    expect(s[0]!.noteIds).toHaveLength(12);
  });
  it("hears a held bass under changing chords, and leaves out muted and slide notes", () => {
    const s = chordSpans([n("bass", 48, 0, 384), ...chord("a", [64, 67, 72], 0, 192), ...chord("b", [65, 69, 72], 192, 192),
      n("m", 61, 0, 384, { muted: true }), n("s", 62, 0, 384, { slide: true })], "C", "major");
    expect(s.map((x) => x.label)).toEqual(["C", "F/C"]);
  });
  it("copes with an empty part", () => { expect(chordSpans([], "C", "major")).toEqual([]); });
});
