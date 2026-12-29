import { describe, expect, it } from "vitest";
import { createEmptyProject, MASTER_ID, ProjectSchema, type Project } from "../../shared/project";
import { autoMixCommands } from "../ai/producer-agent";
import { buildEventList } from "./events";
import { measureLoudness, type LoudnessReading } from "./master-meter";
import { busiestRegion, checkMix, loudnessAdvice, masterEq, playableSong, TONE_RANGE, type Finding } from "./mix-check";
import { matchGain, readReference, withoutReference, wrapPosition, writeReference } from "./reference-data";
import { averageBands, bandLevels, BAND_COUNT, BAND_HZ, matchEq } from "./spectrum";

const RATE = 44100;
const tone = (parts: [hz: number, amp: number][], flip = false) => {
  const l = new Float32Array(RATE * 4), r = new Float32Array(RATE * 4);
  for (let i = 0; i < l.length; i++) { let v = 0; for (const [hz, a] of parts) v += a * Math.sin((2 * Math.PI * hz * i) / RATE); l[i] = v; r[i] = flip ? -v : v; }
  return [l, r];
};
const song = (patch: (p: Project) => Partial<Project> = () => ({})): Project => {
  const p = createEmptyProject();
  const base = { ...p, mixer: { channels: [{ ...p.mixer.channels[0]!, id: "bass-strip", name: "Bass", kind: "track" as const }, ...p.mixer.channels] } };
  return ProjectSchema.parse({ ...base, ...patch(base) });
};
const synth = (id: string, name: string, extra: object = {}) => ({ id, name, instrument: { type: "synth", synthId: "sub", presetId: "sub", params: {} }, ...extra });
const note = (pitch: number, startTick: number, lengthTicks: number) => ({ id: `n${pitch}${startTick}`, pitch, startTick, lengthTicks, velocity: 0.8 });
const arranged = (channels: object[], notes: Record<string, object[]>) => song(() => ({
  channels, patterns: [{ id: "pat", name: "x", lengthSteps: 16, notes }], tracks: [{ id: "t", name: "t" }], clips: [{ id: "c", trackId: "t", kind: "pattern", patternId: "pat", startTick: 0, lengthTicks: 384 }],
}) as unknown as Partial<Project>);
const REGION = { fromTick: 0, toTick: 384 };
async function check(channels: Float32Array[], p = song(), target = -14, loudness?: Partial<LoudnessReading>): Promise<Finding[]> {
  return checkMix(p, { channelData: channels, sampleRate: RATE, loudness: { ...(await measureLoudness(channels, RATE)), ...loudness }, bands: await averageBands(channels, RATE) }, { id: "streaming", lufs: target }, REGION);
}
const BALANCED: [number, number][] = [[100, 0.14], [400, 0.12], [1000, 0.09], [3000, 0.05], [8000, 0.07]];
const ids = (f: Finding[]) => f.map((x) => x.id);

