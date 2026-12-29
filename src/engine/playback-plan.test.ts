import { describe, it, expect } from "vitest";
import { createEmptyProject, type Project } from "../../shared/project";
import { buildEventList, type EventList } from "./events";
import {
  planLoop, songEndTick, startReleasesLoop, startTickFor, audioInProgress, eventSignature, structuralSignature,
  pagePlayMode, simulatePlayback,
} from "./playback-plan";

const BAR = 384; // 4/4 at 96 PPQ

/** 16-bar song: an 8-bar Intro clip and an 8-bar Verse clip of one 1-bar drum pattern, plus a pattern loop. */
function song(): Project {
  const p = createEmptyProject("song", 120);
  p.channels = [{ id: "kick", name: "Kick", color: "#f00", instrument: { type: "drum-sound", kitId: "trap-808", soundId: "trap-808/kick" }, volumeDb: 0, pan: 0, muted: false, soloed: false, mixerChannelId: null }];
  p.patterns = [
    { id: "intro", name: "Intro", color: "#fff", lengthSteps: 16, swing: 0, steps: { kick: [{ index: 0, velocity: 1, probability: 1, micro: 0 }] }, notes: {} },
    { id: "long", name: "Long", color: "#fff", lengthSteps: 128, swing: 0, steps: { kick: [{ index: 0, velocity: 1, probability: 1, micro: 0 }] }, notes: {} },
  ];
  p.tracks = [{ id: "t1", name: "Drums", color: "#fff", kind: "pattern", height: 56, muted: false, soloed: false, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null }];
  const clip = (id: string, start: number) => ({ id, trackId: "t1", kind: "pattern" as const, patternId: "intro", startTick: start, lengthTicks: 8 * BAR, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [] });
  p.clips = [clip("introClip", 0), clip("verseClip", 8 * BAR)];
  return p;
}

describe("page → play mode", () => {
  it("follows the page: Song plays the song, Beat/Melody loop the pattern, other pages leave it alone", () => {
    expect(pagePlayMode("playlist")).toBe("song");
    expect(pagePlayMode("channel-rack")).toBe("pattern");
    expect(pagePlayMode("piano-roll")).toBe("pattern");
    expect(pagePlayMode("mixer")).toBeNull();
    expect(pagePlayMode("visualizer")).toBeNull();
  });
});

describe("loop plan", () => {
  it("loop plan: pattern mode loops exactly the selected pattern", () => {
    const p = song();
    expect(planLoop(p, "pattern", "long")).toMatchObject({ kind: "pattern", loop: true, startTick: 0, endTick: 128 * 24 });
    expect(planLoop(p, "pattern", "missing")).toMatchObject({ kind: "pattern", endTick: 16 * 24 }); // falls back to the first pattern
  });
  it("loop plan: song mode honours an enabled region, ignores a disabled or empty one", () => {
    const p = song();
    p.loop = { enabled: true, startTick: 0, endTick: 4 * BAR };
    expect(planLoop(p, "song", null)).toMatchObject({ kind: "region", loop: true, startTick: 0, endTick: 4 * BAR, stopAtTick: null });
    p.loop = { enabled: false, startTick: 0, endTick: 4 * BAR };
    expect(planLoop(p, "song", null)).toMatchObject({ kind: "none", loop: false });
    p.loop = { enabled: true, startTick: 4 * BAR, endTick: 4 * BAR };
    expect(planLoop(p, "song", null).kind).toBe("none");
  });
  it("loop plan: a loop of a tick or two is widened, or its hits pile up on themselves", () => {
    expect(planLoop({ ...song(), loop: { enabled: true, startTick: 96, endTick: 97 } }, "song", null)).toMatchObject({ startTick: 96, endTick: 102 });
  });
  it("song end: song mode without a region stops at the bar-rounded end of the last clip", () => {
    const p = song();
    expect(songEndTick(p)).toBe(16 * BAR);
    expect(planLoop(p, "song", null).stopAtTick).toBe(16 * BAR);
    p.clips[1] = { ...p.clips[1]!, lengthTicks: 8 * BAR - 10 };
    expect(songEndTick(p)).toBe(16 * BAR); // rounded up to the bar
    p.loop = { enabled: true, startTick: 0, endTick: BAR };
    expect(planLoop(p, "song", null).stopAtTick).toBeNull(); // a loop region never "ends"
    expect(planLoop(createEmptyProject(), "song", null).stopAtTick).toBeNull(); // nothing arranged → nothing to stop at
  });
  it("song end: playing from at/after the end starts over; pattern starts wrap into the pattern", () => {
    const p = song();
    const plan = planLoop(p, "song", null);
    expect(startTickFor(plan, 16 * BAR)).toBe(0);
    expect(startTickFor(plan, 10 * BAR)).toBe(10 * BAR);
    expect(startTickFor(planLoop(p, "pattern", "intro"), 16 * 24 + 5)).toBe(5);
  });
});

