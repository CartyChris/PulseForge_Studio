import { describe, it, expect } from "vitest";
import { createEmptyProject, newId, MASTER_ID, type Project } from "../../shared/project";
import { buildEventList, fadeShape, lands, setEvents } from "./events";

function demoProject(): Project {
  const p = createEmptyProject("demo", 120);
  const kickChan = { id: "ch_kick", name: "Kick", color: "#fff", instrument: { type: "drum-sound", kitId: "trap-808", soundId: "trap-808/kick" }, volumeDb: 0, pan: 0, muted: false, soloed: false, mixerChannelId: null } as const;
  const bassChan = { id: "ch_bass", name: "Bass", color: "#fff", instrument: { type: "synth", synthId: "bass808", presetId: "bass-808", params: {} }, volumeDb: 0, pan: 0, muted: false, soloed: false, mixerChannelId: null } as const;
  p.channels = [kickChan as any, bassChan as any];
  p.patterns = [{
    id: "pat1", name: "Beat", color: "#fff", lengthSteps: 16, swing: 0,
    steps: { ch_kick: [{ index: 0, velocity: 1, probability: 1, micro: 0 }, { index: 8, velocity: 0.8, probability: 1, micro: 2 }] },
    notes: { ch_bass: [{ id: "n1", pitch: 40, startTick: 0, lengthTicks: 96, velocity: 0.9, pan: 0, probability: 1 }] },
  }];
  p.tracks = [{ id: "t1", name: "Track 1", color: "#fff", kind: "pattern", height: 56, muted: false, soloed: false, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null }];
  p.clips = [{
    id: "c1", trackId: "t1", kind: "pattern", patternId: "pat1", startTick: 0, lengthTicks: 768,
    muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false,
    pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [],
  }];
  return p;
}