describe("mix check", () => {
  it("has nothing to say about a balanced mix at the target", async () => expect(ids(await check(tone(BALANCED)))).toEqual([]));

  it("clipping: turning the master down by what it says leaves 1 dB of room", async () => {
    const [f] = await check(tone([[100, 0.7], [1000, 0.7]]));
    expect(f!.id).toBe("clipping");
    expect(f!.fix!.apply(song()).mixer.channels.find((c) => c.id === MASTER_ID)!.volumeDb).toBeCloseTo(-3.9, 0);
  });
  it("too quiet and too loud, each with a fix that moves the right way", async () => {
    const quiet = await check(tone(BALANCED.map(([h, a]) => [h, a / 6])));
    expect(ids(quiet)).toEqual(["quiet"]);
    expect(quiet[0]!.fix!.apply(song()).mixer.channels.find((c) => c.id === MASTER_ID)!.volumeDb).toBeGreaterThan(5);
    const loud = await check(tone(BALANCED), song(), -20);
    expect(ids(loud)).toEqual(["loud"]);
    expect(loud[0]!.fix!.apply(song()).mixer.channels.find((c) => c.id === MASTER_ID)!.volumeDb).toBeLessThan(-3);
  });
  it("sides that cancel: names the widener and narrows it", async () => {
    const p = song((b) => ({ mixer: { channels: b.mixer.channels.map((c) => (c.id === "bass-strip" ? { ...c, effects: [{ id: "w", type: "widener" as const, enabled: true, params: { width: 1 } }] } : c)) } }));
    const f = (await check(tone(BALANCED, true), p)).find((x) => x.id === "mono")!;
    expect(f.fix!.label).toContain("Bass");
    expect(f.fix!.apply(p).mixer.channels[0]!.effects[0]!.params.width).toBe(0.5);
    expect((await check(tone(BALANCED, true))).find((x) => x.id === "mono")!.fix).toBeUndefined();
  });
  it("tone: sub, harsh and dull", async () => {
    const sub = (await check(tone([[50, 0.2], [1000, 0.05], [8000, 0.05]]))).find((x) => x.id === "sub")!;
    expect(sub.fix!.apply(song()).mixer.channels[0]!.volumeDb).toBe(-2);
    const harsh = (await check(tone([[100, 0.1], [300, 0.03], [3000, 0.2], [8000, 0.08]]))).find((x) => x.id === "harsh")!;
    expect(harsh.fix!.apply(song()).mixer.channels[1]!.effects[0]).toMatchObject({ type: "eq3", params: { mid: -2, lowFreq: 1000, highFreq: 5000 } });
    const dull = (await check(tone([[100, 0.1], [400, 0.15], [1000, 0.1]]))).find((x) => x.id === "dull")!;
    expect(dull.fix!.apply(song()).mixer.channels[1]!.effects[0]!.params.high).toBe(1.5);
  });
  it("uses the same tone limits as Auto-mix", () => {
    const m = { lufs: -14, peakDb: -3, crestDb: 10, low: 0.4, mid: 0.5, high: 0.1, clippedSamples: 0, durationSec: 4 };
    const p = song((b) => ({ mixer: { channels: b.mixer.channels.map((c) => (c.id === MASTER_ID ? { ...c, effects: [{ id: "e", type: "eq3" as const, enabled: true, params: {} }] } : c)) } }));
    const moves = (low: number, high: number) => autoMixCommands(p, { ...m, low, high }, -14).commands.length;
    expect(moves(0.4, 0.1)).toBe(0);
    for (const k of ["low", "high"] as const) for (const [edge, out] of [[TONE_RANGE[k][0], -0.005], [TONE_RANGE[k][1], 0.005]] as const) {
      expect(moves(k === "low" ? edge : 0.4, k === "high" ? edge : 0.1), `${k} ${edge}`).toBe(0);
      expect(moves(k === "low" ? edge + out : 0.4, k === "high" ? edge + out : 0.1), `${k} past ${edge}`).toBe(1);
    }
  });
  it("silent parts: muted, turned down, no sample, solo", async () => {
    const p = arranged([synth("a", "Lead", { muted: true }), synth("b", "Pad", { volumeDb: -50 }), { id: "s", name: "Chop", instrument: { type: "sampler", assetId: null, params: {} } }, synth("ok", "Keys"), synth("empty", "Unused", { muted: true })],
      { a: [note(60, 0, 24)], b: [note(60, 0, 24)], s: [note(60, 0, 24)], ok: [note(60, 0, 24)] });
    const f = (await check(tone(BALANCED), p)).filter((x) => x.id === "silent");
    expect(f.map((x) => x.title)).toEqual(["Lead can't be heard", "Pad can't be heard", "Chop can't be heard"]);
    expect(f[0]!.fix!.apply(p).channels[0]!.muted).toBe(false);
    expect(f[1]!.fix!.apply(p).channels[1]!.volumeDb).toBe(-9);
    const solo = { ...p, channels: p.channels.map((c) => ({ ...c, soloed: c.id === "ok" })) };
    const [only] = await check(tone(BALANCED), solo);
    expect(only!.id).toBe("solo");
    expect(only!.fix!.apply(solo).channels.some((c) => c.soloed)).toBe(false);
  });
  it("two basses: turns down the one that isn't called a bass, and leaves call-and-answer alone", async () => {
    const chans = [synth("k", "Low Pad"), synth("b", "808")];
    const together = arranged(chans, { k: [note(36, 0, 384)], b: [note(36, 0, 288)] });
    const f = (await check(tone(BALANCED), together)).find((x) => x.id === "bass")!;
    expect(f.fix!.apply(together).channels.map((c) => c.volumeDb)).toEqual([-3, 0]);
    expect(ids(await check(tone(BALANCED), arranged(chans, { k: [note(36, 0, 192)], b: [note(36, 192, 192)] })))).toEqual([]);
  });
  it("every fix is a valid project that can be saved", async () => {
    for (const parts of [[[100, 0.7], [1000, 0.7]], [[50, 0.2], [1000, 0.01]], [[3000, 0.2]]] as [number, number][][]) {
      for (const f of await check(tone(parts))) if (f.fix) expect(ProjectSchema.safeParse(f.fix.apply(song())).success, f.id).toBe(true);
    }
  });
  it("listens to the busiest eight bars, and to the pattern when nothing is arranged", () => {
    const p = arranged([synth("a", "Keys")], { a: [note(60, 0, 24)] });
    const busy = ProjectSchema.parse({ ...p, clips: [{ ...p.clips[0]!, lengthTicks: 384 * 4 }, { ...p.clips[0]!, id: "late", startTick: 384 * 12, lengthTicks: 384 * 8 }] });
    expect(busiestRegion(buildEventList(busy), 384)).toEqual({ fromTick: 384 * 12, toTick: 384 * 20 });
    const loose = { ...p, clips: [] };
    expect(buildEventList(loose).notes).toHaveLength(0);
    expect(buildEventList(playableSong(loose, "pat")).notes).toHaveLength(8);
    expect(playableSong(p, "pat")).toBe(p);
  });
  it("advice in plain words", () => {
    expect(loudnessAdvice(-11.9, "streaming", -14).text).toBe("2.1 dB louder than streaming services play it; they will turn it down");
    expect(loudnessAdvice(-14.4, "streaming", -14).good).toBe(true);
    expect(loudnessAdvice(-20, "custom", -14).text).toBe("6.0 dB quieter than your target");
    expect(loudnessAdvice(-Infinity, "club", -9).text).toMatch(/Press play/);
  });
});

