import { describe, expect, it } from "vitest";
import { addSevenths, chordGroups, chordPalette, handTravel, mirrorInKey, openVoicing, rungPitch, scaleRung, stepInKey, transpose, transposeInKey, voiceLead, voiceNear } from "./harmony";
import { nameChord } from "./chord-name";
import { SCALES, inScale } from "./time";
import type { Note } from "./project";

const n = (id: string, pitch: number, startTick = 0, lengthTicks = 96): Note => ({ id, pitch, startTick, lengthTicks, velocity: 0.8, pan: 0, probability: 1 });
const chord = (id: string, ps: number[], at = 0, len = 96) => ps.map((p, i) => n(`${id}${i}`, p, at, len));
const at = (notes: Note[], t: number) => notes.filter((x) => x.startTick === t).map((x) => x.pitch).sort((a, b) => a - b);
const major = SCALES.major!, minor = SCALES.minor!;

describe("moving in key", () => {
  it("climbs the scale and back in every key and scale", () => {
    for (const scale of Object.values(SCALES)) for (let root = 0; root < 12; root++) for (let p = 24; p < 100; p++) {
      const { rung, off } = scaleRung(p, root, scale);
      expect(rungPitch(rung, root, scale) + off).toBe(p);
      expect(off === 0).toBe(inScale(p, root, scale));
      if (off === 0) expect(stepInKey(p, scale.length, root, scale)).toBe(p + 12);
    }
  });
  it("moves a chord to the next chord of the key: C → Dm", () => {
    expect(transposeInKey(chord("a", [60, 64, 67]), 1, 0, major).map((x) => x.pitch)).toEqual([62, 65, 69]);
    expect(transposeInKey(chord("a", [60, 61]), -1, 0, major).map((x) => x.pitch)).toEqual([59, 60]); // the C# stays a semitone above
  });
  it("moves nothing rather than squash a chord against the end of the keyboard", () => {
    expect(transpose(chord("a", [120, 124, 127]), 1).map((x) => x.pitch)).toEqual([120, 124, 127]);
    expect(transposeInKey(chord("a", [0, 4, 7]), -1, 0, major).map((x) => x.pitch)).toEqual([0, 4, 7]);
  });
  it("mirrors in the key around the first note, and twice brings the tune back", () => {
    const tune = [60, 62, 64, 67].map((p, i) => n(`t${i}`, p, i * 96));
    const up = mirrorInKey(tune, 0, major);
    expect(up.map((x) => x.pitch)).toEqual([60, 59, 57, 53]);
    expect(mirrorInKey(up, 0, major).map((x) => x.pitch)).toEqual([60, 62, 64, 67]);
    expect(mirrorInKey([], 0, major)).toEqual([]);
  });
});

