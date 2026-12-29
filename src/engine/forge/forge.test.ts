/** Forge's sound engine, measured: the worklet file is loaded as it ships and rendered block by block. */
import { describe, it, expect } from "vitest";
import { DEST_NAMES, FORGE_PARAMS, forgeParam, fromKnob, showValue, completeForgeParams, SOURCE_NAMES, SYNC_NAMES, TABLE_NAMES, toKnob } from "./params";
import { db, engineFor, Forge, hzOf, play, rms, spectrum, SR, type Note } from "./testkit";

/** one plain oscillator, no filter, no effects, full sustain */
const plain = { f1Type: 0, e1A: 0.001, e1S: 1, e1R: 0.05, velAmt: 0, aLevel: 1, aRand: 0 };
const SAW = 2 / 3;

/** level of harmonic 1, and the strongest thing that is not a harmonic */
function purity(x: Float32Array, at: number, hz: number) {
  const s = spectrum(x, at), bin = SR / 16384;
  let fund = 0, stray = 0;
  for (let k = 4; k < s.length; k++) {
    const h = (k * bin) / hz;
    if (Math.abs(h - Math.round(h)) * hz < 6 * bin && h > 0.5) { if (Math.round(h) === 1) fund = Math.max(fund, s[k]!); } else stray = Math.max(stray, s[k]!);
  }
  return db(stray) - db(fund);
}
const jump = (x: Float32Array, from = 1, to = x.length) => { let m = 0; for (let i = from; i < to; i++) m = Math.max(m, Math.abs(x[i]! - x[i - 1]!)); return m; };
/** frequency from the spectrum's strongest bin near `hz`, refined between bins */
const pitchOf = (x: Float32Array, at: number, hz: number, N = 32768) => {
  const s = spectrum(x, at, N), bin = SR / N;
  let k = Math.round(hz / bin);
  for (let j = Math.floor((hz * 0.94) / bin); j <= (hz * 1.06) / bin; j++) if (s[j]! > s[k]!) k = j;
  const [a, b, c] = [db(s[k - 1]!), db(s[k]!), db(s[k + 1]!)];
  return (k + (a - c) / (2 * (a - 2 * b + c))) * bin;
};
const cents = (hz: number, want: number) => 1200 * Math.log2(hz / want);

describe("Forge controls", () => {
  it("the panel's list and the sound engine's list are the same", () => {
    expect([...Forge.KEYS].sort()).toEqual(FORGE_PARAMS.map((p) => p.key).sort());
    expect([...Forge.STEPPED].sort()).toEqual(FORGE_PARAMS.filter((p) => p.step === 1).map((p) => p.key).sort());
    expect(Forge.TABLES.map((t: any) => t.name)).toEqual(TABLE_NAMES);
    expect(Forge.SOURCES).toEqual(SOURCE_NAMES);
    expect(Forge.DESTS).toEqual(DEST_NAMES);
    expect(Forge.SYNC_NAMES).toEqual(SYNC_NAMES);
  });

  it("knobs go there and back, and broken project data is repaired", () => {
    for (const d of FORGE_PARAMS) for (const x of [d.min, d.default, d.max]) {
      expect(fromKnob(d, toKnob(d, x)), d.key).toBeCloseTo(x, 1);
      expect(showValue(d, x).length, d.key).toBeGreaterThan(0);
    }
    const fixed = completeForgeParams({ f1Cut: 1e9, aUni: 2.4, e1S: Number.NaN, nonsense: 4 } as Record<string, number>);
    expect(fixed.f1Cut).toBe(20000);
    expect(fixed.aUni).toBe(2);
    expect(fixed.e1S).toBe(forgeParam("e1S").default);
    expect("nonsense" in fixed).toBe(false);
  });
});