describe("tone comparison", () => {
  it("puts a tone in its own band, at its level", async () => {
    const bands = await averageBands(tone([[1000, 0.5]]), RATE);
    const top = bands.indexOf(Math.max(...bands));
    expect(Math.abs(Math.log2(BAND_HZ[top]! / 1000))).toBeLessThan(1 / 11);
  });
  it("flat power per octave reads flat, down to the bands narrower than a bin", () => {
    const pink = Float32Array.from({ length: 4096 }, (_, k) => 1 / Math.max(k, 1)), out = bandLevels(pink, 48000 / 8192);
    const used = [...out].slice(12, BAND_COUNT); // from 80 Hz
    expect(Math.max(...used) - Math.min(...used)).toBeLessThan(0.6);
  });
  it("Match EQ: a brighter, louder reference asks for highs only", () => {
    const flat = new Float32Array(BAND_COUNT).fill(-30), bright = flat.map((v, b) => v + 7 + (BAND_HZ[b]! > 5000 ? 6 : 0));
    const m = matchEq(flat, bright);
    expect(m.moves.map((x) => x.region)).toEqual(["highs", "air"]);
    expect(m.moves[0]!.text).toBe("Turn the highs (5 kHz to 10 kHz) up about 3 dB");
    expect(m.eq3.low).toBe(0);
    expect(m.eq3.high).toBeGreaterThan(0.5);
    expect(m.eq3.high).toBeLessThanOrEqual(3);
    expect(matchEq(flat, flat)).toEqual({ moves: [], eq3: { low: 0, mid: 0, high: 0 } });
  });
  it("the EQ goes before the limiter, and a second go adds to the same one", () => {
    const p = song((b) => ({ mixer: { channels: b.mixer.channels.map((c) => (c.id === MASTER_ID ? { ...c, effects: [{ id: "lim", type: "limiter" as const, enabled: true, params: {} }] } : c)) } }));
    const twice = masterEq(masterEq(p, { high: 1.5 }), { high: 1, low: -1 }).mixer.channels[1]!.effects;
    expect(twice.map((e) => e.type)).toEqual(["eq3", "limiter"]);
    expect(twice[0]!.params).toMatchObject({ high: 2.5, low: -1 });
  });
});

describe("reference track", () => {
  it("is as loud as the song, unless its peaks have no room", () => {
    expect(matchGain(-14, { integrated: -8, truePeakDb: 0.3 })).toEqual({ gainDb: -6, short: 0 });
    expect(matchGain(-8, { integrated: -12, truePeakDb: -1 })).toEqual({ gainDb: 1, short: 3 });
    expect(matchGain(-14, { integrated: -8, truePeakDb: 0 }, -2).gainDb).toBe(-8);
    expect(matchGain(-Infinity, { integrated: -9, truePeakDb: 0 }).gainDb).toBe(-5);
  });
  it("goes round its loop", () => {
    expect(wrapPosition(5, 10, 14)).toBe(5);
    expect(wrapPosition(15, 10, 14)).toBe(11);
    expect(wrapPosition(250, 0, 100)).toBe(50);
  });
  it("reads only sensible values from a project file", () => {
    const at = (reference: unknown) => readReference({ ui: { reference } });
    expect(at({ assetId: "a", gainDb: 999, startSec: -4 })).toEqual({ assetId: "a", gainDb: 12, startSec: 0 });
    for (const bad of [null, 3, "x", {}, { assetId: 7 }]) expect(at(bad)).toBeNull();
  });
  it("does not travel with a shared project, unless the song uses the sound", () => {
    const asset = { id: "ref1", name: "Hit", durationSec: 200, source: "import", blobKey: "b" };
    const p = writeReference(song(() => ({ assets: [asset] }) as unknown as Partial<Project>), { assetId: "ref1", gainDb: 0, startSec: 0 });
    expect(withoutReference(p).assets).toEqual([]);
    expect(withoutReference(p).ui.reference).toBeUndefined();
    const used = ProjectSchema.parse({ ...p, tracks: [{ id: "t", name: "t", kind: "audio" }], clips: [{ id: "c", trackId: "t", kind: "audio", assetId: "ref1", startTick: 0, lengthTicks: 96 }] });
    expect(withoutReference(used).assets).toHaveLength(1);
  });
});