describe("chords by hand", () => {
  it("groups struck and strummed notes, not a run of 16ths", () => {
    expect(chordGroups(chord("a", [60, 64, 67]))).toHaveLength(1);
    expect(chordGroups([n("a", 60, 0), n("b", 64, 10), n("c", 67, 20)])).toHaveLength(1);
    expect(chordGroups([0, 1, 2, 3].map((i) => n(`r${i}`, 60 + i, i * 24, 24)))).toHaveLength(4);
  });
  it("picks the inversions with the least movement and keeps the first chord", () => {
    const song = [...chord("c", [60, 64, 67], 0), ...chord("f", [65, 69, 72], 96), ...chord("g", [67, 71, 74], 192), ...chord("a", [69, 72, 76], 288)];
    const led = voiceLead(song);
    expect(at(led, 0)).toEqual([60, 64, 67]);
    expect(at(led, 96)).toEqual([60, 65, 69]);
    for (const t of [96, 192, 288]) {
      expect(handTravel(at(led, t - 96), at(led, t))).toBeLessThanOrEqual(handTravel(at(song, t - 96), at(song, t)));
      expect(new Set(at(led, t).map((p) => p % 12))).toEqual(new Set(at(song, t).map((p) => p % 12)));
    }
    const travel = (x: Note[]) => [96, 192, 288].reduce((s, t) => s + handTravel(at(x, t - 96), at(x, t)), 0);
    expect(travel(led)).toBeLessThan(travel(song));
    expect(led.map((x) => x.id)).toEqual(song.map((x) => x.id));
    expect(at(voiceLead(led), 192)).toEqual(at(led, 192)); // already smooth: nothing changes
  });
  it("leaves bass notes and melodies alone when voice leading", () => {
    const song = [n("b1", 36, 0), ...chord("c", [60, 64, 67], 0), n("b2", 41, 96), ...chord("f", [77, 81, 84], 96), n("m", 90, 192)];
    const led = voiceLead(song);
    expect(led.find((x) => x.id === "b2")!.pitch).toBe(41);
    expect(led.find((x) => x.id === "m")!.pitch).toBe(90);
    expect(led.find((x) => x.id === "f0")!.pitch).toBeLessThan(72);
    expect(voiceLead([])).toEqual([]);
  });
  it("adds the seventh that belongs to the key", () => {
    const name = (c: Note[]) => nameChord(c.map((x) => x.pitch), "C", "major")!.label;
    expect(name(addSevenths(chord("c", [60, 64, 67]), 0, major))).toBe("Cmaj7");
    expect(name(addSevenths(chord("g", [55, 59, 62]), 0, major))).toBe("G7");
    expect(name(addSevenths(chord("b", [59, 62, 65]), 0, major))).toBe("Bm7b5");
    expect(name(addSevenths(chord("f", [57, 60, 65]), 0, major))).toBe("Fmaj7/A"); // inversions keep their bass
    expect(addSevenths(chord("x", [60, 64, 67, 70]), 0, major)).toHaveLength(4); // already has one
    expect(addSevenths([n("solo", 60)], 0, major)).toHaveLength(1);
  });
  it("opens a close voicing by dropping its second voice, once", () => {
    const open = openVoicing(chord("c", [60, 64, 67]));
    expect(at(open, 0)).toEqual([52, 60, 67]);
    expect(at(openVoicing(open), 0)).toEqual([52, 60, 67]);
  });
});

describe("chords that fit", () => {
  it("offers the key's seven chords, then borrowed ones, all spelled for the key", () => {
    const c = chordPalette("C", 0, "major");
    expect(c.filter((x) => !x.borrowed).map((x) => `${x.roman}:${x.label}`)).toEqual(["I:C", "ii:Dm", "iii:Em", "IV:F", "V:G", "vi:Am", "vii°:Bdim"]);
    expect(c.filter((x) => x.borrowed).map((x) => x.label)).toEqual(["Fm", "Bb", "Ab", "Eb", "D", "E"]);
    const m = chordPalette("C", 0, "minor", { sevenths: true });
    expect(m.slice(0, 7).map((x) => x.label)).toEqual(["Cm7", "Dm7b5", "Ebmaj7", "Fm7", "Gm7", "Abmaj7", "Bb7"]);
    expect(m.find((x) => x.roman === "V")!.label).toBe("G7");
  });
  it("works in every scale the studio has, and marks good next moves", () => {
    for (const s of Object.keys(SCALES)) {
      const c = chordPalette("D#", 3, s, { after: 3 });
      expect(c.length).toBeGreaterThan(8);
      expect(c.every((x) => x.label && x.intervals.length === 3)).toBe(true);
      expect(c.some((x) => x.next)).toBe(true);
    }
  });
  it("puts a chord near the last one", () => {
    const v = voiceNear(5, [0, 4, 7], [60, 64, 67]);
    expect(v).toEqual([60, 65, 69]);
    expect(voiceNear(0, [0, 3, 7], null)).toEqual([60, 63, 67]);
    expect(minor).toContain(3);
  });
});
