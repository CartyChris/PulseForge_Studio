import { describe, it, expect } from "vitest";
import { createEmptyProject, type Clip, type Project } from "./project";
import { bpmAt, secAt, secBetween, tempoFrom, tempoOf, tempoToNorm, tickAt } from "./tempo";
import { ticksToSeconds } from "./time";

function song(points: [number, number][], more: Partial<Clip> = {}): Project {
  const p = createEmptyProject("t", 120);
  p.tracks = [{ id: "a", name: "Tempo", color: "#fff", kind: "automation", height: 56, muted: false, soloed: false, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null }];
  p.clips = [{ id: "c", trackId: "a", kind: "automation", startTick: 0, lengthTicks: 1536, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationTarget: { kind: "bpm" }, automationPoints: points.map(([tick, bpm]) => ({ tick, value: tempoToNorm(bpm), curve: 0 })), ...more }];
  return p;
}

describe("tempo over a song", () => {
  it("without automation it is the plain BPM", () => {
    const t = tempoOf(createEmptyProject("t", 90));
    expect(t).toEqual({ bpm: 90, changes: [] });
    expect(secAt(t, 384)).toBeCloseTo(ticksToSeconds(384, 90), 12);
  });
  it("a jump: two bars at 120, then half speed", () => {
    const t = tempoOf(song([[0, 120], [767, 120], [768, 60], [1536, 60]]));
    expect(secAt(t, 768)).toBeCloseTo(4, 1);
    expect(secBetween(t, 768, 1536)).toBeCloseTo(8, 1);
    expect(bpmAt(t, 5000)).toBeCloseTo(60, 6); // and it stays there
  });
  it("a ramp from 120 to 60 lasts as long as the average says", () => {
    const t = tempoOf(song([[0, 120], [1536, 60]]));
    // 16 beats, tempo falling evenly by position: the integral of 60/bpm over 16 beats = 16 · ln 2
    expect(secAt(t, 1536)).toBeCloseTo(16 * Math.LN2, 2);
  });
  it("ticks to seconds and back", () => {
    const t = tempoOf(song([[0, 100], [700, 180], [1536, 70]]));
    for (const tick of [0, 1, 333.3, 700, 1000, 1535, 4000]) expect(tickAt(t, secAt(t, tick))).toBeCloseTo(tick, 6);
  });
  it("seen from the middle, it lines up with the whole", () => {
    const t = tempoOf(song([[0, 100], [1536, 200]])), from = tempoFrom(t, 500);
    for (const tick of [0, 10, 400, 2000]) expect(secAt(from, tick)).toBeCloseTo(secBetween(t, 500, 500 + tick), 9);
  });
  it("a muted tempo clip or track does nothing", () => {
    expect(tempoOf(song([[0, 60]], { muted: true })).changes).toEqual([]);
    const p = song([[0, 60]]);
    p.tracks[0]!.muted = true;
    expect(tempoOf(p).bpm).toBe(120);
  });
});
