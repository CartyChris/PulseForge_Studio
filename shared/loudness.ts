/**
 * Loudness by the book: ITU-R BS.1770-4 integrated loudness and true peak, EBU R128 momentary and
 * short-term maxima, EBU Tech 3342 loudness range. Feed it in chunks of any size (LoudnessMeter) or
 * whole (measureLoudness). Checked against ffmpeg's ebur128 filter: see loudness.test.ts.
 */

/** Biquad with a0 = 1: y = b0 x + b1 x1 + b2 x2 - a1 y1 - a2 y2. */
export interface Biquad { b0: number; b1: number; b2: number; a1: number; a2: number }

/** The two K-weighting stages for any sample rate (at 48 kHz: the standard's own table). */
export function kWeighting(sampleRate: number): [Biquad, Biquad] {
  let k = Math.tan((Math.PI * 1681.974450955533) / sampleRate);
  let q = 0.7071752369554196;
  const vh = 10 ** (3.999843853973347 / 20), vb = vh ** 0.4996667741545416;
  let a0 = 1 + k / q + k * k;
  const shelf: Biquad = {
    b0: (vh + (vb * k) / q + k * k) / a0, b1: (2 * (k * k - vh)) / a0, b2: (vh - (vb * k) / q + k * k) / a0,
    a1: (2 * (k * k - 1)) / a0, a2: (1 - k / q + k * k) / a0,
  };
  k = Math.tan((Math.PI * 38.13547087602444) / sampleRate);
  q = 0.5003270373238773;
  a0 = 1 + k / q + k * k;
  return [shelf, { b0: 1, b1: -2, b2: 1, a1: (2 * (k * k - 1)) / a0, a2: (1 - k / q + k * k) / a0 }];
}

/** 4x oversampling: the three points between each pair of samples, from the TP_TAPS samples around them. */
export const TP_TAPS = 24;
export const TP_FIR: Float64Array[] = [0.25, 0.5, 0.75].map((frac) => {
  const h = new Float64Array(TP_TAPS);
  let sum = 0;
  for (let i = 0; i < TP_TAPS; i++) {
    const x = i - (TP_TAPS / 2 - 1) - frac;
    const w = 0.5 + 0.5 * Math.cos((Math.PI * x) / (TP_TAPS / 2 + 0.5)); // Hann window
    sum += h[i] = (Math.sin(Math.PI * x) / (Math.PI * x)) * w;
  }
  for (let i = 0; i < TP_TAPS; i++) h[i]! /= sum;
  return h;
});
/** An in-between point can never be more than this times the loudest sample around it. */
export const TP_BOUND = Math.max(...TP_FIR.map((h) => h.reduce((s, v) => s + Math.abs(v), 0)));

export interface Loudness {
  /** integrated loudness, LUFS; -Infinity for silence */
  integrated: number;
  /** loudest 400 ms / 3 s, LUFS */
  momentaryMax: number;
  shortTermMax: number;
  /** loudness range, LU */
  range: number;
  /** dBTP */
  truePeak: number;
  /** dBFS */
  samplePeak: number;
}

const lufs = (power: number) => (power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity);
const db = (x: number) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const CHUNK = 256;

export class LoudnessMeter {
  private filters: [Biquad, Biquad];
  private state: Float64Array[];
  private step: number;
  private filled = 0;
  private acc = 0;
  private steps: number[] = []; // mean power of each 100 ms
  private peak = 0;
  private tp = 0;
  private hist: Float64Array[]; // TP_TAPS - 1 samples of the past, then the current chunk

  constructor(sampleRate: number, private channels: number, private wantTruePeak = true) {
    this.filters = kWeighting(sampleRate);
    this.state = Array.from({ length: channels }, () => new Float64Array(4));
    this.step = Math.max(1, Math.round(sampleRate / 10));
    this.hist = Array.from({ length: channels }, () => new Float64Array(TP_TAPS - 1 + CHUNK));
  }

  push(data: ArrayLike<number>[], from = 0, to = data[0]?.length ?? 0): void {
    for (let at = from; at < to; ) {
      const n = Math.min(CHUNK, to - at, this.step - this.filled);
      for (let c = 0; c < this.channels; c++) this.chunk(data[c]!, at, n, c);
      at += n;
      this.filled += n;
      if (this.filled === this.step) { this.steps.push(this.acc / this.step); this.acc = 0; this.filled = 0; }
    }
  }