describe("starting outside the loop region", () => {
  it("outside: starting after the region (the screenshot case: loop bars 1–5, play from bar 10) releases it", () => {
    const p = song();
    p.loop = { enabled: true, startTick: 0, endTick: 4 * BAR };
    const plan = planLoop(p, "song", null);
    expect(startReleasesLoop(plan, 9 * BAR)).toBe(true); // after
    expect(startReleasesLoop(plan, 4 * BAR)).toBe(true); // exactly at the end is outside
    expect(startReleasesLoop(plan, 2 * BAR)).toBe(false); // inside: keep looping (negative control)
    expect(startReleasesLoop(planLoop(p, "pattern", "intro"), 99 * BAR)).toBe(false); // pattern loops are never "released"
  });
});

function audioEvents(): EventList {
  // a 4-bar audio clip starting at bar 2, 120 bpm → 1 bar = 2 s
  return { notes: [], automation: [], endTick: 8 * BAR, drums: [{ tick: 0, channelId: "kick", velocity: 1, probability: 1 }, { tick: 2 * BAR, channelId: "kick", velocity: 1, probability: 1 }],
    audio: [{ tick: BAR, clipId: "vox", assetId: "a", offsetSec: 0, durSec: 8, gainDb: 0, fadeInSec: 0, fadeOutSec: 0, reversed: false, pitchSemitones: 0, stretch: 1, mixerChannelId: null } as never] };
}

describe("golden traces", () => {
  it("golden: every in-loop hit fires exactly once per pass across wraps", () => {
    const p = song();
    p.loop = { enabled: true, startTick: 2 * BAR, endTick: 4 * BAR };
    const ev = buildEventList(p);
    const { trace } = simulatePlayback(ev, planLoop(p, "song", null), 120, 2 * BAR, 6 * 2 * BAR); // 6 passes
    const drums = trace.filter((t) => t.kind === "drum");
    const perPass = new Map<number, number>();
    for (const d of drums) perPass.set(d.pass, (perPass.get(d.pass) ?? 0) + 1);
    expect([...perPass.values()]).toEqual([2, 2, 2, 2, 2, 2]); // bars 3 and 4 → 2 kicks, every pass, never doubled
    expect(drums.every((d) => d.tick >= 2 * BAR && d.tick < 4 * BAR)).toBe(true);
  });
  it("golden: an audio clip spanning the loop start resumes on every pass and never rings past the loop end", () => {
    const ev = audioEvents();
    const plan = { kind: "region" as const, loop: true, startTick: 2 * BAR, endTick: 3 * BAR, stopAtTick: null };
    const { trace, maxVoices } = simulatePlayback(ev, plan, 120, 2 * BAR, 5 * BAR);
    const resumes = trace.filter((t) => t.kind === "audio-resume");
    const cuts = trace.filter((t) => t.kind === "audio-cut");
    expect(resumes.length).toBe(5); // initial start + 4 wraps
    expect(cuts.length).toBe(4); // cut at each wrap
    expect(maxVoices).toBe(1); // no pile-up
    expect(trace.some((t) => t.kind === "audio-start")).toBe(false); // the clip's own start (bar 2) is outside the region
  });
  it("golden: song mode plays straight through bar 9 and stops at the end (the screenshot complaint)", () => {
    const p = song();
    const ev = buildEventList(p);
    const { trace } = simulatePlayback(ev, planLoop(p, "song", null), 120, 0, 40 * BAR);
    const kicks = trace.filter((t) => t.kind === "drum").map((t) => t.tick);
    expect(Math.max(...kicks)).toBe(15 * BAR); // heard the verse, all the way to bar 16
    expect(new Set(kicks).size).toBe(kicks.length); // nothing repeated: no hidden loop
    expect(trace.at(-1)).toMatchObject({ kind: "stop", tick: 16 * BAR });
  });
  it("golden: audioInProgress finds clips sounding at a tick, not ones that ended or haven't started", () => {
    const ev = audioEvents();
    expect(audioInProgress(ev.audio, 2 * BAR, 120)).toEqual([{ index: 0, offsetSec: 2 }]);
    expect(audioInProgress(ev.audio, BAR, 120)).toEqual([]); // starts exactly here: its own event fires instead
    expect(audioInProgress(ev.audio, 6 * BAR, 120)).toEqual([]); // finished
  });
});

