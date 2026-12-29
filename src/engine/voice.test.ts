import { describe, it, expect } from "vitest";
import { Curve, Env } from "./voice";
import { pluckString } from "./pluck";
import { splitKeys } from "./zones";

/** what the browser would do with the automation calls, evaluated at any time */
class FakeParam {
  ev: { k: string; t: number; v: number; tc?: number }[] = [];
  setValueAtTime(v: number, t: number) { this.put({ k: "set", t, v }); }
  linearRampToValueAtTime(v: number, t: number) { this.put({ k: "lin", t, v }); }
  exponentialRampToValueAtTime(v: number, t: number) { this.put({ k: "exp", t, v }); }
  setTargetAtTime(v: number, t: number, tc: number) { this.put({ k: "tgt", t, v, tc }); }
  cancelScheduledValues(t: number) { this.ev = this.ev.filter((e) => e.t < t); }
  private put(e: FakeParam["ev"][number]) {
    const i = this.ev.findIndex((x) => x.t > e.t);
    if (i < 0) this.ev.push(e); else this.ev.splice(i, 0, e);
  }
  at(t: number): number {
    let v = 0, last = 0, tgt: FakeParam["ev"][number] | null = null;
    const now = (x: number) => (tgt ? tgt.v + (v - tgt.v) * Math.exp(-(x - last) / tgt.tc!) : v);
    for (const e of this.ev) {
      if (e.t > t) {
        if (e.k === "lin") return now(last) + ((e.v - now(last)) * (t - last)) / (e.t - last);
        if (e.k === "exp") return v * Math.pow(e.v / v, (t - last) / (e.t - last));
        break;
      }
      if (e.k === "tgt") { v = now(e.t); tgt = e; } else { v = e.v; tgt = null; }
      last = e.t;
    }
    return now(t);
  }
}
const pair = () => { const p = new FakeParam(); return { p, c: new Curve(p as unknown as AudioParam) }; };
const same = (p: FakeParam, c: Curve, from = 0) => { for (let t = from; t < 3; t += 0.007) expect(c.at(t), `at ${t.toFixed(3)}`).toBeCloseTo(p.at(t), 4); };

describe("envelope plans", () => {
  it("remember exactly what the parameter will do, through an early release and a re-strike", () => {
    const { p, c } = pair();
    const e = new Env(c);
    e.strike(0.1, 0.8, { attack: 0.2, decay: 0.3, sustain: 0.5, release: 0.4 });
    e.schedule(0.1, 0.2, 0.4); // let go half-way up the attack
    same(p, c);
    e.strike(0.35, 1, { attack: 0.1, decay: 0.2, sustain: 0.3, release: 0.2 });
    e.schedule(0.35, 1.2, 0.2);
    same(p, c, 0.35); // it only remembers what can still change
    expect(p.at(1.5)).toBe(0);
  });
  it("a planned release can be moved, and the attack in progress is not disturbed", () => {
    const { p, c } = pair();
    const e = new Env(c);
    e.strike(0, 1, { attack: 0.4, decay: 0.2, sustain: 0.6, release: 0.1 });
    e.schedule(0, 0.3, 0.1);
    expect(e.schedule(0.2, Infinity, 0.1)).toBe(Infinity);
    same(p, c);
    expect(p.at(0.39)).toBeCloseTo(0.975, 2);
    expect(p.at(2)).toBeCloseTo(0.6, 3);
  });
  it("never jumps when cut anywhere", () => {
    for (const cut of [0.05, 0.1, 0.17, 0.33, 0.39, 0.5]) {
      const { p, c } = pair();
      const e = new Env(c);
      e.strike(0, 1, { attack: 0.1, decay: 0.3, sustain: 0.4, release: 0.1 });
      const before = p.at(cut - 1e-6);
      e.fade(cut, 0.01);
      expect(p.at(cut - 1e-6)).toBeCloseTo(before, 3);
      expect(p.at(cut + 1e-6)).toBeCloseTo(before, 2);
      expect(p.at(cut + 0.011)).toBe(0);
    }
  });
});

describe("plucked string", () => {
  const rms = (x: Float32Array, n: number) => Math.sqrt(x.slice(0, n).reduce((s, v) => s + v * v, 0) / n);
  it("is about as loud on every note, even with the softest pick (high harp notes used to be silent)", () => {
    for (const tone of [{ brightness: 0.42, damping: 0.1, pick: 0.08 }, { brightness: 0.32, damping: 0.34, pick: 0.22 }]) {
      for (let midi = 36; midi <= 100; midi += 4) {
        const db = 20 * Math.log10(rms(pluckString(440 * 2 ** ((midi - 69) / 12), 44100, tone), 2205));
        expect(db, `note ${midi}`).toBeGreaterThan(-27);
        expect(db, `note ${midi}`).toBeLessThan(-5);
      }
    }
  });
  it("ends in silence and never blows up at the extremes", () => {
    for (const brightness of [0, 1]) for (const damping of [0, 1]) for (const pick of [0, 1]) for (const f of [27.5, 440, 8000]) {
      const x = pluckString(f, 44100, { brightness, damping, pick });
      expect(x.every((v) => Number.isFinite(v) && Math.abs(v) <= 0.51)).toBe(true);
      expect(Math.abs(x[x.length - 1]!)).toBe(0);
    }
  });
});

it("key zones share the keyboard by nearest recorded note, leaving the main sample its own keys", () => {
  const z = splitKeys(60, [{ assetId: "hi", root: 72, lo: 0, hi: 127 }, { assetId: "lo", root: 40, lo: 0, hi: 127 }]);
  expect(z.map((x) => [x.assetId, x.lo, x.hi])).toEqual([["hi", 67, 127], ["lo", 0, 50]]);
});