describe("event list building", () => {
  it("expands pattern clips, looping the pattern to fill the clip", () => {
    const p = demoProject();
    const ev = buildEventList(p);
    // 16-step pattern = 384 ticks; clip of 768 ticks = 2 repeats
    expect(ev.drums).toHaveLength(4);
    expect(ev.drums.map((d) => d.tick)).toEqual([0, 8 * 24 + 2, 384, 384 + 8 * 24 + 2]);
    expect(ev.notes).toHaveLength(2);
    expect(ev.notes[1]!.tick).toBe(384);
    expect(ev.endTick).toBe(768);
  });
  it("honors clip and track mutes and channel mutes", () => {
    const p = demoProject();
    p.clips[0]!.muted = true;
    expect(buildEventList(p).drums).toHaveLength(0);
    const p2 = demoProject();
    p2.tracks[0]!.muted = true;
    expect(buildEventList(p2).drums).toHaveLength(0);
    const p3 = demoProject();
    p3.channels[0]!.muted = true;
    const ev3 = buildEventList(p3);
    expect(ev3.drums).toHaveLength(0);
    expect(ev3.notes.length).toBeGreaterThan(0);
  });
  it("track solo silences other tracks", () => {
    const p = demoProject();
    p.tracks.push({ ...p.tracks[0]!, id: "t2", soloed: true });
    const ev = buildEventList(p);
    expect(ev.drums).toHaveLength(0); // t1 clip suppressed, t2 has no clips
  });
  it("applies swing to off-steps only", () => {
    const p = demoProject();
    p.patterns[0]!.swing = 1;
    p.patterns[0]!.steps.ch_kick = [
      { index: 0, velocity: 1, probability: 1, micro: 0 },
      { index: 1, velocity: 1, probability: 1, micro: 0 },
    ];
    const ev = buildEventList(p);
    expect(ev.drums[0]!.tick).toBe(0);
    expect(ev.drums[1]!.tick).toBe(24 + 12);
  });
  it("audio clips carry trim, fades, gain and stretch into the event", () => {
    const p = demoProject();
    p.assets = [{
      id: "a1", name: "loop", durationSec: 4, sampleRate: 44100, channels: 2, source: "import",
      blobKey: "k", originalBlobKey: null, licenseNote: "", tags: [], favorite: false,
      bpmEstimate: null, keyEstimate: null, aiMeta: null,
    }];
    p.clips.push({
      id: "c2", trackId: "t1", kind: "audio", assetId: "a1", startTick: 384, lengthTicks: 384,
      muted: false, offsetTicks: 96, gainDb: -6, fadeInTicks: 48, fadeOutTicks: 48, reversed: true,
      pitchSemitones: 2, stretch: 1, loopSource: false, automationPoints: [],
    });
    const ev = buildEventList(p);
    expect(ev.audio).toHaveLength(1);
    const a = ev.audio[0]!;
    expect(a.tick).toBe(384);
    expect(a.offsetSec).toBeCloseTo(0.5 * 2 ** (2 / 12), 5); // 96 ticks at 120bpm = 0.5s heard; +2 st tape pitch uses the sample up faster
    expect(a.durSec).toBeCloseTo(2, 5);
    expect(a.gainDb).toBe(-6);
    expect(a.reversed).toBe(true);
    expect(a.fadeInSec).toBeCloseTo(0.25, 5);
  });
  it("automation points become absolute-tick events", () => {
    const p = demoProject();
    p.clips.push({
      id: "c3", trackId: "t1", kind: "automation", startTick: 100, lengthTicks: 200,
      muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false,
      pitchSemitones: 0, stretch: 1, loopSource: false,
      automationTarget: { kind: "mixer-volume", mixerChannelId: MASTER_ID },
      automationPoints: [{ tick: 0, value: 0.5, curve: 0 }, { tick: 150, value: 1, curve: 0 }, { tick: 999, value: 0, curve: 0 }],
    });
    const ev = buildEventList(p);
    // a smooth line: starts at the first point's value, passes through the second, heads for the one past the end
    expect(ev.automation[0]).toMatchObject({ tick: 100, value: 0.5, rampTicks: 0 });
    expect(ev.automation.every((a) => a.tick >= 100 && a.tick + a.rampTicks <= 300)).toBe(true);
    const arriving = (tick: number) => ev.automation.find((a) => a.tick + a.rampTicks === tick)!.value;
    expect(arriving(250)).toBe(1);
    expect(arriving(300)).toBeCloseTo(1 - 50 / 849, 5);
  });
  it("empty project produces empty list", () => {
    const ev = buildEventList(createEmptyProject());
    expect(ev.endTick).toBe(0);
    expect(ev.notes).toHaveLength(0);
  });
  it("ids helper stays collision-free under load", () => {
    expect(new Set(Array.from({ length: 500 }, () => newId("x"))).size).toBe(500);
  });
});

describe("rack channel solo", () => {
  it("solo: a soloed channel plays alone (positive)", () => {
    const p = demoProject();
    p.channels = p.channels.map((c) => (c.id === "ch_bass" ? { ...c, soloed: true } : c));
    const ev = buildEventList(p);
    expect(ev.notes.length).toBeGreaterThan(0);
    expect(ev.drums.length).toBe(0); // the kick is silenced while the bass is soloed
  });
  it("solo: with nothing soloed every unmuted channel plays (negative control)", () => {
    const ev = buildEventList(demoProject());
    expect(ev.drums.length).toBeGreaterThan(0);
    expect(ev.notes.length).toBeGreaterThan(0);
  });
  it("solo: a soloed but muted channel stays silent, and pattern mode honours solo too", () => {
    const p = demoProject();
    p.channels = p.channels.map((c) => (c.id === "ch_kick" ? { ...c, soloed: true, muted: true } : c));
    expect(buildEventList(p).drums.length).toBe(0);
    const q = demoProject();
    q.channels = q.channels.map((c) => (c.id === "ch_kick" ? { ...c, soloed: true } : c));
    const pat = buildEventList(q, { patternId: "pat1" });
    expect(pat.drums.length).toBeGreaterThan(0);
    expect(pat.notes.length).toBe(0);
  });
});