describe("Forge waves", () => {
  it("has 24 different, finite, equally loud tables with no DC", () => {
    expect(Forge.TABLES.length).toBe(24);
    const seen = new Set<string>();
    for (let t = 0; t < 24; t++) {
      const table = Forge.getTable(t, true), first = table.levels[0] as Float32Array, row = Forge.LEVELS[0].n + 1;
      for (let f = 0; f < Forge.FRAMES; f++) {
        const w = first.subarray(f * row, f * row + row - 1);
        expect(w.every(Number.isFinite), `${TABLE_NAMES[t]} frame ${f}`).toBe(true);
        expect(Math.abs(w.reduce((a, b) => a + b, 0) / w.length), `${TABLE_NAMES[t]} DC`).toBeLessThan(1e-3);
        expect(rms(w), `${TABLE_NAMES[t]} frame ${f} level`).toBeCloseTo(0.3536, 2);
      }
      seen.add([5, 700, 1500].map((i) => first[i + 7 * row]!.toFixed(3)).join());
      expect(jump(first.subarray(0, row - 1).map((v, i) => v - first[15 * row + i]!)), `${TABLE_NAMES[t]} never morphs`).toBeGreaterThan(1e-4);
    }
    expect(seen.size).toBe(24);
  });

  it("Analog is a sine, a triangle, a saw and a square at its four marks", () => {
    const re = new Float64Array(1024), im = new Float64Array(1024);
    const harmonics = (frame: number) => { Forge.frameSpectrum(Forge.TABLES[0], frame, re, im); return [1, 2, 3, 4, 5].map((h) => Math.hypot(re[h]!, im[h]!) / Math.hypot(re[1]!, im[1]!)); };
    const near = (got: number[], want: number[]) => got.forEach((g, i) => expect(g).toBeCloseTo(want[i]!, 3));
    near(harmonics(0), [1, 0, 0, 0, 0]);
    near(harmonics(5), [1, 0, 1 / 9, 0, 1 / 25]);
    near(harmonics(10), [1, 1 / 2, 1 / 3, 1 / 4, 1 / 5]);
    near(harmonics(15), [1, 0, 1 / 3, 0, 1 / 5]);
  });

  it("a saw stays free of aliasing up the keyboard: strays below -60 dB, C7 included", () => {
    const rows = [36, 60, 84, 96, 103, 108].map((m) => ({ m, stray: purity(play({ ...plain, aPos: SAW }, [{ midi: m, dur: 2 }], 0.6).L, 6000, hzOf(m)) }));
    console.log("[forge] saw, strongest inharmonic part:", rows.map((r) => `${r.m}: ${r.stray.toFixed(0)} dB`).join(", "));
    for (const r of rows) expect(r.stray, `note ${r.m}`).toBeLessThan(-60);
  });

  it("and keeps its brightness: the C4 saw still has harmonics at 14 kHz", () => {
    const s = spectrum(play({ ...plain, aPos: SAW }, [{ midi: 60, dur: 2 }], 0.6).L, 6000), at = (h: number) => Math.max(...s.slice(Math.round((hzOf(60) * h) / (SR / 16384)) - 2).slice(0, 5));
    expect(db(at(54)) - db(at(1))).toBeGreaterThan(20 * Math.log10(1 / 54) - 2);
  });

  it("warps change the sound; the four of them stay in tune", () => {
    const base = play({ ...plain, aPos: SAW, bPos: 0 }, [{ midi: 57, dur: 2 }], 1).L;
    for (let warp = 1; warp <= 4; warp++) {
      const x = play({ ...plain, aPos: SAW, bPos: 0, aWarp: warp, aWarpAmt: 0.4 }, [{ midi: 57, dur: 2 }], 1).L;
      expect(rms(x.map((v, i) => v - base[i]!), 6000) / rms(base, 6000), `warp ${warp}`).toBeGreaterThan(0.1);
      expect(Math.abs(cents(pitchOf(x, 6000, hzOf(57)), hzOf(57))), `warp ${warp}`).toBeLessThan(2);
      expect(purity(x, 6000, hzOf(57)), `warp ${warp} aliasing`).toBeLessThan(-40);
    }
  });
});

