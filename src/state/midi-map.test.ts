import { describe, expect, it } from "vitest";
import { createEmptyProject, ProjectSchema, type Project } from "../../shared/project";
import { addReturn } from "../../shared/returns";
import { applyCommand } from "./commands";
import { controlFor, learnTargets, LearnTargetSchema, targetName, type LearnTarget } from "./midi-map";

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
  it("offers the Live page's scenes, slots and stops by place once there is a grid", () => {
    const p = song();
    expect(learnTargets(p).some((g) => g.group === "Live")).toBe(false);
    const live = { quantize: "1" as const, columns: [{ id: "c", name: "Drums", color: "#fff", channelIds: [] }], scenes: [{ id: "a", name: "A", slots: {} }, { id: "b", name: "B", slots: {} }] };
    const items = learnTargets({ ...p, live }).find((g) => g.group === "Live")!.items;
    expect(items.map((i) => i.label)).toEqual(["Live: scene 1", "Live: scene 2", "Live: stop column 1", "Live: stop everything", "Live: column 1, scene 1", "Live: column 1, scene 2"]);
    for (const i of items) { expect(LearnTargetSchema.parse(i.target)).toEqual(i.target); expect(controlFor(p, i.target)).toBeNull(); }
  });
  it("knows the newer effects, their dry/wet, tempo sync and Forge, and calls controls by the names on screen", () => {
    let p = song();
    const drums = p.mixer.channels.find((c) => c.name === "Drums")!;
    for (const effectType of ["eq8", "ott", "delay"] as const) p = applyCommand(p, { type: "addEffect", mixerChannelId: drums.id, effectType, params: {} });
    p = { ...p, channels: p.channels.map((c) => ({ ...c, instrument: { type: "synth" as const, synthId: "forge", presetId: "", params: {} } })) };
    const items = learnTargets(p).flatMap((g) => g.items), find = (label: string) => items.find((i) => i.label === label)!.target;
    const mix = find("Drums OTT (up + down multiband): Mix (dry to wet)");
    expect(controlFor(controlFor(p, mix)!.set(0.25), mix)!.value).toBeCloseTo(0.25);
    const time = find("Drums Delay: Time (s)"), moved = controlFor(p, time)!.set(0.5).mixer.channels.find((c) => c.id === drums.id)!.effects.find((e) => e.type === "delay")!;
    expect(moved.sync).toBeUndefined(); // turning the knob takes it off the tempo, or nothing would be heard
    expect(targetName(find("Keys: Filter 1 cutoff (Hz)"))).toBe("Keys: Filter 1 cutoff (Hz)");
    expect(items.length).toBeLessThan(350); // the EQ and the shaper offer what is in use, not every number they store
  });
  it("finds the same-named channel in another song, and does nothing where there is none", () => {
    const a = song(), b = song();
    const drums = a.mixer.channels.find((c) => c.name === "Drums")!;
    const t: LearnTarget = { kind: "volume", id: drums.id, name: "Drums" };
    expect(controlFor(b, t)!.set(1).mixer.channels.find((c) => c.name === "Drums")!.volumeDb).toBe(12);
    expect(controlFor(createEmptyProject("e", 120), t)).toBeNull();
  });
});
