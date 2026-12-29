/** Every Forge sound, rendered and measured: loudness, tuning, tail. */
import { describe, it, expect } from "vitest";
import { FORGE_PRESETS, forgePresetNote } from "./presets";
import { completeForgeParams, FORGE_PARAMS } from "./params";
import { loudness } from "./loudness";
import { surprise } from "./surprise";
import { levelledGain } from "./core";
import { db, Forge, hzOf, play, rms, spectrum, SR } from "./testkit";

describe("Forge presets", () => {
  it("at least 64, spread over what a producer reaches for, all with their own settings", () => {
    expect(FORGE_PRESETS.length).toBeGreaterThanOrEqual(64);
    const of = (c: string) => FORGE_PRESETS.filter((p) => p.category === c).length;
    for (const [c, n] of [["Bass", 15], ["Synth Leads", 12], ["Synth Pads", 6], ["Keys", 3], ["Brass", 3], ["Organ", 3], ["FX", 4], ["Ensemble", 3], ["Supersaw", 3]] as const) expect(of(c), c).toBeGreaterThanOrEqual(n);
    expect(new Set(FORGE_PRESETS.map((p) => p.id)).size).toBe(FORGE_PRESETS.length);
    expect(new Set(FORGE_PRESETS.map((p) => p.name)).size).toBe(FORGE_PRESETS.length);
    const keys = new Set(FORGE_PARAMS.map((p) => p.key));
    for (const p of FORGE_PRESETS) {
      for (const k of Object.keys(p.params)) expect(keys.has(k), `${p.id}: ${k}`).toBe(true);
      expect(completeForgeParams(p.params), p.id).toMatchObject(p.params); // nothing out of range
    }
  });

  it("all equally loud: within 2 LU of each other's target at velocity 0.8", () => {
    const rows = FORGE_PRESETS.map((p) => { const sec = p.category === "FX" ? 4 : 1.5, { L, R } = play(p.params, [{ midi: forgePresetNote(p.id), dur: sec }], sec + 0.3); return { id: p.id, lufs: loudness(L, R) }; });
    console.log("[forge] loudness:", Math.min(...rows.map((r) => r.lufs)).toFixed(1), "to", Math.max(...rows.map((r) => r.lufs)).toFixed(1), "LUFS over", rows.length, "presets");
    expect(rows.filter((r) => Math.abs(r.lufs + 21) > 2)).toEqual([]);
  }, 90_000);

  it("the pitched ones are in tune within 5 cents", () => {
    const off: string[] = [];
    for (const p of FORGE_PRESETS) {
      if (p.category === "FX") continue;
      const midi = forgePresetNote(p.id), N = 32768;
      // one copy per oscillator and no vibrato: what is measured is the tuning, not the chorus around it
      const still = { ...p.params, aUni: 1, bUni: 1, chMix: 0, rMix: 0, dMix: 0, l1Rate: 0.02, l1Sync: 0, l2Rate: 0.02, l3Rate: 0.02, e1D: Math.max(p.params.e1D ?? 0.3, 3), e1S: 1 };
      const { L } = play(still, [{ midi, dur: 3 }], 0.7 + N / SR);
      const s = spectrum(L, 0.6 * SR, N), bin = SR / N;
      let best = 1e9;
      for (const oct of [-1, 0, 1, 2]) { // the strongest octave of the note
        const hz = hzOf(midi + oct * 12);
        let k = Math.round(hz / bin);
        for (let j = Math.ceil((hz * 0.96) / bin); j <= (hz * 1.04) / bin; j++) if (s[j]! > s[k]!) k = j;
        if (s[k]! < Math.max(...s) * 0.05) continue;
        const [a, b, c] = [db(s[k - 1]!), db(s[k]!), db(s[k + 1]!)];
        const cents = 1200 * Math.log2(((k + (a - c) / (2 * (a - 2 * b + c))) * bin) / hz);
        if (Math.abs(cents) < Math.abs(best)) best = cents;
      }
      if (Math.abs(best) > 5) off.push(`${p.id}: ${best === 1e9 ? "no octave of the note stands out" : `${best.toFixed(1)} cents`}`);
    }
    expect(off).toEqual([]);
  }, 90_000);

  it("tails die away cleanly: no click at the end, silent 5 s after the release", () => {
    const bad: string[] = [];
    for (const p of FORGE_PRESETS) {
      const release = 1 + (p.params.e1R ?? 0.15) + 5;
      const { L, R } = play(p.params, [{ midi: forgePresetNote(p.id), dur: 1 }], release + 0.5);
      const tail = db(Math.max(rms(L, release * SR), rms(R, release * SR)));
      if (tail > -70) bad.push(`${p.id}: ${tail.toFixed(0)} dB`);
      let jump = 0;
      for (let i = Math.round(2 * SR); i < L.length; i++) jump = Math.max(jump, Math.abs(L[i]! - L[i - 1]!));
      if (jump > 0.25) bad.push(`${p.id}: click of ${jump.toFixed(2)}`);
    }
    expect(bad).toEqual([]);
  }, 120_000);

  it("Surprise me: always different, always playable, always as loud", () => {
    let seed = 11;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const kinds = [...new Set(FORGE_PRESETS.map((p) => p.category))].filter((c) => c !== "FX"), seen = new Set<string>(), bad: string[] = [];
    for (let i = 0; i < 60; i++) {
      const kind = kinds[i % kinds.length]!, { params, from } = surprise(kind, rnd), base = completeForgeParams(FORGE_PRESETS.find((p) => p.id === from)!.params), note = forgePresetNote(from);
      expect(completeForgeParams(params)).toEqual(params);
      for (const k of ["mode", "aOct", "aSemi", "aFine", "bOct", "bSemi", "bFine", "subOct", "glide"]) expect(params[k], `${from} ${k}`).toBe(base[k]!);
      params.gain = levelledGain(Forge, params, note);
      const { L, R } = play(params, [{ midi: note, dur: 1.2 }], 1.5), lufs = loudness(L, R);
      if (Math.abs(lufs + 21) > 2) bad.push(`${from}: ${lufs.toFixed(1)} LUFS`);
      seen.add(JSON.stringify(params));
    }
    expect(bad).toEqual([]);
    expect(seen.size).toBe(60);
  }, 90_000);

  it("the four macros do something on every sound", () => {
    const dull: string[] = [];
    for (const p of FORGE_PRESETS) {
      const midi = forgePresetNote(p.id), base = play(p.params, [{ midi, dur: 0.4 }], 0.6).L;
      for (let m = 1; m <= 4; m++) {
        const x = play({ ...p.params, [`mac${m}`]: 1 }, [{ midi, dur: 0.4 }], 0.6).L;
        const change = rms(x.map((v, i) => v - base[i]!)) / rms(base);
        if (!(change > 0.03)) dull.push(`${p.id} macro ${m}: ${(change * 100).toFixed(1)}%`);
      }
    }
    expect(dull).toEqual([]);
  }, 120_000);
});
