import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createEmptyProject, migrateProject } from "./project";

const saved = JSON.parse(readFileSync("e2e/old-songs/rnb-steel.json", "utf8")) as Record<string, unknown>;
const eqs = (p: ReturnType<typeof migrateProject>) => p.mixer.channels.flatMap((m) => m.effects).filter((f) => f.type === "eq3");
const trims = (p: ReturnType<typeof migrateProject>) => p.channels.flatMap((c) => (c.instrument.type === "synth" && c.instrument.params.trimDb ? [c.instrument.presetId] : []));

describe("a song from the first sound engine", () => {
  it("keeps the equalizer and the level its plucked strings had, once", () => {
    const p = migrateProject(saved);
    expect(p.soundVersion).toBe(2);
    expect(eqs(p).length).toBeGreaterThan(5);
    expect(eqs(p).every((f) => f.params.old === 1)).toBe(true);
    expect(trims(p)).toContain("harp-plucked");
    expect(migrateProject(JSON.parse(JSON.stringify(p)))).toEqual(p);
  });
  it("an effect added to it later is the new one, and so is everything in a new song", () => {
    const p = migrateProject(saved), master = p.mixer.channels[0]!;
    master.effects.push({ id: "new", type: "eq3", enabled: true, params: {} });
    expect(eqs(migrateProject(JSON.parse(JSON.stringify(p)))).find((f) => f.id === "new")!.params.old).toBeUndefined();
    expect(migrateProject(createEmptyProject())).toMatchObject({ soundVersion: 2 });
  });
});
