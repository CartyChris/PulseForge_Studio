import { describe, expect, it } from "vitest";
import { autoColumns, followUp, gridOf, moveChannel, partPattern, placeSlot, quantizeTicks, scenesFromPatterns, scenesFromSections, setSlot, slotKey, sceneParts, sortIn, looseChannels, takeEnd, writePerformance, type Performed } from "./launcher";
import { createEmptyProject, migrateProject, type Channel, type LiveGrid, type Pattern, type Project } from "./project";
import { decodeSong, encodeSong } from "./share-codec";
import { buildEventList, setEvents } from "../src/engine/events";

const channel = (id: string, name: string, type: "drum-sound" | "synth" = "synth", presetId = ""): Channel => ({
  id, name, color: "#ffffff", volumeDb: 0, pan: 0, muted: false, soloed: false, mixerChannelId: null,
  instrument: type === "synth" ? { type, synthId: "x", presetId, params: {} } : { type, kitId: "k", soundId: "s" },
});
const step = (index: number, more = {}) => ({ index, velocity: 1, probability: 1, micro: 0, ...more });
const note = (pitch: number, startTick: number, lengthTicks: number, more = {}) => ({ id: `n${pitch}-${startTick}`, pitch, startTick, lengthTicks, velocity: 1, pan: 0, probability: 1, ...more });
const pattern = (id: string, more: Partial<Pattern>): Pattern => ({ id, name: id, color: "#4cc2ff", lengthSteps: 16, swing: 0, steps: {}, notes: {}, ...more });

/** a beat with early hits, passes, a long note over the loop, a slide, a short row and swing */
function song(): Project {
  const p = createEmptyProject("t", 120);
  p.swing = 0.3;
  p.channels = [channel("kick", "Kick", "drum-sound"), channel("hat", "Hat Closed", "drum-sound"), channel("bass", "Bass"), channel("lead", "Lead")];
  p.patterns = [
    pattern("a", { steps: { kick: [step(0, { micro: -6 }), step(5), step(12, { every: [2, 2] })], hat: [step(1), step(3, { ratchet: 3 })] }, notes: { bass: [note(36, 0, 96), note(38, 288, 300), note(40, 330, 40, { slide: true })], lead: [note(72, 96, 24)] }, channelLengths: { hat: 6 } }),
    pattern("b", { lengthSteps: 32, steps: { kick: [step(0), step(20)] }, notes: { bass: [note(43, 192, 96)], lead: [note(74, 0, 700)] } }),
    pattern("c", { notes: { bass: [note(31, 0, 384)] } }),
  ];
  p.tracks = [{ id: "t", name: "Old", color: "#ffffff", kind: "pattern", height: 56, muted: false, soloed: false, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null }];
  const clip = (patternId: string, startTick: number, lengthTicks: number) => ({ id: `${patternId}${startTick}`, trackId: "t", kind: "pattern" as const, patternId, startTick, lengthTicks, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [] });
  p.clips = [clip("a", 0, 768), clip("b", 768, 768), clip("c", 768, 384)];
  p.sections = [{ id: "s1", name: "Intro", startTick: 0, lengthTicks: 768, color: "#ffffff" }, { id: "s2", name: "Drop", startTick: 768, lengthTicks: 768, color: "#ffffff" }];
  return p;
}
const filled = (): { p: Project; g: LiveGrid } => { const p = song(), g = gridOf(p); return { p, g: { ...g, scenes: scenesFromPatterns(p, g) } }; };

