import "fake-indexeddb/auto";
import { describe, it, expect } from "vitest";
import { PROJECT_TEMPLATES } from "./projects";
import { migrateProject, ProjectSchema, type Project } from "../../shared/project";
import { STARTER_SONGS } from "./starter-songs";
import { buildEventList } from "../engine/events";
import { SCALES, NOTE_NAMES } from "../../shared/time";

describe("project templates", () => {
  it("every template creates a valid project; the producer-built ones are complete songs", () => {
    for (const t of PROJECT_TEMPLATES) {
      const p = t.create();
      expect(() => ProjectSchema.parse(p), t.id).not.toThrow();
      expect(migrateProject(p), t.id).toEqual(p); // new sounds and effects: opening it again doesn't take it for an old song
      expect(p.soundVersion, t.id).toBe(2);
    }
    for (const id of ["screwed-tape", "sample-flip", "lofi-tape", "phonk-memphis"]) {
      const p = PROJECT_TEMPLATES.find((t) => t.id === id)!.create();
      expect(p.sections.length, id).toBeGreaterThanOrEqual(3);
      expect(p.clips.length, id).toBeGreaterThan(0);
    }
    const screwed = PROJECT_TEMPLATES.find((t) => t.id === "screwed-tape")!.create();
    expect(screwed.bpm).toBe(70);
    const flip = PROJECT_TEMPLATES.find((t) => t.id === "sample-flip")!.create();
    // drums + bass only: room for the sample
    expect(flip.channels.every((c) => c.instrument.type === "drum-sound" || /bass|808/i.test(c.instrument.type === "synth" ? c.instrument.presetId : ""))).toBe(true);
  });
});

describe("finished songs", () => {
  const songs = STARTER_SONGS.map((s) => [s, PROJECT_TEMPLATES.find((t) => t.id === s.id)!.create()] as const);
  const minutes = (p: Project) => buildEventList(p).endTick / 96 / p.bpm;

  it("are complete: a minute and a half to three, an intro, a big moment and an outro, markers and moves", () => {
    for (const [s, p] of songs) {
      if (s.id !== "screwed-tape") expect(minutes(p), s.id).toBeLessThan(3); // slowed down: it takes its time
      expect(minutes(p), s.id).toBeGreaterThan(1.4);
      const names = p.sections.map((x) => x.name).join(" ");
      expect(names, s.id).toMatch(/^Intro.*(Hook|Chorus|Drop|B).*Outro$/);
      if (/Hook|Chorus|Drop/.test(names)) expect(p.markers.length, s.id).toBeGreaterThan(0);
      expect(p.clips.some((c) => c.kind === "automation"), s.id).toBe(true);
      expect(p.key).toBe(s.spec.key ?? p.key);
    }
  });
  it("keep every note in the song's key", () => {
    for (const [s, p] of songs) {
      const root = (NOTE_NAMES as readonly string[]).indexOf(p.key), scale = SCALES[p.scale]!;
      for (const n of buildEventList(p).notes) for (const pitch of [n.pitch, ...(n.slides ?? []).map((x) => x.pitch)]) expect(scale, `${s.id} note ${pitch}`).toContain((((pitch - root) % 12) + 12) % 12);
    }
  });
  it("have no stuck note: nothing rings longer than four bars", () => {
    for (const [s, p] of songs) for (const n of buildEventList(p).notes) expect(n.durTicks, s.id).toBeLessThanOrEqual(4 * 384);
  });
  it("say what they are in one line, look different from each other and are the same every time", () => {
    expect(new Set(songs.map(([s]) => s.cover.join())).size).toBe(songs.length);
    for (const [s, p] of songs) {
      expect(s.description.length, s.id).toBeLessThan(100);
      const played = (x: Project) => JSON.stringify(buildEventList(x).notes.map((n) => [n.tick, n.pitch, n.velocity]));
      expect(played(PROJECT_TEMPLATES.find((t) => t.id === s.id)!.create()) === played(p), s.id).toBe(true);
    }
  });
  it("closed hats cut open ones; modern trap and drill slide their 808s", () => {
    for (const [s, p] of songs) {
      const hats = p.channels.filter((c) => c.instrument.type === "drum-sound" && /hat-(open|closed)$/.test(c.instrument.soundId));
      for (const h of hats) expect(h.chokeGroup, s.id).toBe(1);
    }
    for (const id of ["trap-140", "uk-drill"]) expect(buildEventList(songs.find(([s]) => s.id === id)![1]).notes.some((n) => n.slides?.length), id).toBe(true);
  });
  it("the drum rack is still there for an empty start", () => {
    const p = PROJECT_TEMPLATES.find((t) => t.id === "beat-rack")!.create();
    expect(p.channels).toHaveLength(6);
    expect(p.clips).toHaveLength(0);
  });
});
