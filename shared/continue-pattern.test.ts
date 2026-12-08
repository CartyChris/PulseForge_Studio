import { describe, it, expect } from "vitest";
import { continuePattern, drumRole, answerPhrase } from "./continue-pattern";
import type { Channel, Pattern } from "./project";

const ch = (id: string, name: string, synth = false) => ({ id, name, instrument: synth ? { type: "synth" as const, synthId: "pluck", presetId: "x", params: {} } : { type: "drum-sound" as const, kitId: "k", soundId: name.toLowerCase() } }) as Pick<Channel, "id" | "name" | "instrument">;
const channels = [ch("k", "Kick"), ch("s", "Snare"), ch("h", "Hat"), ch("m", "Lead", true)];
const st = (...idx: number[]) => idx.map((index) => ({ index, velocity: 0.8, probability: 1, micro: 0 }));
const pattern: Pattern = {
  id: "p1", name: "Verse", color: "#fff", lengthSteps: 16, swing: 0.1,
  steps: { k: st(0, 6, 10), s: st(4, 12), h: st(0, 2, 4, 6, 8, 10, 12, 14) },
  notes: { m: [60, 63, 67, 70].map((pitch, i) => ({ id: `n${i}`, pitch, startTick: i * 48, lengthTicks: 40, velocity: 0.8, pan: 0, probability: 1 })) },
};

describe("continuePattern", () => {
  it("keeps the kick backbone exactly and the snare outside the fill beat", () => {
    const out = continuePattern(pattern, channels, 7);
    expect(out.steps.k!.map((s) => s.index)).toEqual([0, 6, 10]);
    expect(out.steps.s!.filter((s) => s.index < 12).map((s) => s.index)).toEqual([4]);
    expect(out.steps.s!.some((s) => s.index === 15)).toBe(true); // fill always lands the turnaround
  });
  it("is a new pattern that differs from the source (not a clone)", () => {
    const out = continuePattern(pattern, channels, 7);
    expect(out.id).not.toBe(pattern.id);
    expect(out.name).toBe("Verse (answer)");
    expect(JSON.stringify(out.notes.m!.map((n) => [n.pitch, n.startTick]))).not.toBe(JSON.stringify(pattern.notes.m!.map((n) => [n.pitch, n.startTick])));
  });
  it("answers only with pitches the phrase already uses (stays in key), within the pattern length", () => {
    for (let seed = 1; seed < 40; seed++) {
      const out = continuePattern(pattern, channels, seed);
      const pool = new Set(pattern.notes.m!.map((n) => n.pitch));
      for (const n of out.notes.m!) {
        expect(pool.has(n.pitch)).toBe(true);
        expect(n.startTick + n.lengthTicks).toBeLessThanOrEqual(16 * 24);
      }
      for (const s of Object.values(out.steps).flat()) expect(s.index).toBeLessThan(16);
    }
  });
  it("is deterministic per seed", () => {
    const strip = (p: Pattern) => JSON.stringify({ s: p.steps, n: Object.values(p.notes).flat().map((n) => [n.pitch, n.startTick, n.velocity]) });
    expect(strip(continuePattern(pattern, channels, 3))).toBe(strip(continuePattern(pattern, channels, 3)));
  });
  it("roles: synths are melodic, drums are classified", () => {
    expect(drumRole(channels[3]!)).toBeNull();
    expect(drumRole(channels[0]!)).toBe("kick");
    expect(drumRole(channels[2]!)).toBe("hat");
  });
  it("empty phrase stays empty (negative control)", () => {
    expect(answerPhrase([], 384, () => 0.5)).toEqual([]);
  });
});
