import { describe, expect, it } from "vitest";
import { createEmptyProject, type Clip, type Project } from "../../shared/project";
import { crossfade, nextMark, overlapOf } from "./ClipFades";

const clip = (id: string, startTick: number, lengthTicks: number, more: Partial<Clip> = {}): Clip => ({ id, trackId: "t", kind: "audio", assetId: "a", startTick, lengthTicks, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [], ...more });
const song = (clips: Clip[]): Project => ({ ...createEmptyProject("t", 120), clips });

describe("clips on the Song page", () => {
  it("crossfades two overlapping audio clips over exactly their overlap, from either one", () => {
    for (const from of [0, 1]) {
      const p = song([clip("a", 0, 384, { fadeInTicks: 380 }), clip("b", 288, 384), clip("c", 300, 384, { trackId: "other" })]);
      const q = crossfade(p, p.clips[from]!);
      expect(q.clips.map((c) => [c.fadeInTicks, c.fadeOutTicks])).toEqual([[288, 96], [96, 0], [0, 0]]);
    }
  });
  it("leaves alone clips that only touch, or lie inside another", () => {
    const p = song([clip("a", 0, 384), clip("b", 384, 384), clip("in", 400, 96)]);
    expect(overlapOf(p, p.clips[0]!)).toBeNull();
    expect(overlapOf(p, p.clips[2]!)).toBeNull();
  });
  it("steps through markers and section starts both ways", () => {
    const p: Project = { ...song([]), markers: [{ id: "m", name: "Hook", tick: 700, color: "#fff" }], sections: [{ id: "s", name: "Intro", startTick: 0, lengthTicks: 384, color: "#fff" }, { id: "s2", name: "Verse", startTick: 384, lengthTicks: 384, color: "#fff" }] };
    expect([nextMark(p, 0, 1), nextMark(p, 384, 1), nextMark(p, 700, 1)]).toEqual([384, 700, null]);
    expect([nextMark(p, 720, -1), nextMark(p, 800, -1), nextMark(p, 0, -1)]).toEqual([384, 700, null]);
  });
});
