import { describe, expect, it } from "vitest";
import { LoadEstimator, LoudnessMeter, TruePeak } from "./master-meter";

type Wave = (t: number, ch: number) => number;
const sine = (hz: number, amp: number, phase = 0): Wave => (t) => amp * Math.sin(2 * Math.PI * hz * t + phase);
function measure(rate: number, sec: number, wave: Wave) {
  const n = rate * sec, l = new Float32Array(n), r = new Float32Array(n);
  for (let i = 0; i < n; i++) { l[i] = wave(i / rate, 0); r[i] = wave(i / rate, 1); }
  const m = new LoudnessMeter(rate);
  for (let i = 0; i < n; i += 128) m.process(l, r, i, Math.min(n, i + 128)); // in the pieces the audio thread gets
  return m.read();
}
const quietMiddle: Wave = (t) => (t < 8 ? 0.2 : t < 14 ? 0.002 : 0.35) * Math.sin(2 * Math.PI * 440 * t);
const steps: Wave = (t) => [0.05, 0.1, 0.2, 0.4][Math.min(3, Math.floor(t / 5))]! * Math.sin(2 * Math.PI * 500 * t);

describe("loudness (values from ffmpeg -af ebur128=peak=true on the same 20 s signals)", () => {
  for (const rate of [44100, 48000]) {
    it(`matches ffmpeg within 0.1 LU at ${rate} Hz`, () => {
      const cases: [string, Wave, number][] = [
        ["997 Hz at -20 dB, both sides", sine(997, 0.1), -20],
        ["1 kHz, left only", (t, ch) => (ch ? 0 : 0.5 * Math.sin(2 * Math.PI * 1000 * t)), -9],
        ["60 Hz", sine(60, 0.5), -9.6],
        ["8 kHz, sides out of step", (t, ch) => 0.25 * Math.sin(2 * Math.PI * 8000 * t + ch), -8.7],
        ["loud, near silence, louder: the gate skips the middle", quietMiddle, -12],
        ["four steps, 6 dB each", steps, -12.3],
      ];
      for (const [name, wave, lufs] of cases) expect(Math.abs(measure(rate, 20, wave).integrated - lufs), name).toBeLessThan(0.1);
    });
  }
  it("momentary and short-term follow a steady tone, and the range of steps is what ffmpeg says", () => {
    const m = measure(48000, 4, sine(997, 0.1));
    expect(m.momentary).toBeCloseTo(-20, 1);
    expect(m.shortTerm).toBeCloseTo(-20, 1);
    expect(measure(48000, 20, sine(997, 0.1)).range).toBeLessThan(0.1);
    expect(Math.abs(measure(48000, 20, steps).range - 18.1)).toBeLessThan(0.2);
  });
  it("sees peaks between samples", () => {
    // 12 kHz at 48 kHz, sampled an eighth of a turn off its crests: every sample is 3 dB below the real peak
    const peak = new TruePeak();
    let top = 0;
    for (let i = 0; i < 4800; i++) { const v = peak.step(0.5 * Math.sin((Math.PI / 2) * i + Math.PI / 4)); if (i > 48) top = Math.max(top, v); }
    expect(20 * Math.log10(top)).toBeCloseTo(-6.02, 1);
    const m = measure(48000, 1, sine(12000, 0.5, Math.PI / 4));
    expect(m.samplePeakDb).toBeCloseTo(-9.03, 1);
    expect(m.truePeakDb).toBeCloseTo(-6.02, 1); // also when measuring starts in the middle of a sound
  });
  it("correlation: same, opposite, a quarter turn apart", () => {
    expect(measure(48000, 1, sine(440, 0.3)).correlation).toBeCloseTo(1, 3);
    expect(measure(48000, 1, (t, ch) => (ch ? -1 : 1) * 0.3 * Math.sin(2 * Math.PI * 440 * t)).correlation).toBeCloseTo(-1, 3);
    expect(Math.abs(measure(48000, 1, (t, ch) => 0.3 * Math.sin(2 * Math.PI * 440 * t + (ch * Math.PI) / 2)).correlation)).toBeLessThan(0.01);
  });
  it("silence is -Infinity, one bad sample doesn't stick, reset forgets", () => {
    expect(measure(48000, 5, () => 0).integrated).toBe(-Infinity);
    const m = new LoudnessMeter(48000), x = new Float32Array(48000).fill(0.1);
    x[100] = NaN; x[200] = Infinity;
    m.process(x, x);
    expect(Number.isFinite(m.read().integrated)).toBe(true);
    m.reset();
    expect(m.read()).toMatchObject({ blocks: 0, integrated: -Infinity, truePeakDb: -Infinity });
  });
});

describe("audio load estimate", () => {
  /** a sound card asking for `card` frames at a time, each quantum taking `load` of its time, on a millisecond clock */
  const simulate = (card: number, load: number, stallAt = -1) => {
    const e = new LoadEstimator(48000, card);
    let clock = 1000, late = 0, frame = 0;
    for (let cb = 0; cb < 2000; cb++) {
      if (cb === stallAt) late += 60; // the card ran dry: audio stood still for 60 ms
      let now = Math.max(clock, 1000 + late + (cb * card) / 48);
      while (frame < (cb + 1) * card) { e.tick(Math.floor(now), frame); frame += 128; now += (128 / 48) * load; }
      clock = now;
    }
    return e;
  };
  it("is close for the buffer sizes sound cards use", () => {
    for (const card of [256, 480, 1024]) for (const load of [0.5, 0.9]) expect(Math.abs(simulate(card, load).load! - load), `${card} ${load}`).toBeLessThan(0.15);
  });
  it("says nothing rather than guess when each piece is asked for alone", () => expect(simulate(128, 0.5).load).toBeNull());
  it("counts a dropout once, and none when all is well", () => {
    expect(simulate(512, 0.5).dropouts).toBe(0);
    expect(simulate(512, 0.5, 900).dropouts).toBe(1);
  });
});
