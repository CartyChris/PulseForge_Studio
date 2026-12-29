import { describe, expect, it } from "vitest";
import { createEmptyProject, ProjectSchema, type Project } from "../../shared/project";
import { addReturn } from "../../shared/returns";
import { applyCommand } from "./commands";
import { controlFor, learnTargets, LearnTargetSchema, type LearnTarget } from "./midi-map";

const song = (): Project => {
  let p = addReturn(applyCommand(createEmptyProject("t", 120), { type: "createTrack", name: "Drums", kind: "pattern", color: "#fff" }), "reverb");
  p = { ...p, channels: [ProjectSchema.shape.channels.parse([{ id: "k", name: "Keys", instrument: { type: "synth", synthId: "subtractive", presetId: "x" } }])[0]!] };
  return p;
};

describe("MIDI learn targets", () => {
  it("every control offered can be read, moved to both ends and the middle, and leaves a valid project", () => {
    const p = song();
    const all = learnTargets(p).flatMap((g) => g.items.map((i) => i.target)).filter((t) => t.kind !== "transport");
    expect(new Set(all.map((t) => t.kind))).toEqual(new Set(["macro", "volume", "pan", "send", "effect", "instrument"]));
    for (const t of all) {
      expect(LearnTargetSchema.parse(t)).toEqual(t);
      for (const v of [0, 0.5, 1]) {
        const q = controlFor(p, t)!.set(v);
        expect(() => ProjectSchema.parse(q)).not.toThrow();
        expect(Math.abs(controlFor(q, t)!.value - v), JSON.stringify(t)).toBeLessThanOrEqual(0.51); // stepped switches round
        if (t.kind === "volume" || t.kind === "pan" || t.kind === "macro") expect(controlFor(q, t)!.value).toBeCloseTo(v, 1);
      }
    }
  });
  it("finds the same-named channel in another song, and does nothing where there is none", () => {
    const a = song(), b = song();
    const drums = a.mixer.channels.find((c) => c.name === "Drums")!;
    const t: LearnTarget = { kind: "volume", id: drums.id, name: "Drums" };
    expect(controlFor(b, t)!.set(1).mixer.channels.find((c) => c.name === "Drums")!.volumeDb).toBe(12);
    expect(controlFor(createEmptyProject("e", 120), t)).toBeNull();
  });
});
