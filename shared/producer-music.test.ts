import { describe, expect, it } from "vitest";
import { buildProduction, GENRE_IDS, ProductionSpecSchema, type PitchedNote, type Production } from "./producer";
import { SCALES, TICKS_PER_STEP } from "./time";

const SEEDS = [1, 2, 3, 42, 777, 90210];
const make = (genre: string, seed: number, more: object = {}) => buildProduction(ProductionSpecSchema.parse({ genre, seed, ...more }));
const each = (f: (p: Production, name: string) => void) => { for (const g of GENRE_IDS) for (const s of SEEDS) f(make(g, s), `${g} seed ${s}`); };
const notesOf = (p: Production, role: string) => p.parts.filter((x) => x.role === role).map((x) => ({ part: x, notes: x.notes! }));

describe("tunes", () => {
  it("never hammer one note, move over at least a third and stay where they can be sung", () => {
    each((p, name) => {
      for (const { notes } of notesOf(p, "melody")) {
        let run = 1;
        for (let i = 1; i < notes.length; i++) { run = notes[i]!.pitch === notes[i - 1]!.pitch ? run + 1 : 1; expect(run, `${name}: ${notes.map((n) => n.pitch).join(" ")}`).toBeLessThanOrEqual(3); }
        const pitches = notes.map((n) => n.pitch);
        expect(Math.max(...pitches) - Math.min(...pitches), name).toBeGreaterThanOrEqual(4);
        expect(Math.max(...pitches), name).toBeLessThanOrEqual(91);
      }
    });
  });
  it("have a sensible number of notes: 1 to 16 a bar, and room to breathe", () => {
    each((p, name) => {
      for (const { part, notes } of notesOf(p, "melody")) {
        const perBar = notes.length / (part.lengthSteps / 16);
        expect(perBar, name).toBeGreaterThanOrEqual(1);
        expect(perBar, name).toBeLessThanOrEqual(16);
      }
    });
  });
  it("differ from genre to genre and from seed to seed", () => {
    const tune = (g: string, s: number) => notesOf(make(g, s), "melody").map((x) => x.notes.map((n) => `${n.pitch}@${n.startTick}`).join(" ")).join("|");
    expect(new Set(GENRE_IDS.map((g) => tune(g, 5))).size).toBe(GENRE_IDS.length);
    expect(new Set(SEEDS.map((s) => tune("trap", s))).size).toBe(SEEDS.length);
  });
  it("a section can have a tune of its own", () => {
    const own = [{ degree: 4, step: 0, length: 4 }, { degree: 2, step: 10, length: 4 }];
    const p = make("pop", 1, { sections: [{ name: "Verse", role: "verse", bars: 4, energy: 0.6, motif: own }, { name: "Chorus", role: "chorus", bars: 4, energy: 1 }] });
    const verse = notesOf(p, "melody").find((x) => x.part.section === "Verse")!.notes;
    for (const n of verse) expect([0, 10]).toContain((n.startTick / TICKS_PER_STEP) % 32);
    expect(notesOf(p, "melody").find((x) => x.part.section === "Chorus")!.notes.length).toBeGreaterThan(verse.length);
  });
});

describe("bass", () => {
  it("slides only bend a note that is ringing, stay in key and in range", () => {
    let slides = 0;
    each((p, name) => {
      const scale = SCALES[p.spec.harmonyScale]!;
      for (const { notes } of notesOf(p, "bass")) for (const s of notes.filter((n) => n.slide)) {
        slides++;
        const under = notes.filter((n: PitchedNote) => !n.slide && n.startTick <= s.startTick && s.startTick < n.startTick + n.lengthTicks);
        expect(under.length, `${name} slide at ${s.startTick}`).toBeGreaterThan(0);
        expect(scale).toContain((((s.pitch - p.spec.rootPc) % 12) + 12) % 12);
      }
    });
    expect(slides).toBeGreaterThan(50);
    for (const s of SEEDS) expect(notesOf(make("drill", s), "bass").some((x) => x.notes.some((n) => n.slide)), `drill seed ${s} has slides`).toBe(true);
    expect(notesOf(make("house", 1), "bass").some((x) => x.notes.some((n) => n.slide))).toBe(false);
  });
});

describe("drums", () => {
  const drums = (p: Production) => p.parts.filter((x) => x.drums);
  it("trap hats roll inside the step, and the four-bar loop turns around on its last pass only", () => {
    const p = make("trap", 4), hook = drums(p).find((x) => x.section === "Hook")!;
    expect(hook.lengthSteps).toBe(64);
    expect(hook.drums!["hat-closed"]!.some((h) => (h.ratchet ?? 1) > 1)).toBe(true);
    const turn = Object.values(hook.drums!).flat().filter((h) => h.every);
    expect(turn.length).toBeGreaterThan(0);
    for (const h of turn) expect(h.every).toEqual([2, 2]); // 8 bars = the loop twice
  });
  it("a build empties out right before the drop and climbs on the way", () => {
    const p = make("house", 3), build = drums(p).find((x) => x.section === "Build")!, end = build.lengthSteps;
    for (const [role, hits] of Object.entries(build.drums!)) for (const h of hits) expect(h.index, role).toBeLessThan(end - 2);
    expect(build.drums!.kick!.every((h) => h.index < end - 16)).toBe(true);
    const snare = build.drums!.snare!;
    expect(snare[snare.length - 1]!.pitch).toBeGreaterThan(3);
    expect(snare[snare.length - 1]!.velocity).toBeGreaterThan(snare[0]!.velocity);
  });
  it("hits stay playable: at most 24 a beat over all sounds, never two of one sound at the same moment", () => {
    each((p, name) => {
      for (const part of drums(p)) {
        const perBeat = new Map<number, number>();
        for (const [role, hits] of Object.entries(part.drums!)) {
          expect(new Set(hits.map((h) => `${h.index}:${h.micro}`)).size, `${name} ${role}`).toBe(hits.length);
          for (const h of hits) perBeat.set(h.index >> 2, (perBeat.get(h.index >> 2) ?? 0) + (h.ratchet ?? 1));
        }
        expect(Math.max(...perBeat.values()), `${name} ${part.section}`).toBeLessThanOrEqual(24);
      }
    });
  });
});