describe("what steps and notes can do", () => {
  const with1 = (steps: object[], notes: object[], more: object = {}, clip: object = {}): Project => {
    const p = demoProject();
    const s = (x: object) => ({ index: 0, velocity: 1, probability: 1, micro: 0, ...x }), n = (x: object, i: number) => ({ id: `n${i}`, pitch: 60, startTick: 0, lengthTicks: 96, velocity: 1, pan: 0, probability: 1, ...x });
    p.patterns[0] = { ...p.patterns[0]!, steps: { ch_kick: steps.map(s) as never }, notes: { ch_bass: notes.map(n) as never }, ...more };
    p.clips[0] = { ...p.clips[0]!, ...clip };
    return p;
  };
  it("a roll's hits share one roll of the dice, carry pitch and pan, and don't pile up at the clip's end", () => {
    const hits = buildEventList(with1([{ index: 15, ratchet: 4, pitch: -3, pan: 0.5, probability: 0.5 }], [], { swing: 1 }, { lengthTicks: 384 })).drums;
    expect(hits.map((h) => h.tick)).toEqual([372, 378]);
    expect(new Set(hits.map((h) => h.chance)).size).toBe(1);
    expect(hits[0]).toMatchObject({ pitch: -3, pan: 0.5, durTicks: 6 });
  });
  it("'2 of 4' plays on that pass of a clip; on its own the pattern keeps the condition for the player", () => {
    const p = with1([{ every: [2, 4] }], [], {}, { lengthTicks: 384 * 8 });
    expect(buildEventList(p).drums.map((d) => d.tick)).toEqual([384, 384 * 5]);
    const loop = buildEventList(p, { patternId: "pat1" });
    expect(loop.endTick).toBe(384); // still one pass long: positions stay inside the pattern
    expect([0, 1, 2, 3, 4, 5].filter((pass) => lands(loop.drums[0]!, pass))).toEqual([1, 5]);
  });
  it("a short row loops its steps and its notes, and parks what lies past its end", () => {
    const p = with1([{ index: 0 }, { index: 7 }], [{ startTick: 24 }, { startTick: 200 }], { channelLengths: { ch_kick: 6, ch_bass: 6 } }, { lengthTicks: 384 });
    const ev = buildEventList(p);
    expect(ev.drums.map((d) => d.tick)).toEqual([0, 144, 288]);
    expect(ev.notes.map((n) => n.tick)).toEqual([24, 168, 312]);
  });
  it("muted notes stay out; a slide moves the notes it starts under and makes no sound", () => {
    const p = with1([], [{ lengthTicks: 192 }, { pitch: 64, lengthTicks: 192 }, { pitch: 70, startTick: 96, lengthTicks: 48, slide: true }, { pitch: 72, startTick: 96, lengthTicks: 48, slide: true }, { pitch: 50, startTick: 288, lengthTicks: 48, slide: true }, { pitch: 80, muted: true }], {}, { lengthTicks: 384 });
    const ev = buildEventList(p).notes;
    expect(ev.map((n) => [n.pitch, n.slides?.map((s) => [s.atTick, s.durTicks, s.pitch])])).toEqual([[60, [[96, 48, 70]]], [64, [[96, 48, 72]]]]);
  });
  it("chances fall the same way every time, differently each time round, about as often as they say", () => {
    const p = with1(Array.from({ length: 16 }, (_, index) => ({ index, probability: 0.3 })), [], {}, { lengthTicks: 384 * 40 });
    const once = buildEventList(p).drums.filter((d) => lands(d)).map((d) => d.tick);
    expect(buildEventList(p).drums.filter((d) => lands(d)).map((d) => d.tick)).toEqual(once);
    expect(buildEventList(p).drums.filter((d) => lands(d, 1)).map((d) => d.tick)).not.toEqual(once);
    expect(once.length / 640).toBeGreaterThan(0.24);
    expect(once.length / 640).toBeLessThan(0.36);
  });
  it("an audio clip under a tempo change lasts as long as its bars do", () => {
    const p = with1([], []);
    p.assets = [{ id: "a", name: "a", durationSec: 60, sampleRate: 44100, channels: 2, source: "import", blobKey: "k", originalBlobKey: null, licenseNote: "", tags: [], favorite: false, bpmEstimate: null, keyEstimate: null, aiMeta: null }];
    p.clips = [{ ...p.clips[0]!, id: "x", kind: "audio", assetId: "a", patternId: undefined, startTick: 0, lengthTicks: 384 }, { ...p.clips[0]!, id: "y", kind: "automation", patternId: undefined, automationTarget: { kind: "bpm" }, automationPoints: [{ tick: 0, value: (60 - 20) / 380, curve: 0 }] }];
    expect(buildEventList(p).audio[0]!.durSec).toBeCloseTo(4);
    expect(buildEventList(p).automation).toEqual([]);
  });
  it("a pattern started by hand: every time round is handed out once, however the time is cut up", () => {
    const p = with1([{ index: 0 }, { index: 15, every: [2, 2] }], []);
    const clip = { trackId: "t1", patternId: "pat1", startTick: 100, endTick: null as number | null };
    const ticks = (from: number, to: number, joining = false) => setEvents(p, clip, from, to, joining).drums.map((d) => d.tick);
    const all = ticks(0, 4000);
    expect(all.slice(0, 4)).toEqual([100, 484, 484 + 360, 868]);
    expect([...ticks(0, 500), ...ticks(500, 2300), ...ticks(2300, 4000)]).toEqual(all);
    expect(ticks(500, 600, true)[0]).toBe(484); // joined part-way: the time round under way too
    clip.endTick = 484 + 300;
    expect(ticks(0, 4000)).toEqual([100, 484]);
  });
});

