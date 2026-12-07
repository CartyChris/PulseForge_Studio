import { describe, it, expect } from "vitest";
import { planToSpec, parseLocalPlan, fitBpm, localPlanSystem, LOCAL_PLAN_SCHEMA, type LocalPlan } from "./local-plan";
import { GENRES, GENRE_IDS } from "./producer";

const base: LocalPlan = {
  genre: "trap", title: "Neon Ritual", mood: "dark menacing", bpm: 142, key: "F", scale: "minor", length: "standard",
  bass: "808", chords: "pad", melody: "bells", space: "medium", swing: "none", sidechain: false,
};

describe("on-device plan → spec", () => {
  it("passes an in-template plan through unchanged (negative control)", () => {
    const { spec, notes } = planToSpec(base, "dark trap beat");
    expect(notes).toEqual([]);
    expect(spec).toMatchObject({ genre: "trap", bpm: 142, key: "F", scale: "minor", title: "Neon Ritual" });
    expect(spec.styles).toEqual({ bass: "808", chords: "pad", melody: "bells" });
  });

  it("folds tempo, key, scale and styles back into the genre template", () => {
    const { spec, notes } = planToSpec({ ...base, bpm: 70, key: "E", scale: "lydian" as never, bass: "dembow", melody: "lead" }, "dark trap beat");
    expect(spec.bpm).toBe(140); // half-time reading doubled into 130–150
    expect(GENRES.trap.keys).toContain(spec.key!);
    expect(GENRES.trap.scales).toContain(spec.scale!);
    expect(spec.styles.bass).toBe("808"); // dembow is not a trap bass
    expect(spec.styles.melody).toBe("lead"); // lead is a hip-hop melody style: allowed
    expect(notes.join(" ")).toMatch(/tempo 70 → 140/);
  });

  it("what the person typed beats the model", () => {
    const { spec } = planToSpec({ ...base, genre: "house", bpm: 124, key: "A" }, "trap beat 150 bpm in C# minor");
    expect(spec).toMatchObject({ genre: "trap", bpm: 150, key: "C#", scale: "minor" });
  });

  it("a genre chip is pinned even against the model and the prompt", () => {
    const { spec, notes } = planToSpec({ ...base, genre: "trap", bpm: 142 }, "something chill", { pinnedGenre: "house" });
    expect(spec.genre).toBe("house");
    expect(spec.bpm).toBeGreaterThanOrEqual(GENRES.house.bpm[0]);
    expect(spec.bpm).toBeLessThanOrEqual(GENRES.house.bpm[1]);
    expect(notes[0]).toMatch(/kept House/);
  });

  it("every genre's own template values survive the clamp", () => {
    for (const g of GENRE_IDS) {
      const t = GENRES[g];
      const { spec, notes } = planToSpec({ ...base, genre: g, bpm: t.bpm[0], key: t.keys[0]!, scale: t.scales[0]!, bass: t.bass, chords: t.chords, melody: t.melody }, "a beat");
      expect(notes, g).toEqual([]);
      expect(spec.genre).toBe(g);
    }
  });

  it("swing is capped for four-on-the-floor forms", () => {
    expect(planToSpec({ ...base, genre: "techno", bpm: 130, key: "A", scale: "minor", bass: GENRES.techno.bass, chords: GENRES.techno.chords, melody: GENRES.techno.melody, swing: "heavy" }, "x").spec.swing).toBeLessThanOrEqual(0.25);
    expect(planToSpec({ ...base, swing: "heavy" }, "x").spec.swing).toBeGreaterThanOrEqual(0.45);
  });

  it("survives junk: prose around the JSON, missing fields, hostile strings", () => {
    const p = parseLocalPlan('Sure! ```json\n{"genre":"lofi","title":"<script>x</script>","bpm":"80"}\n``` enjoy');
    const { spec } = planToSpec(p, "chill study beat");
    expect(spec.genre).toBe("lofi");
    expect(spec.title).not.toMatch(/[<>]/);
    expect(() => parseLocalPlan("no plan here")).toThrow(/did not answer/);
  });

  it("sidechain pumping and loop length stay sensible", () => {
    expect(planToSpec({ ...base, sidechain: true }, "dark trap").spec.mix.sidechain).toBe(false);
    expect(planToSpec({ ...base, genre: "house", bpm: 124, key: "A", scale: "minor", bass: GENRES.house.bass, chords: GENRES.house.chords, melody: GENRES.house.melody, sidechain: true }, "x").spec.mix.sidechain).toBe(true);
    expect(planToSpec({ ...base, sidechain: true }, "trap with sidechain pumping").spec.mix.sidechain).toBe(true);
    expect(planToSpec({ ...base, length: "short" }, "dark trap").spec.length).toBe("standard");
    expect(planToSpec({ ...base, length: "standard" }, "a short trap loop").spec.length).toBe("short");
  });

  it("fitBpm folds double-time readings too", () => {
    expect(fitBpm(280, [130, 150])).toBe(140);
    expect(fitBpm(100, [160, 176])).toBe(160);
    expect(fitBpm(NaN, [80, 100])).toBe(90);
  });

  it("the prompt names every genre with its tempo range and the schema covers every field", () => {
    const sys = localPlanSystem();
    for (const g of GENRE_IDS) expect(sys).toContain(`- ${g}: `);
    expect(localPlanSystem("dnb")).toMatch(/genre is fixed: dnb/);
    expect(LOCAL_PLAN_SCHEMA.required.length).toBe(Object.keys(LOCAL_PLAN_SCHEMA.properties).length);
  });
});
