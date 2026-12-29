/** Every Forge control, one at a time, against the worklet file itself: with its section in use, turning it has to be heard. */
import { describe, it, expect } from "vitest";
import { FORGE_PARAMS } from "./params";
import { play, rms, SR, type Note } from "./testkit";

type Patch = Record<string, number>;
/** three soft notes, overlapping, none of them on C4 (where "follows keys" has nothing to do) */
const NOTES: Note[] = [{ midi: 50, dur: 0.5, vel: 0.5 }, { midi: 57, t: 0.3, dur: 0.6, vel: 0.5 }, { midi: 64, t: 0.36, dur: 0.4, vel: 0.5 }];
const link = (from: number, to: number, amount = 0.6): Patch => ({ m1Src: from, m1Dst: to, m1Amt: amount });

/** What has to be on for a control to have anything to do. */
function inUse(key: string): Patch {
  const osc = /^([ab])(On|Table|Pos|Oct|Semi|Fine|Uni|Det|Spread|Phase|Rand|Level|Pan|Warp|WarpAmt|Route)$/.exec(key);
  if (osc) return { bOn: osc[1] === "b" && osc[2] !== "On" ? 1 : 0, [`${osc[1]}Uni`]: /Det|Spread/.test(osc[2]!) ? 3 : 1, [`${osc[1]}Warp`]: osc[2] === "WarpAmt" ? 1 : 0, [`${osc[1]}WarpAmt`]: osc[2] === "Warp" ? 0.5 : 0, [`${osc[1]}Rand`]: osc[2] === "Rand" ? 1 : 0 };
  if (/^sub/.test(key)) return { subLevel: 0.8, ...(key === "subRoute" ? { f1Type: 3 } : {}) }; // a low cut takes the sub away
  if (/^noise/.test(key)) return { noiseLevel: 0.6, noiseType: key === "noiseRate" ? 3 : 0 };
  if (/^f1/.test(key)) return { f1Cut: 900, f1Res: 0.4, e2S: 0.5 };
  if (/^f2/.test(key) || key === "filtPar") return { f2Type: key === "f2Type" ? 0 : 3, f2Cut: 500, f2Res: 0.4, e2S: 0.5, f1Cut: 900 };
  if (/^e2/.test(key)) return { f1Cut: 300, f1Env: 5, e2S: 0.3, e2D: 0.1, e2R: 0.1 };
  if (/^e3/.test(key)) return { ...link(3, 14), f1Cut: 300, e3S: 0.3, e3D: 0.1, e3R: 0.1 };
  const lfo = /^l([123])/.exec(key);
  if (lfo) return { ...link(3 + Number(lfo[1]), 14), f1Cut: 700, [`l${lfo[1]}Rate`]: 5 };
  const slot = /^m(\d+)(Src|Dst|Amt)$/.exec(key);
  if (slot) return { f1Cut: 400, mac1: 1, [`m${slot[1]}Src`]: 12, [`m${slot[1]}Dst`]: 14, [`m${slot[1]}Amt`]: 0.5 };
  if (/^mac/.test(key)) return { ...link(11 + Number(key[3]), 14), f1Cut: 400 };
  if (key === "mode") return { glide: 0.1 };
  if (key === "glide") return { mode: 1 };
  if (/^(fxDrive|drive|tone)$/.test(key)) return { fxDrive: 1 };
  if (/^(fxC|ch)/.test(key)) return { fxChorus: 1, chMix: 0.8 };
  if (/^(fxDel|d[A-Z])/.test(key)) return { fxDelay: 1, dMix: 0.6, dSync: 11, dPing: key === "dFb" ? 0 : 1 };
  if (/^(fxR|r[A-Z])/.test(key)) return { fxReverb: 1, rMix: 0.6 };
  return {};
}

describe("Forge knobs", () => {
  // the bend range is what the keyboard's wheel multiplies by before a bend reaches the synth (see forge.test.ts for bends)
  const keys = FORGE_PARAMS.filter((d) => d.key !== "bendRange");
  it.each(keys.map((d) => [d.key, d] as const))("%s is heard", (key, d) => {
    const base: Patch = { velAmt: 0.6, f1Type: 2, f1Cut: 6000, aRand: 0, ...inUse(key) };
    const now = base[key] ?? d.default;
    // as far from here as it goes
    const other = /Phase$/.test(key) ? 0.5 : now - d.min > d.max - now ? d.min : d.max; // all the way round is where it began
    const a = play({ ...base, [key]: now }, NOTES, 1.6), b = play({ ...base, [key]: other }, NOTES, 1.6);
    const diff = Math.max(...(["L", "R"] as const).map((c) => rms(a[c].map((v, i) => v - b[c][i]!)))), loud = Math.max(rms(a.L), rms(b.L));
    expect(loud).toBeGreaterThan(0.003);
    expect(diff / loud, `${key}: ${now} to ${other}`).toBeGreaterThan(0.03); // -30 dB below the sound itself
  });

  it("a tempo change on the way moves the synced echo and the synced LFO from that moment on", () => {
    // one short click at 0 s and one at 3 s; the tempo halves at 2 s. The echo is an eighth: 0.25 s, then 0.5 s
    const click = { f1Type: 0, e1A: 0.001, e1D: 0.02, e1S: 0, e1R: 0.01, fxDelay: 1, dMix: 1, dFb: 0, dPing: 0, dSync: 9 };
    const two: Note[] = [{ midi: 72, dur: 0.02 }, { midi: 72, t: 3, dur: 0.02 }];
    const change = (e: any, i: number) => { if (!i) e.push({ t: "tempo", frame: 2 * SR, x: 60 }); };
    const starts = (x: Float32Array) => { const out: number[] = []; let quiet = 1e9; x.forEach((v, i) => { if (Math.abs(v) > 0.02) { if (quiet > 0.05 * SR) out.push(i / SR); quiet = 0; } else quiet++; }); return out; };
    const got = starts(play(click, two, 4, { each: change }).L);
    expect(got).toHaveLength(4);
    [0, 0.25, 3, 3.5].forEach((t, i) => expect(Math.abs(got[i]! - t), `${got}`).toBeLessThan(0.01));
    // an LFO on the volume, one cycle a beat: 0.5 s apart, then 1 s
    const pulse = { f1Type: 0, e1S: 1, m1Src: 4, m1Dst: 19, m1Amt: 1, l1Shape: 4, l1Sync: 6 };
    const x = play(pulse, [{ midi: 72, dur: 6 }], 6, { each: change }).L;
    const on = starts(x).map((t) => +t.toFixed(2));
    expect(on.slice(1, 4).map((t) => t % 0.5 < 0.03 || t % 0.5 > 0.47)).toEqual([true, true, true]);
    const late = on.filter((t) => t > 2.4);
    for (let i = 1; i < late.length; i++) expect(late[i]! - late[i - 1]!, `${on}`).toBeCloseTo(1, 1);
    expect(late.length).toBeGreaterThan(2);
  });
});
