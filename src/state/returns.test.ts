import { describe, expect, it } from "vitest";
import { addReturn, isReturn, setSend } from "../../shared/returns";
import { createEmptyProject, ProjectSchema } from "../../shared/project";
import { applyCommand } from "./commands";
import { automateControl, automationReadout, automationTargets, targetKey } from "./automation-targets";
import { tempoOf, tempoToNorm } from "../../shared/tempo";

describe("shared reverb and delay", () => {
  it("adds a valid bus, sends to it, and turning the send down removes it", () => {
    let p = addReturn(applyCommand(createEmptyProject("t", 120), { type: "createTrack", name: "Keys", kind: "pattern", color: "#fff" }), "delay");
    const bus = p.mixer.channels.find(isReturn)!;
    expect(bus.effects[0]!.params.time).toBeCloseTo(0.375); // dotted eighth at 120
    const from = p.mixer.channels.find((c) => c.kind === "track")!.id;
    p = setSend(setSend(p, from, bus.id, -12), from, bus.id, -6);
    expect(p.mixer.channels.find((c) => c.id === from)!.sends).toEqual([{ toChannelId: bus.id, levelDb: -6, preFader: false }]);
    expect(() => ProjectSchema.parse(p)).not.toThrow();
    expect(setSend(p, from, bus.id, -60).mixer.channels.find((c) => c.id === from)!.sends).toEqual([]);
    expect(addReturn(p, "delay").mixer.channels.at(-1)!.name).toBe("Delay 2");
  });
});

describe("automate a control", () => {
  it("makes one clip per control, starting at its current value", () => {
    const p = addReturn(createEmptyProject("t", 120), "reverb");
    const t = automationTargets(p).find((c) => c.label.includes("Reverb") && c.target.kind === "effect-param")!;
    const made = automateControl(p, t.target, 0.4);
    expect(() => ProjectSchema.parse(made.project)).not.toThrow();
    expect(made.project.clips[0]).toMatchObject({ kind: "automation", lengthTicks: 384 * 4 });
    expect(targetKey(made.project.clips[0]!.automationTarget!)).toBe(t.key);
    expect(automateControl(made.project, t.target, 0.9)).toMatchObject({ existing: true, clipId: made.clipId });
  });
  it("the tempo can be automated too, starting at the song's own", () => {
    const p = createEmptyProject("t", 93), t = automationTargets(p).find((c) => c.target.kind === "bpm")!;
    expect(t.label).toBe("Tempo");
    const made = automateControl(p, t.target, tempoToNorm(p.bpm)).project;
    expect(tempoOf(made).bpm).toBeCloseTo(93, 9);
    expect(automationReadout(made, t.target, tempoToNorm(93))).toBe("93 BPM");
  });
});