describe("Forge pitch and time", () => {
  it("plays every C within 1 cent, with octave, semitone, fine and bend on top", () => {
    for (const m of [36, 48, 60, 72, 84, 96]) expect(Math.abs(cents(pitchOf(play(plain, [{ midi: m, dur: 2 }], 1).L, 8000, hzOf(m)), hzOf(m))), `note ${m}`).toBeLessThan(1);
    const up = play({ ...plain, aOct: 1, aSemi: 7, aFine: 25 }, [{ midi: 48, dur: 2 }], 1).L;
    expect(Math.abs(cents(pitchOf(up, 8000, hzOf(67.25)), hzOf(67.25)))).toBeLessThan(1);
    const bent = play(plain, [{ midi: 60, dur: 2 }], 1, { each: (e, i) => { if (i === 0) e.push({ t: "bend", frame: 0, x: 2 }); } }).L;
    expect(Math.abs(cents(pitchOf(bent, 12000, hzOf(62)), hzOf(62)))).toBeLessThan(1);
  });

  it("unison spreads around the note and into stereo without moving the centre", () => {
    const x = play({ ...plain, aUni: 7, aDet: 0.4, aSpread: 1, aRand: 1, aPos: SAW }, [{ midi: 60, dur: 3 }], 2.5);
    const s = spectrum(x.L.map((v, i) => v + x.R[i]!), 6000, 65536), bin = SR / 65536;
    let sum = 0, top = 0, low = 1e9, high = 0;
    const peak = Math.max(...s.slice(Math.round(240 / bin), Math.round(285 / bin)));
    for (let k = Math.round(240 / bin); k < 285 / bin; k++) { if (s[k]! < peak * 0.1) continue; sum += s[k]! ** 2; top += s[k]! ** 2 * k * bin; low = Math.min(low, k * bin); high = Math.max(high, k * bin); }
    expect(Math.abs(cents(top / sum, hzOf(60)))).toBeLessThan(12);
    expect(cents(high, low)).toBeGreaterThan(25);
    expect(rms(x.L.map((v, i) => v - x.R[i]!), 6000)).toBeGreaterThan(rms(x.L, 6000) * 0.3);
  });

  it("a note starts on its exact sample, whatever the block size", () => {
    for (const block of [128, 256, 1024]) {
      const { L } = play({ ...plain, e1A: 0 }, [{ midi: 60, t: 1000 / SR, dur: 0.2 }], 0.1, { block });
      expect(L.slice(0, 1000).every((v) => v === 0)).toBe(true);
      expect(L.findIndex((v) => Math.abs(v) > 1e-7)).toBeLessThan(1004);
    }
  });

  it("the same notes give the same samples: twice, in other blocks, and queued early or late", () => {
    const patch = { aUni: 5, bOn: 1, bTable: 17, bUni: 3, noiseLevel: 0.2, l1Shape: 6, m1Src: 4, m1Dst: 14, m1Amt: 0.4, f1Cut: 2000, fxChorus: 1, fxDelay: 1, fxReverb: 1, fxDrive: 1 };
    const notes: Note[] = [{ midi: 48, dur: 0.4 }, { midi: 60, t: 0.111, dur: 0.3 }, { midi: 67, t: 0.25, dur: 0.5 }];
    const a = play(patch, notes, 1.024), b = play(patch, notes, 1.024), big = play(patch, notes, 1.024, { block: 1024 });
    expect(b.L).toEqual(a.L);
    expect(big.R).toEqual(a.R);
    // live, a note arrives a moment before it is due; offline, all of them are there from the start
    const late = play(patch, [], 1.024, { each: (e, i) => notes.forEach(({ midi, t = 0, dur }, id) => { const at = Math.round(t * SR); if (i === Math.max(0, Math.floor(at / 128) - 5)) { e.push({ t: "on", frame: at, id, midi, vel: 0.8, pan: 0 }); e.push({ t: "off", frame: at + Math.round(dur! * SR), id }); } }) });
    expect(late.L).toEqual(a.L);
    expect(rms(a.L)).toBeGreaterThan(0.01);
  });

  it("tempo-synced movement follows the tempo", () => {
    const wob = (bpm: number) => {
      const { e } = play({ ...plain, l1Shape: 2, l1Sync: 6, m1Src: 4, m1Dst: 1, m1Amt: 0.2 }, [{ midi: 48, dur: 3 }], 0.3, { opts: { bpm } });
      return e.snapshot().lph[0];
    };
    expect(wob(120)).toBeCloseTo(0.6, 1); // a quarter note is 0.5 s
    expect(wob(60)).toBeCloseTo(0.3, 1);
  });
});