describe("rebuild / reschedule signatures", () => {
  it("signature: mixing moves (volume, pan, mute, solo, sends, effect & synth params) never rebuild the graph", () => {
    const p = song();
    p.mixer.channels[0] = { ...p.mixer.channels[0]!, effects: [{ id: "fx1", type: "reverb", enabled: true, params: { decay: 2 } }], sends: [] };
    const base = structuralSignature(p);
    const moved: Project = {
      ...p,
      channels: p.channels.map((c) => ({ ...c, volumeDb: -6, pan: 0.4, muted: true })),
      mixer: { channels: p.mixer.channels.map((m) => ({ ...m, volumeDb: -3, pan: -0.2, muted: true, soloed: true, effects: m.effects.map((f) => ({ ...f, params: { decay: 5 } })) })) },
    };
    expect(structuralSignature(moved)).toBe(base);
  });
  it("signature: swapping an instrument or adding/removing an effect does rebuild (control), bypassing one does not", () => {
    const p = song();
    const base = structuralSignature(p);
    const swapped = { ...p, channels: p.channels.map((c) => ({ ...c, instrument: { type: "drum-sound" as const, kitId: "classic-808", soundId: "classic-808/kick" } })) };
    expect(structuralSignature(swapped)).not.toBe(base);
    const withFx = { ...p, mixer: { channels: p.mixer.channels.map((m) => ({ ...m, effects: [{ id: "e", type: "delay" as const, enabled: true, params: {} }] })) } };
    expect(structuralSignature(withFx)).not.toBe(base);
    const bypassed = { ...withFx, mixer: { channels: withFx.mixer.channels.map((m) => ({ ...m, effects: m.effects.map((f) => ({ ...f, enabled: false })) })) } };
    expect(structuralSignature(bypassed)).toBe(structuralSignature(withFx));
  });
  it("signature: volume/pan/effect edits don't reschedule; a new step, a mute or a moved clip does", () => {
    const p = song();
    const sig = (q: Project) => eventSignature(q, "song", null);
    const base = sig(p);
    expect(sig({ ...p, channels: p.channels.map((c) => ({ ...c, volumeDb: -12, pan: 0.5 })) })).toBe(base);
    expect(sig({ ...p, mixer: { channels: p.mixer.channels.map((m) => ({ ...m, volumeDb: -9 })) } })).toBe(base);
    expect(sig({ ...p, channels: p.channels.map((c) => ({ ...c, muted: true })) })).not.toBe(base);
    expect(sig({ ...p, clips: p.clips.map((c, i) => (i === 1 ? { ...c, startTick: c.startTick + BAR } : c)) })).not.toBe(base);
    expect(sig({ ...p, patterns: p.patterns.map((x) => ({ ...x, steps: { kick: [...x.steps.kick!, { index: 4, velocity: 1, probability: 1, micro: 0 }] } })) })).not.toBe(base);
  });
});
