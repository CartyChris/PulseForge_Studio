import { describe, expect, it } from "vitest";
import { BALANCE, balance, hitEnergy, KICK_LUFS, kindOf, loudnessTarget, noteEnergy } from "../../shared/part-levels";
import { KIT_ENERGY, PRESET_ENERGY } from "../../shared/part-levels.generated";
import { LoudnessMeter } from "../../shared/loudness";
import { buildProduction, GENRE_IDS, ProductionSpecSchema } from "../../shared/producer";
import { DRUM_KITS } from "../engine/kits";
import { INSTRUMENT_PRESETS } from "../engine/instruments";
import { resolvePreset } from "./production";

const make = (genre: string, more: object = {}) => {
  const prod = buildProduction(ProductionSpecSchema.parse({ genre, seed: 7, ...more })), i = prod.spec.instruments;
  return balance(prod, i.kit, { bass: resolvePreset(i.bass), chords: resolvePreset(i.chords), melody: resolvePreset(i.melody), counter: resolvePreset(i.counter) });
};

describe("the loudness table", () => {
  it("has every kit sound and every preset", () => {
    for (const k of DRUM_KITS) for (const s of k.sounds) expect(KIT_ENERGY[k.id]?.[s.role], s.id).toBeTypeOf("number");
    expect(INSTRUMENT_PRESETS.filter((p) => PRESET_ENERGY[p.id]?.length !== 6).map((p) => p.id), "run `npm run levels`").toEqual([]);
  });
  it("still matches the drums (a kit from each corner; presets are checked in the browser)", () => {
    for (const id of ["trap-808", "house", "lofi-dust", "glitch-lab"]) for (const role of ["kick", "snare", "clap", "hat-closed", "hat-open", "perc"]) {
      const m = new LoudnessMeter(44100, 1, false);
      m.push([DRUM_KITS.find((k) => k.id === id)!.sounds.find((s) => s.role === role)!.render()]);
      m.push([new Float32Array(4410)]);
      const energy = 10 * Math.log10((m as unknown as { steps: number[] }).steps.reduce((a, b) => a + b, 0) / 10);
      expect(Math.abs(energy - KIT_ENERGY[id]![role]!), `${id}/${role}`).toBeLessThan(1.5);
    }
  });
});

describe("a part's loudness from its notes", () => {
  it("grows with length, touch and number of notes", () => {
    const e = (sec: number, v = 0.8) => noteEnergy("forge-sub-pure", "Bass", 36, sec, v)!;
    expect(e(2)).toBeGreaterThan(e(0.5));
    expect(e(4)).toBeGreaterThan(e(2) * 1.5); // a held note keeps adding up
    expect(e(1, 0.4)).toBeCloseTo(e(1) / 4, 5);
    expect(hitEnergy("house", "kick", 1)).toBeCloseTo(hitEnergy("house", "kick", 0.5) * 4, 6);
    expect(noteEnergy("no-such-preset", "Bass", 36, 1, 1)).toBeNull();
  });
  it("sorts drum sounds into the places of a mix", () => {
    expect(["kick", "clap", "hat-closed", "hat-open", "shaker", "tom-low", "riser"].map(kindOf)).toEqual(["kick", "snare", "hats", "open", "perc", "tom", "fx"]);
  });
});

describe("balance", () => {
  it("gives every part of every genre a sane place and loudness to work with", () => {
    for (const g of GENRE_IDS) {
      const l = make(g), b = BALANCE[g];
      for (const [role, v] of Object.entries(l.drums)) { expect(v, `${g} ${role}`).toBeGreaterThanOrEqual(-30); expect(v, `${g} ${role}`).toBeLessThanOrEqual(12); }
      for (const role of ["bass", "chords", "melody"] as const) {
        const [channel, strip] = l.parts[role]!;
        expect(channel + strip, `${g} ${role}`).toBeLessThan(24); // never pinned at both ends: there is level to spare
      }
      expect(b.bass).toBeGreaterThan(b.melody);
      expect(b.melody).toBeGreaterThan(b.hats);
      expect(l.driveDb).toBeGreaterThan(0);
      expect(l.driveDb).toBeLessThan(18);
      expect(loudnessTarget({ genre: g })).toBeGreaterThan(-14);
      expect(loudnessTarget({ genre: g })).toBeLessThanOrEqual(-8);
    }
    expect(KICK_LUFS).toBeLessThan(-14); // headroom before the master
  });
  it("turns a loud sound down and a quiet one up, so swapping an instrument keeps the mix", () => {
    const at = (id: string) => { const [c, s] = make("lofi", { instruments: { chords: id } }).parts.chords!; return c + s; };
    const energy = (id: string) => PRESET_ENERGY[id]![1]!;
    const [quiet, loud] = ["grand-piano", "piano-lofi", "ep-warm", "supersaw-chords", "forge-pad-velour"].sort((a, b) => energy(a) - energy(b)).filter((_, i, all) => i === 0 || i === all.length - 1) as [string, string];
    expect(at(quiet)).toBeGreaterThan(at(loud) + 3);
  });
});