describe("the grid", () => {
  it("groups channels by what they are for", () => {
    const cols = autoColumns([channel("1", "Kick", "drum-sound"), channel("2", "808 Bass"), channel("3", "Chords"), channel("4", "Melody"), channel("5", "Counter"), channel("6", "Synth 1", "synth", "pad-strings")]);
    expect(cols.map((c) => [c.name, c.channelIds])).toEqual([["Drums", ["1"]], ["Bass", ["2"]], ["Chords", ["3", "6"]], ["Melody", ["4", "5"]]]);
  });
  it("fills from patterns and from the song's sections, only where there is something to play", () => {
    const { p, g } = filled(), of = (list: LiveGrid["scenes"]) => list.map((s) => [s.name, g.columns.map((c) => s.slots[c.id] ?? null)]);
    expect(of(g.scenes)).toEqual([["a", ["a", "a", "a"]], ["b", ["b", "b", "b"]], ["c", [null, "c", null]]]);
    expect(of(scenesFromSections(p, g))).toEqual([["Intro", ["a", "a", "a"]], ["Drop", ["b", "b", "b"]]]);
    expect(of(scenesFromSections({ ...p, sections: [] }, g)).map(([name]) => name)).toEqual(["Part 1", "Part 2"]); // the third stretch plays the same as the second
  });
  it("moves, swaps, copies and clears slots with what follows them", () => {
    const { g } = filled(), [d, b] = g.columns.map((c) => c.id) as [string, string], [s1, , s3] = g.scenes.map((s) => s.id) as [string, string, string];
    const ruled = { ...g, scenes: g.scenes.map((s) => (s.id === s1 ? { ...s, follow: { [d]: { bars: 2, action: "next" as const } } } : s)) };
    const moved = placeSlot(ruled, { sceneId: s1, columnId: d }, { sceneId: s3, columnId: d }, false);
    expect([moved.scenes[0]!.slots[d], moved.scenes[2]!.slots[d], moved.scenes[2]!.follow![d]!.bars]).toEqual([undefined, "a", 2]);
    const swapped = placeSlot(g, { sceneId: s1, columnId: b }, { sceneId: s3, columnId: b }, false);
    expect([swapped.scenes[0]!.slots[b], swapped.scenes[2]!.slots[b]]).toEqual(["c", "a"]);
    expect(placeSlot(g, { sceneId: s1, columnId: b }, { sceneId: s3, columnId: b }, true).scenes.map((s) => s.slots[b])).toEqual(["a", "b", "a"]);
    expect(setSlot(g, { sceneId: s1, columnId: d }, null).scenes[0]!.slots).not.toHaveProperty(d);
  });
  it("a channel left out is offered again, a deleted pattern leaves its slot empty", () => {
    const { p, g } = filled(), out = moveChannel(g, "hat", null);
    expect(looseChannels(p, out).map((c) => c.id)).toEqual(["hat"]);
    expect(sortIn(p, out).columns[0]!.channelIds).toEqual(["kick", "hat"]);
    expect(Object.keys(gridOf({ ...p, live: g, patterns: p.patterns.slice(1) }).scenes[0]!.slots)).toEqual([]);
  });
  it("travels with the song: files and links", () => {
    const { p, g } = filled(), whole = { ...p, live: { ...g, quantize: "2" as const } };
    expect(migrateProject(JSON.parse(JSON.stringify(whole))).live).toEqual(whole.live);
    const back = decodeSong(encodeSong(whole).code).project;
    expect(back.live!.quantize).toBe("2");
    expect(back.live!.scenes.map((s) => back.live!.columns.map((c) => back.patterns.findIndex((x) => x.id === s.slots[c.id])))).toEqual([[0, 0, 0], [1, 1, 1], [-1, 2, -1]]);
    expect(back.live!.columns.map((c) => c.channelIds.map((id) => back.channels.find((x) => x.id === id)?.name))).toEqual([["Kick", "Hat Closed"], ["Bass"], ["Lead"]]);
  });
});

describe("playing", () => {
  it("waits for the beat, half bar, bar or bars of the song's own time signature", () => {
    expect((["none", "1/4", "1/2", "1", "2", "4"] as const).map((q) => quantizeTicks(q, { num: 4, den: 4 }))).toEqual([1, 96, 192, 384, 768, 1536]);
    expect((["1/4", "1/2", "1"] as const).map((q) => quantizeTicks(q, { num: 6, den: 8 }))).toEqual([48, 144, 288]);
  });
  it("a scene starts its slots and stops the columns it leaves empty", () => {
    const { g } = filled(), [d, b, m] = g.columns.map((c) => c.id), r = sceneParts(g, g.scenes[2]!.id);
    expect(r).toEqual({ parts: [{ sceneId: g.scenes[2]!.id, columnId: b }], halts: [d, m] });
  });
  it("what follows a slot: next goes round and skips gaps, random never repeats, back returns, stop stops", () => {
    const { g } = filled(), d = g.columns[0]!.id, [s1, s2] = g.scenes.map((s) => s.id) as [string, string];
    const rule = (action: "next" | "random" | "stop" | "back", from: string) => followUp({ ...g, scenes: g.scenes.map((s) => ({ ...s, follow: { [d]: { bars: 1, action } } })) }, { sceneId: from, columnId: d }, s1, () => 0.99);
    expect([rule("next", s1), rule("next", s2), rule("random", s1), rule("random", s2), rule("stop", s1), rule("back", s2), rule("back", s1)]).toEqual([s2, s1, s2, s1, "stop", s1, null]);
    expect(followUp(g, { sceneId: s1, columnId: d }, null)).toBeNull();
  });
});