describe("Forge envelopes", () => {
  it("attack, decay and release take the time they say", () => {
    const env = (at: number) => play({ ...plain, e1A: 0.1, e1D: 0.2, e1S: 0.5, e1R: 0.3, e1C: 0 }, [{ midi: 60, dur: 0.6 }], at).e.snapshot().env[0];
    expect(env(0.05)).toBeCloseTo(0.5, 1);
    expect(env(0.1)).toBeCloseTo(1, 1);
    expect(env(0.2)).toBeCloseTo(0.75, 1);
    expect(env(0.45)).toBeCloseTo(0.5, 2);
    expect(env(0.75)).toBeCloseTo(0.25, 1);
    expect(env(0.95)).toBe(0);
    const { L } = play({ ...plain, e1R: 0.3 }, [{ midi: 60, dur: 0.6 }], 1.2);
    expect(rms(L, Math.round(0.8 * SR), Math.round(0.85 * SR))).toBeGreaterThan(1e-4);
    expect(rms(L, Math.round(0.91 * SR))).toBe(0);
  });
  it("the curve bends it: fast first (up), slow first (down)", () => {
    const half = (e1C: number) => play({ ...plain, e1A: 0.2, e1C }, [{ midi: 60 }], 0.1).e.snapshot().env[0];
    expect(half(0.6)).toBeGreaterThan(0.75);
    expect(half(-0.6)).toBeLessThan(0.25);
  });
});

describe("Forge filters", () => {
  const through = (p: Record<string, number>, midi: number) => rms(play({ ...plain, aPos: 0, ...p }, [{ midi, dur: 2 }], 0.6).L, 12000);
  it("each type passes and stops what its name says", () => {
    const low = (p: object, m: number) => db(through({ f1Cut: 1000, f1Res: 0, ...p }, m)) - db(through({}, m));
    expect(low({ f1Type: 1 }, 36)).toBeGreaterThan(-1.5);
    expect(low({ f1Type: 1 }, 108)).toBeLessThan(-40); // 2 octaves up at 24 dB each
    expect(low({ f1Type: 2 }, 36)).toBeGreaterThan(-1.5);
    expect(low({ f1Type: 2 }, 108)).toBeLessThan(-21);
    expect(low({ f1Type: 3 }, 36)).toBeLessThan(-40);
    expect(low({ f1Type: 3 }, 108)).toBeGreaterThan(-1.5);
    expect(low({ f1Type: 4 }, 83)).toBeGreaterThan(low({ f1Type: 4 }, 40) + 12);
    expect(low({ f1Type: 5, f1Cut: hzOf(83) }, 83)).toBeLessThan(-20);
    expect(low({ f1Type: 5 }, 40)).toBeGreaterThan(-1.5);
  });
  it("resonance lifts the cutoff, key tracking keeps the colour, and serial differs from side by side", () => {
    expect(through({ f1Type: 2, f1Cut: 1000, f1Res: 0.8 }, 83)).toBeGreaterThan(through({ f1Type: 2, f1Cut: 1000, f1Res: 0 }, 83) * 2);
    const tracked = (m: number) => db(through({ f1Type: 1, f1Cut: 400, f1Key: 1 }, m));
    expect(Math.abs(tracked(48) - tracked(84))).toBeLessThan(1.5);
    const two = { f1Type: 1, f1Cut: 500, f2Type: 3, f2Cut: 2000 };
    expect(through({ ...two, filtPar: 1 }, 40)).toBeGreaterThan(through({ ...two, filtPar: 0 }, 40) * 8);
  });
  it("fuzz: every type at full resonance with everything jumping never blows up", () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    let worst = 0, healed = 0;
    for (let round = 0; round < 84; round++) {
      const p: Record<string, number> = Object.fromEntries(FORGE_PARAMS.map((d) => [d.key, d.min + rnd() * (d.max - d.min)]));
      Object.assign(p, { gain: 0, f1Type: 1 + (round % 7), f2Type: Math.floor(rnd() * 8), f1Res: 1, l1Rate: 30, m1Src: 4, m1Dst: 14, m1Amt: 1, m2Src: 5, m2Dst: 15, m2Amt: 1 });
      const e = engineFor(p), a = new Float32Array(128), b = new Float32Array(128), heal = e.heal.bind(e);
      e.heal = () => { healed++; heal(); };
      for (let i = 0; i < 10; i++) e.push({ t: "on", frame: i * 1500, id: i, midi: 20 + Math.floor(rnd() * 90), vel: rnd(), pan: 0 });
      for (let i = 0; i < 250; i++) {
        if (i % 4 === 0) e.setParams({ f1Cut: 20 * 1000 ** rnd(), f1Res: rnd() > 0.5 ? 1 : 0, f2Cut: 20 * 1000 ** rnd(), f2Res: 1 });
        e.render(a, b, 128, i * 128);
        for (let j = 0; j < 128; j++) { if (!Number.isFinite(a[j]!)) throw new Error(`round ${round}: not a number`); worst = Math.max(worst, Math.abs(a[j]!)); }
      }
    }
    console.log(`[forge] filter fuzz: loudest sample ${worst.toFixed(2)}, emergency resets ${healed}`);
    expect(healed).toBe(0);
    expect(worst).toBeLessThan(6);
  });
});

