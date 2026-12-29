import { describe, expect, it } from "vitest";
import { describeChanges, projectThumb, removedCount, stepLabel } from "./project-diff";
import { createEmptyProject, type Clip, type Note, type Project } from "./project";

const note = (id: string, pitch = 60, startTick = 0): Note => ({ id, pitch, startTick, lengthTicks: 24, velocity: 0.8, pan: 0, probability: 1 });
const clip = (id: string, startTick: number): Clip => ({ id, trackId: "t1", kind: "pattern", patternId: "p1", startTick, lengthTicks: 384, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [] });
function song(): Project {
  return {
    ...createEmptyProject("Night Drive", 140),
    channels: [{ id: "c1", name: "Melody 2", color: "#ff0000", instrument: { type: "synth", synthId: "pad", presetId: "pad-strings", params: {} }, volumeDb: 0, pan: 0, muted: false, soloed: false, mixerChannelId: null }],
    patterns: [{ id: "p1", name: "Hook", color: "#00ff00", lengthSteps: 16, steps: {}, notes: { c1: [note("a")] }, swing: 0 }],
    tracks: [{ id: "t1", name: "Lead", color: "#0000ff", kind: "pattern", height: 56, muted: false, soloed: false, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null }],
    clips: [clip("k1", 0), clip("k2", 384)],
  };
}
const withNotes = (p: Project, notes: Note[]): Project => ({ ...p, patterns: [{ ...p.patterns[0]!, notes: { c1: notes } }] });

describe("changes in plain words", () => {
  it("counts notes per part, tempo and moved clips", () => {
    const a = song();
    const b = { ...withNotes(a, [note("a"), ...Array.from({ length: 12 }, (_, i) => note(`n${i}`, 60 + i))]), bpm: 145, clips: [clip("k1", 768), clip("k2", 1152)] };
    const text = describeChanges(a, b);
    expect(text).toContain("empo 140→145");
    expect(text).toContain("+12 notes in Melody 2");
    expect(text).toContain("2 clips moved");
  });
  it("names single undo steps as actions", () => {
    const a = song();
    expect(stepLabel(a, withNotes(a, [note("a"), note("b"), note("c"), note("d"), note("e")]))).toBe("Add 4 notes in Melody 2");
    expect(stepLabel(a, withNotes(a, [note("a", 67)]))).toBe("Change pitch of 1 note in Melody 2");
    expect(stepLabel(a, withNotes(a, []))).toBe("Delete 1 note in Melody 2");
    expect(stepLabel(a, { ...a, channels: [{ ...a.channels[0]!, name: "Kick" }] })).toBe("Rename Melody 2 to Kick");
    const kick = { ...a, channels: [{ ...a.channels[0]!, name: "Kick" }] };
    expect(stepLabel(kick, { ...kick, channels: [{ ...kick.channels[0]!, volumeDb: -3 }] })).toBe("Kick volume");
    expect(stepLabel(a, { ...a, patterns: [{ ...a.patterns[0]!, steps: { c1: [{ index: 0, velocity: 1, probability: 1, micro: 0 }] } }] })).toBe("Add 1 hit in Melody 2");
  });
  it("does not report the same notes under new ids, or a new save time, as a change", () => {
    const a = song();
    expect(describeChanges(a, withNotes(a, [note("zzz")]))).toBe("No changes");
    expect(describeChanges(a, { ...a, modifiedAt: "2030-01-01T00:00:00.000Z" })).toBe("No changes");
  });
  it("has words for slides, mutes, rolls, own lengths, chokes and the newer effects", () => {
    const a = song(), one = { index: 0, velocity: 1, probability: 1, micro: 0 };
    expect(stepLabel(a, withNotes(a, [{ ...note("a"), slide: true }]))).toBe("Slide of 1 note in Melody 2");
    expect(stepLabel(a, withNotes(a, [{ ...note("a"), muted: true }]))).toBe("Mute of 1 note in Melody 2");
    const beat = (steps: object[], more = {}): Project => ({ ...a, patterns: [{ ...a.patterns[0]!, steps: { c1: steps as never }, ...more }] });
    expect(stepLabel(beat([one]), beat([{ ...one, ratchet: 4 }]))).toBe("Roll of 1 hit in Melody 2");
    expect(stepLabel(beat([one]), beat([{ ...one, ratchet: 4, pitch: 3 }]))).toBe("Edit 1 hit in Melody 2");
    expect(stepLabel(beat([one]), beat([one], { channelLengths: { c1: 12 } }))).toBe("Loop Melody 2 every 12 steps");
    expect(stepLabel(beat([one], { channelLengths: { c1: 12 } }), beat([one]))).toBe("Melody 2 full length");
    expect(describeChanges(a, { ...a, channels: [{ ...a.channels[0]!, chokeGroup: 1 }] })).toBe("Melody 2 cut each other off");
    const master = a.mixer.channels[0]!, fx = (effects: object[]): Project => ({ ...a, mixer: { channels: [{ ...master, effects: effects as never }] } });
    const eq = (params: object, more = {}) => ({ id: "e", type: "eq8", enabled: true, params, ...more });
    expect(stepLabel(fx([]), fx([eq({}), { id: "o", type: "ott", enabled: true, params: {} }]))).toBe(`Add EQ 8, OTT to ${master.name}`);
    expect(stepLabel(fx([eq({ b3gain: 0 })]), fx([eq({ b3gain: 4, b3freq: 250 })]))).toBe(`${master.name} EQ 8 band 3: +4 dB at 250 Hz`);
    expect(stepLabel(fx([eq({})]), fx([eq({}, { mix: 0.5 })]))).toBe(`${master.name} EQ 8 dry/wet`);
    expect(stepLabel(fx([eq({})]), fx([eq({}, { enabled: false })]))).toBe(`${master.name} EQ 8 off`);
  });
  it("counts what a change takes away", () => {
    const a = song();
    expect(removedCount(a, { ...a, clips: [], patterns: [] })).toBe(3);
    expect(removedCount(a, { ...a, clips: [...a.clips, clip("k3", 0)] })).toBe(0);
  });
  it("draws the arrangement, and never passes on a colour that isn't one", () => {
    const a = song();
    expect(projectThumb(a)).toEqual([[0, 0, 500, "#0000ff"], [0, 500, 500, "#0000ff"]]);
    const evil = { ...a, tracks: [{ ...a.tracks[0]!, color: "url(https://evil.example/x)" }] };
    expect(JSON.stringify(projectThumb(evil))).not.toContain("evil");
    expect(projectThumb({ ...a, clips: [] }).length).toBe(1);
  });
});