  private chunk(x: ArrayLike<number>, at: number, n: number, c: number): void {
    const [f, g] = this.filters, s = this.state[c]!;
    let [s1, s2, t1, t2] = s as unknown as [number, number, number, number];
    let acc = 0, peak = 0;
    for (let i = at, end = at + n; i < end; i++) {
      const v = x[i]!, a = v < 0 ? -v : v;
      if (a > peak) peak = a;
      const y = f.b0 * v + s1;
      s1 = f.b1 * v - f.a1 * y + s2;
      s2 = f.b2 * v - f.a2 * y;
      const z = g.b0 * y + t1;
      t1 = g.b1 * y - g.a1 * z + t2;
      t2 = g.b2 * y - g.a2 * z;
      acc += z * z;
    }
    const quiet = (v: number) => (v < 1e-30 && v > -1e-30 ? 0 : v); // denormals are slow
    s[0] = quiet(s1); s[1] = quiet(s2); s[2] = quiet(t1); s[3] = quiet(t2);
    this.acc += acc;
    if (peak > this.peak) this.peak = peak;
    if (this.wantTruePeak) this.oversample(x, at, n, c);
  }

  private oversample(x: ArrayLike<number>, at: number, n: number, c: number): void {
    const h = this.hist[c]!, past = TP_TAPS - 1;
    for (let i = 0; i < n; i++) h[past + i] = x[at + i]!;
    let around = 0;
    for (let i = 0; i < past + n; i++) { const a = Math.abs(h[i]!); if (a > around) around = a; }
    if (around > this.tp) this.tp = Math.max(this.tp, this.peak);
    if (around * TP_BOUND > this.tp) { // otherwise nothing in between can beat the peak we have
      for (const fir of TP_FIR) {
        for (let i = 0; i < n; i++) {
          let y = 0;
          for (let t = 0; t < TP_TAPS; t++) y += fir[t]! * h[i + t]!;
          if (y > this.tp) this.tp = y; else if (-y > this.tp) this.tp = -y;
        }
      }
    }
    h.copyWithin(0, n, n + past);
  }

  /** Power of every window of `len` steps, one per 100 ms. */
  private windows(len: number): number[] {
    const out: number[] = [];
    for (let i = len; i <= this.steps.length; i++) out.push(mean(this.steps.slice(i - len, i)));
    return out;
  }

  result(): Loudness {
    if (this.wantTruePeak) { // the points after the last sample, on a copy so more audio can still follow
      const kept = this.hist.map((h) => h.slice()), silence = new Float64Array(TP_TAPS);
      for (let c = 0; c < this.channels; c++) this.oversample(silence, 0, TP_TAPS, c);
      this.hist = kept;
    }
    // shorter than one 400 ms block (a one-shot): measure what there is instead of calling it silent
    const total = this.steps.length * this.step + this.filled;
    const short = total ? [(this.steps.reduce((a, b) => a + b, 0) * this.step + this.acc) / total] : [];
    const blocks = this.steps.length >= 4 ? this.windows(4) : short;
    const st = this.steps.length >= 30 ? this.windows(30) : [];
    const loud = blocks.filter((p) => lufs(p) > -70);
    const rel = loud.length ? lufs(mean(loud)) - 10 : 0;
    const gated = loud.filter((p) => lufs(p) > rel);
    const st1 = st.filter((p) => lufs(p) > -70);
    const stRel = st1.length ? lufs(mean(st1)) - 20 : 0;
    const spread = st1.map(lufs).filter((l) => l > stRel).sort((a, b) => a - b);
    const pct = (p: number) => spread[Math.round((spread.length - 1) * p)]!;
    const max = (a: number[]) => lufs(a.reduce((m, p) => Math.max(m, p), 0));
    return {
      integrated: gated.length ? lufs(mean(gated)) : -Infinity,
      momentaryMax: max(blocks),
      shortTermMax: max(st.length ? st : short),
      range: spread.length ? pct(0.95) - pct(0.1) : 0,
      truePeak: db(Math.max(this.tp, this.peak)),
      samplePeak: db(this.peak),
    };
  }
}

export function measureLoudness(data: ArrayLike<number>[], sampleRate: number, truePeak = true): Loudness {
  const m = new LoudnessMeter(sampleRate, data.length, truePeak);
  m.push(data);
  return m.result();
}