describe("Forge playing", () => {
  it("steals voices without a click", () => {
    const sine = { ...plain, aPos: 0, e1A: 0.004, voices: 2, f1Type: 0 };
    const calm = jump(play({ ...sine, voices: 16 }, [{ midi: 45, dur: 1 }, { midi: 52, dur: 1 }], 0.5).L);
    const { L, e } = play(sine, [{ midi: 45, dur: 1 }, { midi: 52, dur: 1 }, { midi: 57, t: 0.2, dur: 1 }, { midi: 40, t: 0.2513, dur: 1 }], 0.5);
    expect(jump(L)).toBeLessThan(calm * 2);
    expect(e.snapshot().voices).toBe(2);
  });

  it("more notes than voices: the newest always sound and nothing sticks", () => {
    const { e, L } = play({ ...plain, voices: 16, aPos: SAW }, Array.from({ length: 60 }, (_, i) => ({ midi: 30 + i, t: i * 0.003, dur: 0.5 })), 1.5);
    expect(L.every(Number.isFinite)).toBe(true);
    expect(e.snapshot().voices).toBe(0);
  });

  it("one-note mode glides; tied mode slides only between notes that touch, and does not start over", () => {
    const at = (p: object, notes: Note[], sec: number) => { const { e } = play({ ...plain, ...p }, notes, sec); return { pitch: e.newest.pitch as number, env: e.newest.lev[0] as number, voices: e.snapshot().voices as number }; };
    const touching: Note[] = [{ midi: 48, dur: 0.3 }, { midi: 60, t: 0.3, dur: 0.3 }], apart: Note[] = [{ midi: 48, dur: 0.1 }, { midi: 60, t: 0.3, dur: 0.3 }];
    const slow = { glide: 0.2, e1A: 0.1, e1R: 0.02 };
    const mid = at({ mode: 2, ...slow }, touching, 0.4);
    expect(mid.pitch).toBeGreaterThan(52); expect(mid.pitch).toBeLessThan(56);
    expect(mid.env).toBeCloseTo(1, 2);
    expect(mid.voices).toBe(1);
    expect(at({ mode: 2, ...slow }, apart, 0.31).pitch).toBe(60);
    expect(at({ mode: 1, ...slow }, apart, 0.35).pitch).toBeLessThan(56);
    // let go of the top note: back to the one still held
    expect(at({ mode: 1, glide: 0 }, [{ midi: 48, dur: 1 }, { midi: 60, t: 0.2, dur: 0.1 }], 0.5).pitch).toBe(48);
  });

  it("slide notes bend a ringing note to a new pitch", () => {
    const { L } = play(plain, [{ midi: 48, dur: 2 }], 1.2, { each: (e, i) => { if (i === 0) e.push({ t: "glide", frame: 0.2 * SR, id: 0, midi: 55, dur: 0.1 }); } });
    expect(Math.abs(cents(pitchOf(L, 0.4 * SR, hzOf(55)), hzOf(55)))).toBeLessThan(1);
  });

  it("stop silences queued notes, and an idle Forge does nothing at all", () => {
    const { e, L } = play(plain, [{ midi: 60, dur: 9 }, { midi: 64, t: 0.3, dur: 9 }], 1, { each: (e, i) => { if (i === 60) e.releaseAll(); } });
    expect(rms(L, 0.3 * SR)).toBe(0);
    expect(e.asleep).toBe(true);
    expect(e.render(new Float32Array(128), new Float32Array(128), 128)).toBe(false);
  });

  it("velocity, pan, mod wheel and macros reach the sound", () => {
    const loud = (p: object, n: Partial<Note>) => rms(play({ ...plain, ...p }, [{ midi: 60, dur: 1, ...n }], 0.5).L, 6000);
    expect(loud({ velAmt: 1 }, { vel: 0.3 })).toBeLessThan(loud({ velAmt: 1 }, { vel: 1 }) * 0.4);
    expect(loud({}, { pan: 1 })).toBeLessThan(1e-6);
    expect(loud({ aPos: SAW, f1Type: 1, f1Cut: 200, m1Src: 12, m1Dst: 14, m1Amt: 0.5, mac1: 1 }, {})).toBeGreaterThan(loud({ aPos: SAW, f1Type: 1, f1Cut: 200, m1Src: 12, m1Dst: 14, m1Amt: 0.5 }, {}) * 1.2);
  });

  it("turning a knob mid-note glides instead of clicking", () => {
    const steady = jump(play({ ...plain, aPos: 0, aLevel: 0.9 }, [{ midi: 45, dur: 2 }], 0.6).L);
    const { L } = play({ ...plain, aPos: 0, aLevel: 0.9 }, [{ midi: 45, dur: 2 }], 0.6, { each: (e, i) => { if (i === 100) e.setParams({ aLevel: 0.2 }); if (i === 150) e.setParams({ gain: 3 }); if (i === 180) e.setParams({ aTable: 0, aPos: 0.05 }); } });
    expect(jump(L)).toBeLessThan(steady * 1.6);
    expect(rms(L, 100 * 128 + 4000, 150 * 128)).toBeLessThan(rms(L, 4000, 100 * 128) * 0.3);
  });

  it("live, a newly chosen wave is computed a slice per block and the old one plays on until it is ready", () => {
    const { L, e } = play({ ...plain, aTable: 0 }, [{ midi: 60, dur: 2 }], 0.8, { opts: { offline: false }, each: (e, i) => { if (i === 50) e.setParams({ aTable: 18, aPos: 0.5 }); } });
    expect(rms(L, 50 * 128, 60 * 128)).toBeGreaterThan(0.05);
    expect(e.newest.tab[0].def.name).toBe("Snarl");
  });
});

