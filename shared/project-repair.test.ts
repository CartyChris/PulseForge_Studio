import { describe, expect, it } from "vitest";
import { createEmptyProject, forSaving, migrateProject, neededVersion, NoteSchema, ProjectSchema, StepSchema, type Project } from "./project";
import { repairProject } from "./project-repair";

const made: Project = migrateProject({
  ...createEmptyProject("Mine", 90),
  channels: [{ id: "c1", name: "Keys", instrument: { type: "synth", synthId: "piano", presetId: "piano-soft" } }, { id: "c2", name: "Kick", instrument: { type: "drum-sound", kitId: "k", soundId: "k/kick" } }],
  patterns: [{ id: "p1", name: "A", notes: { c1: [{ id: "n1", pitch: 60, startTick: 0, lengthTicks: 24 }, { id: "n2", pitch: 64, startTick: 24, lengthTicks: 24 }] }, steps: { c2: [{ index: 0 }, { index: 4 }] } }],
  tracks: [{ id: "t1", name: "T" }],
  clips: [{ id: "k1", trackId: "t1", kind: "pattern", patternId: "p1", startTick: 0, lengthTicks: 384 }],
  mixer: { channels: [{ id: "master", name: "Master", kind: "master", effects: [{ id: "fx1", type: "reverb" }, { id: "fx2", type: "limiter" }] }] },
});
const song = (): Project => structuredClone(made);
const broken = (edit: (p: any) => void) => { const p = structuredClone(song()); edit(p); return JSON.parse(JSON.stringify(p)) as unknown; };

describe("a song with one bad value", () => {
  it("is refused by the format itself, but opens with only that value put right", () => {
    const bad = broken((p) => { p.bpm = 520; p.patterns[0].notes.c1[0].pitch = 200; p.patterns[0].notes.c1[1].startTick = NaN; p.channels[0].volumeDb = -Infinity; p.mixer.channels[0].effects[0].type = "from-the-future"; p.clips[0].gainDb = 99; });
    expect(() => migrateProject(bad)).toThrow();
    const r = repairProject(bad)!;
    expect(r.repaired).toBe(true);
    expect(r.project.bpm).toBe(400);
    expect(r.project.patterns[0]!.notes.c1!.map((n) => [n.id, n.pitch])).toEqual([["n1", 127]]);
    expect(r.project.channels.map((c) => c.volumeDb)).toEqual([0, 0]);
    expect(r.project.mixer.channels[0]!.effects.map((e) => e.id)).toEqual(["fx2"]);
    expect(r.project.clips[0]!.gainDb).toBe(24);
    expect(r.project.patterns[0]!.steps.c2).toHaveLength(2);
  });
  it("rounds numbers that must be whole, and changes nothing in a good song", () => {
    const r = repairProject(broken((p) => { p.patterns[0].notes.c1[0].pitch = 61.4; }))!;
    expect(r.project.patterns[0]!.notes.c1![0]!.pitch).toBe(61);
    expect(repairProject(song())).toEqual({ project: song(), repaired: false });
  });
  it("gives up on things that aren't songs, and on songs from a newer studio", () => {
    for (const x of [null, 7, "x", [], {}, { mixer: 3 }, { ...song(), schemaVersion: 99, bpm: -1 }]) expect(repairProject(x)).toBeNull();
  });
});

describe("the format number a song is written with", () => {
  it("stays 1 for a song studio 2.0 can hold, so it still opens there", () => {
    expect(neededVersion(song())).toBe(1);
    expect(forSaving(song()).schemaVersion).toBe(1);
    expect(migrateProject(forSaving(song()))).toEqual(song());
  });
  const uses: Array<[string, (p: any) => void]> = [
    ["muted note", (p) => { p.patterns[0].notes.c1[0].muted = true; }], ["slide", (p) => { p.patterns[0].notes.c1[0].slide = true; }],
    ["ratchet", (p) => { p.patterns[0].steps.c2[0].ratchet = 3; }], ["step pitch", (p) => { p.patterns[0].steps.c2[0].pitch = 2; }], ["step pan", (p) => { p.patterns[0].steps.c2[0].pan = 0.5; }], ["every", (p) => { p.patterns[0].steps.c2[0].every = [1, 2]; }],
    ["row length", (p) => { p.patterns[0].channelLengths = { c2: 12 }; }], ["choke", (p) => { p.channels[1].chokeGroup = 1; }], ["zones", (p) => { p.channels[1].instrument = { type: "sampler", assetId: null, params: { zones: [] } }; }],
    ["new effect", (p) => { p.mixer.channels[0].effects[0].type = "eq8"; }], ["effect mix", (p) => { p.mixer.channels[0].effects[0].mix = 0.5; }], ["effect sync", (p) => { p.mixer.channels[0].effects[0].sync = { time: "1/8" }; }],
    ["live page", (p) => { p.live = { columns: [], scenes: [] }; }],
  ];
  it("is 2 as soon as it uses anything studio 2.0 would drop", () => {
    for (const [what, edit] of uses) {
      const p = ProjectSchema.parse(broken(edit));
      expect(neededVersion(p), what).toBe(2);
      expect(migrateProject(JSON.parse(JSON.stringify(forSaving(p)))), what).toEqual(p);
    }
  });
  it("knows about every optional field: a new one must be added to neededVersion first", () => {
    const optional = (s: { shape: Record<string, { isOptional(): boolean; safeParse(v: unknown): { success: boolean; data?: unknown } }> }) => Object.entries(s.shape).filter(([, f]) => { const r = f.safeParse(undefined); return r.success && r.data === undefined; }).map(([k]) => k);
    expect(optional(NoteSchema)).toEqual(["muted", "slide"]);
    expect(optional(StepSchema)).toEqual(["ratchet", "pitch", "pan", "every"]);
  });
});