describe("writing a performance into the song", () => {
  /** drums from scene 1 then 2, bass comes in later and stops, the lead changes off the bar; the last ones were still on when it ended */
  const jam = (g: LiveGrid): Performed[] => {
    const [d, b, m] = g.columns.map((c) => ({ trackId: c.id, channelIds: c.channelIds })) as [Pick<Performed, "trackId" | "channelIds">, Pick<Performed, "trackId" | "channelIds">, Pick<Performed, "trackId" | "channelIds">];
    return [
      { ...d, patternId: "a", startTick: 0, endTick: 1536 }, { ...b, patternId: "a", startTick: 384, endTick: 1152 }, { ...m, patternId: "b", startTick: 96, endTick: 1000 },
      { ...d, patternId: "b", startTick: 1536, endTick: null }, { ...m, patternId: "a", startTick: 1000, endTick: null }, { ...b, patternId: "c", startTick: 1920, endTick: 1920 }, // called off
    ];
  };
  const heard = (e: { notes: object[]; drums: object[] }, from: number, to: number, shift: number) => [...e.notes, ...e.drums]
    .map((x) => { const e = JSON.parse(JSON.stringify(x, (k, v) => (k === "chance" ? undefined : typeof v === "number" && k !== "tick" ? +v.toFixed(6) : v))) as { tick: number; channelId: string; pitch?: number }; return { ...e, tick: +(e.tick - shift).toFixed(6) }; }) // the dice go by the place in the song
    .filter((x) => x.tick >= from && x.tick < to).sort((a, b) => a.tick - b.tick || a.channelId.localeCompare(b.channelId) || (a.pitch ?? 0) - (b.pitch ?? 0));
  const played = (p: Project, log: Performed[], from: number, to: number) => {
    const all = log.map((c) => setEvents(p, { ...c, endTick: Math.min(to, c.endTick ?? to) }, 0, to));
    return heard({ notes: all.flatMap((e) => e.notes), drums: all.flatMap((e) => e.drums) }, 0, to - from, from);
  };
  it("the song plays exactly what was performed, instead of the old one, behind it, and on top", () => {
    const { p, g } = filled(), log = jam(g), want = played(p, log, 0, 2304);
    expect(want.length).toBeGreaterThan(40);
    const r = writePerformance(p, g.columns, log, 0, 2304, "replace");
    expect(heard(buildEventList(r.project), 0, 1e9, 0)).toEqual(want);
    expect(r.project.tracks.map((t) => t.name)).toEqual(["Old", "Drums", "Bass", "Melody"]);
    const after = writePerformance(p, g.columns, log, 0, 2304, "after");
    expect(after.at).toBe(1536);
    expect(heard(buildEventList(after.project), 0, 1e9, 1536)).toEqual(want);
    expect(after.project.clips.slice(0, 3)).toEqual(p.clips);
    expect(writePerformance({ ...p, clips: [] }, g.columns, log, 768, 1536, "over").clips[0]!.startTick).toBe(768);
  });
  it("a stretch from the middle joins loops part-way, as they were heard", () => {
    const { p, g } = filled(), log = jam(g), r = writePerformance({ ...p, clips: [] }, g.columns, log, 768, 1920, "replace");
    // a note already sounding when the stretch begins has no start in it, so compare what begins inside
    expect(heard(buildEventList(r.project), 0, 1e9, 0).filter((x) => x.tick > 12)).toEqual(played(p, log, 768, 1920).filter((x) => x.tick > 12));
    expect(r.clips.find((c) => c.name === "a")!.offsetTicks).toBe(768);
  });
  it("makes each column's copy of a pattern once, and none for a pattern that is only that column's", () => {
    const { p, g } = filled(), log = jam(g);
    const once = writePerformance(p, g.columns, log, 0, 2304, "after").project, twice = writePerformance(once, g.columns, log, 0, 2304, "after").project;
    expect(once.patterns.length - p.patterns.length).toBe(5);
    expect(twice.patterns).toHaveLength(once.patterns.length);
    expect(twice.tracks).toHaveLength(once.tracks.length);
    expect(partPattern(p, p.patterns[2]!, ["bass"], "x").patternId).toBe("c");
  });
  it("keeps recordings when it takes the patterns' place, and changes nothing when nothing sounded", () => {
    const { p, g } = filled(), voice = { ...p.clips[0]!, id: "voice", kind: "audio" as const, assetId: "x", patternId: undefined };
    const r = writePerformance({ ...p, clips: [...p.clips, voice] }, g.columns, jam(g), 0, 2304, "replace");
    expect(r.project.clips.filter((c) => c.kind === "audio")).toEqual([voice]);
    expect(r.project.clips.some((c) => c.trackId === "t" && c.kind === "pattern")).toBe(false);
    expect(writePerformance(p, g.columns, jam(g), 9000, 9384, "replace").project.clips.length).toBeGreaterThan(0); // the last two are still on
    expect(writePerformance(p, g.columns, [], 0, 384, "replace").project).toBe(p);
  });
  it("a take ends with the bar you stopped in, or the bar line you only just passed", () => {
    expect([1, 300, 384, 400, 420, 768].map((t) => takeEnd(t, { num: 4, den: 4 }))).toEqual([384, 384, 384, 384, 768, 768]);
  });
  it("slot names are unique", () => { const { g } = filled(); expect(new Set(g.scenes.flatMap((s) => g.columns.map((c) => slotKey({ sceneId: s.id, columnId: c.id })))).size).toBe(9); });
});
