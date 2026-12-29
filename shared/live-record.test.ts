import { describe, expect, it } from "vitest";
import { captureWindow, chordName, heardTick, HeldKeys, placeHit, placeNote, pulledForward, quantizeTick, restoreChannels, takeover, unswing, velocityOf, writePlayed, type Played, type Quantize, type Takeover } from "./live-record";
import { PatternSchema } from "./project";
import { swungTick } from "./time";

const OFF: Quantize = { grid: "off", strength: 1 };
const S16: Quantize = { grid: "1/16", strength: 1 };
const LOOP = 384;
let n = 0;
const newId = () => `n${n++}`;
const pat = (o: object = {}) => PatternSchema.parse({ id: "p", name: "P", lengthSteps: 16, ...o });
const played = (o: Partial<Played>): Played => ({ channelId: "c", drum: false, pitch: 60, velocity: 0.7, startSec: 0, endSec: 0.25, tick: null, ...o });

describe("latency", () => {
  it("subtracts lookahead and output latency from the transport position", () => {
    // 120 bpm: 192 ticks a second. 50 ms lookahead + 25 ms output = 14.4 ticks early
    expect(heardTick(110.4, 0.075, 120, LOOP)).toBeCloseTo(96);
  });
  it("wraps: a key heard at the end of the loop belongs to the end, though the transport is already round", () => {
    expect(heardTick(4.4, 0.075, 120, LOOP)).toBeCloseTo(LOOP - 10);
  });
});

describe("input quantize", () => {
  it("moves to the nearest grid line, triplets included, by the strength", () => {
    expect(quantizeTick(100, { grid: "1/4", strength: 1 })).toBe(96);
    expect(quantizeTick(100, { grid: "1/4", strength: 0.5 })).toBe(98);
    expect(quantizeTick(30, { grid: "1/8T", strength: 1 })).toBe(32);
    expect(quantizeTick(17, { grid: "1/16T", strength: 1 })).toBe(16);
    expect(quantizeTick(101, OFF)).toBe(101);
    expect(quantizeTick(101, { grid: "1/16", strength: 0 })).toBe(101);
  });
  it("takes the pattern's swing back out, so what you hear on playback is where you played it", () => {
    const swing = 0.5;
    for (const heard of [24 + 6, 24 + 10, 72 + 6, 48, 5]) expect(swungTick(unswing(heard, swing), swing)).toBe(heard);
    expect(placeNote(31, 20, LOOP, S16, swing)).toEqual([{ startTick: 24, lengthTicks: 20 }]);
  });
  it("knows when a note is pulled forward, and only then", () => {
    expect(pulledForward(90, { grid: "1/4", strength: 1 })).toBe(6);
    expect(pulledForward(100, { grid: "1/4", strength: 1 })).toBe(0);
  });
});

describe("a played note in a loop", () => {
  it("keeps its real length", () => expect(placeNote(98, 37, LOOP, S16)).toEqual([{ startTick: 96, lengthTicks: 37 }]));
  it("held across the loop end: closed there and picked up again at the start", () => {
    expect(placeNote(360, 72, LOOP, OFF)).toEqual([{ startTick: 360, lengthTicks: 24 }, { startTick: 0, lengthTicks: 48 }]);
  });
  it("a release a hair past the loop end leaves no stray blip on the one", () => {
    expect(placeNote(360, 30, LOOP, OFF)).toEqual([{ startTick: 360, lengthTicks: 24 }]);
  });
  it("held for more than a whole loop: fills it once, never stacked on itself", () => {
    const parts = placeNote(96, 1000, LOOP, OFF);
    expect(parts).toEqual([{ startTick: 96, lengthTicks: 288 }, { startTick: 0, lengthTicks: 96 }]);
  });
  it("just before the loop point, quantized: it is the first beat of the loop", () => {
    expect(placeNote(380, 40, LOOP, S16)).toEqual([{ startTick: 0, lengthTicks: 40 }]);
  });
  it("early on the first beat after a count-in counts; warming up during it does not", () => {
    expect(placeNote(-10, 50, LOOP, OFF)).toEqual([{ startTick: 0, lengthTicks: 40 }]);
    expect(placeNote(-60, 50, LOOP, OFF)).toEqual([]);
  });
  it("always fits the project format", () => {
    for (let t = -24; t < LOOP; t += 7) for (const d of [0, 1, 50, 500]) for (const x of placeNote(t, d, LOOP, S16)) {
      expect(x.lengthTicks).toBeGreaterThanOrEqual(1);
      expect(x.startTick).toBeGreaterThanOrEqual(0);
      expect(x.startTick + x.lengthTicks).toBeLessThanOrEqual(LOOP);
    }
  });
});

describe("drum hits", () => {
  it("sit on the step at 1/16, and keep their feel otherwise", () => {
    expect(placeHit([], 101, 16, 0.9, S16)).toEqual([{ index: 4, velocity: 0.9, probability: 1, micro: 0 }]);
    expect(placeHit([], 101, 16, 0.9, OFF)[0]).toMatchObject({ index: 4, micro: 5 });
    expect(placeHit([], 30, 16, 0.9, { grid: "1/8T", strength: 1 })[0]).toMatchObject({ index: 1, micro: 8 });
  });
});