describe("Forge speed", () => {
  it("8 notes, two 5-voice oscillators, both filters and all effects: well under a quarter of a core", () => {
    const heavy = { aUni: 5, bUni: 5, bOn: 1, bTable: 17, f1Type: 1, f1Cut: 3000, f1Res: 0.4, f2Type: 2, f2Cut: 9000, fxChorus: 1, fxDelay: 1, fxReverb: 1, fxDrive: 1, m1Src: 4, m1Dst: 1, m1Amt: 0.3 };
    const chord = [48, 52, 55, 59, 62, 64, 67, 71].map((midi) => ({ midi, dur: 9 }));
    const cost = () => { const t = performance.now(); play(heavy, chord, 2); return (performance.now() - t) / 2; };
    cost();
    const ms = Math.min(cost(), cost(), cost(), cost(), cost());
    const e = engineFor(heavy), a = new Float32Array(128), t = performance.now();
    for (let i = 0; i < 37500; i++) e.render(a, a, 128, i * 128);
    const idle = (performance.now() - t) / 100;
    console.log(`[forge] CPU per second of sound: ${ms.toFixed(0)} ms busy (${(ms / 10).toFixed(1)}% of a core), ${idle.toFixed(3)} ms idle`);
    expect(ms).toBeLessThan(250);
    expect(idle).toBeLessThan(1);
  });
});