describe("looped audio clips and their fades", () => {
  const looped = (more: object) => {
    const p = demoProject();
    p.assets = [{ id: "a", name: "Break", durationSec: 0.75, sampleRate: 44100, channels: 1, source: "import", blobKey: "", originalBlobKey: null, licenseNote: "", tags: [], favorite: false, bpmEstimate: null, keyEstimate: null, aiMeta: null }];
    p.clips = [{ ...p.clips[0]!, kind: "audio", patternId: undefined, assetId: "a", startTick: 192, lengthTicks: 384, loopSource: true, ...more }]; // 2 s at 1 s
    return buildEventList(p).audio;
  };
  it("comes round until the clip ends, the last time cut short; without the switch it plays once", () => {
    expect(looped({}).map((e) => [e.tick, e.offsetSec, e.durSec])).toEqual([[192, 0, 0.75], [336, 0, 0.75], [480, 0, 0.5]]);
    expect(looped({ loopSource: false }).map((e) => e.durSec)).toEqual([0.75]);
  });
  it("a trimmed or split one starts part-way round, and pitch changes how long a round is", () => {
    const e = looped({ offsetTicks: 192 }); // one second in = a quarter into the second time round
    expect(e.map((x) => [+x.offsetSec.toFixed(4), +x.durSec.toFixed(4)])).toEqual([[0.25, 0.5], [0, 0.75], [0, 0.75]]);
    expect(looped({ pitchSemitones: 12 })).toHaveLength(6); // 0.375 s a round
  });
  it("one fade runs over all the times round", () => {
    const e = looped({ fadeInTicks: 192, fadeOutTicks: 96 }); // up over 1 s, down over the last half
    expect(e.map((x) => fadeShape(x, 0, x.durSec).map(([t, l]) => [+t.toFixed(3), +l.toFixed(3)]))).toEqual([[[0, 0], [0.75, 0.75]], [[0, 0.75], [0.25, 1], [0.75, 1]], [[0, 1], [0.5, 0]]]);
  });
  it("joined in the middle of a fade, it goes on from there; fades that meet cross without a jump", () => {
    const e = { durSec: 2, fadeInSec: 1, fadeOutSec: 1 };
    expect(fadeShape(e, 1.5, 0.5)).toEqual([[0, 0.5], [0.5, 0]]);
    expect(fadeShape({ ...e, fadeInSec: 2, fadeOutSec: 2 }, 0, 2)).toEqual([[0, 0], [1, 0.5], [2, 0]]);
  });
});