describe("sustain pedal", () => {
  it("keeps notes ringing after the keys come up, and ends them with the pedal", () => {
    const k = new HeldKeys();
    k.press(60); k.press(64);
    expect(k.pedal(true)).toEqual([]);
    expect(k.lift(60)).toBe(false);
    expect(k.sounding).toEqual([60, 64]);
    expect(k.pedal(false)).toEqual([60]); // 64 is still held by a finger
    expect(k.lift(64)).toBe(true);
    expect(k.sounding).toEqual([]);
  });
  it("the same key again while it rings ends the first note", () => {
    const k = new HeldKeys();
    k.press(60); k.pedal(true); k.lift(60);
    expect(k.press(60)).toBe(true);
    expect(k.lift(60)).toBe(false);
    expect(k.pedal(false)).toEqual([60]);
  });
  it("a release without a press ends nothing", () => expect(new HeldKeys().lift(60)).toBe(false));
});

describe("capture", () => {
  it("keeps what came after the last long pause", () => {
    const got = captureWindow([played({ pitch: 50 }), played({ pitch: 60, startSec: 5, endSec: 5.2 }), played({ pitch: 62, startSec: 5.5, endSec: 6 })], LOOP, 120);
    expect(got.map((p) => p.pitch)).toEqual([60, 62]);
  });
  it("a long held note is not a pause", () => {
    expect(captureWindow([played({ endSec: 5 }), played({ startSec: 5.5, endSec: 6 })], LOOP * 8, 120)).toHaveLength(2);
  });
  it("never more than once round the pattern", () => {
    const run = Array.from({ length: 10 }, (_, i) => played({ pitch: 60 + i, startSec: i * 0.5, endSec: i * 0.5 + 0.3 }));
    expect(captureWindow(run, LOOP, 120).map((p) => p.pitch)).toEqual([66, 67, 68, 69]); // one bar at 120 = 2 s
  });
  it("nothing played, nothing kept", () => expect(captureWindow([], LOOP, 120)).toEqual([]));
  it("played while stopped: starts at the playhead and keeps the rhythm, wrapping round", () => {
    const { pattern, written } = writePlayed(pat(), [played({ startSec: 9, endSec: 9.25 }), played({ pitch: 64, startSec: 9.5, endSec: 9.6 })], { bpm: 120, swing: 0, q: S16, atTick: 336, newId });
    expect(written).toBe(2);
    expect(pattern.notes.c!.map((x) => [x.pitch, x.startTick, x.lengthTicks])).toEqual([[60, 336, 48], [64, 48, 19]]);
  });
  it("played while it looped: lands where it was heard, drums as steps", () => {
    const { pattern } = writePlayed(pat(), [played({ tick: 100 }), played({ channelId: "d", drum: true, tick: 193 })], { bpm: 120, swing: 0, q: S16, newId });
    expect(pattern.notes.c![0]).toMatchObject({ startTick: 96, lengthTicks: 48, velocity: 0.7 });
    expect(pattern.steps.d).toMatchObject([{ index: 8, micro: 0 }]);
  });
});

it("undoing a take puts its channels back and nothing else", () => {
  const before = pat({ notes: { a: [], b: [] } });
  const now = { ...writePlayed(before, [played({ channelId: "c", tick: 0 }), played({ channelId: "b", tick: 0 })], { bpm: 120, swing: 0, q: S16, newId }).pattern, name: "Renamed" };
  expect(restoreChannels(now, before, ["b", "c"])).toEqual({ ...before, name: "Renamed" });
});

describe("knobs and keys", () => {
  it("velocity curves keep the ends and bend the middle", () => {
    for (const c of ["soft", "normal", "hard"] as const) expect(velocityOf(127, c)).toBe(1);
    expect(velocityOf(64, "soft")).toBeGreaterThan(velocityOf(64, "normal"));
    expect(velocityOf(64, "hard")).toBeLessThan(velocityOf(64, "normal"));
    expect(velocityOf(3, "fixed", 0.6)).toBe(0.6);
  });
  it("soft takeover: silent until the knob passes the value, then follows, and lets go if the value moves elsewhere", () => {
    let s: Takeover = { last: null, sent: null };
    let value = 0.5;
    const turn = (x: number) => { const r = takeover(s, x, value); s = r.state; if (r.apply) value = x; return value; };
    expect(turn(0.1)).toBe(0.5);
    expect(turn(0.3)).toBe(0.5);
    expect(turn(0.6)).toBe(0.6); // passed it between two messages
    expect(turn(0.9)).toBe(0.9);
    value = 0.2; // moved with the mouse
    expect(turn(0.88)).toBe(0.2);
    expect(turn(0.1)).toBe(0.1);
  });
  it("names chords, inversions included", () => {
    expect(chordName([57, 60, 64])).toBe("Am");
    expect(chordName([52, 60, 67])).toBe("C/E");
    expect(chordName([57, 60, 64, 67])).toBe("Am7");
    expect(chordName([60])).toBe("C");
    expect(chordName([60, 61, 62])).toBe("C C# D");
  });
});

