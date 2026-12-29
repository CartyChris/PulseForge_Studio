// PulseForge master loudness: ITU-R BS.1770-4 / EBU R128 measurement off the UI thread.
// The classes are plain JS with no browser needs, so the app (reference tracks, mix check) and the unit
// tests load this same file: src/engine/master-meter.ts gives them types. No import/export here: Tone's audio
// context wraps worklet files in a function, where those are syntax errors.

const db = (power) => (power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity);

/** One second-order filter over a block, remembering its state. */
class Biquad {
  constructor(b0, b1, b2, a1, a2) { this.c = [b0, b1, b2, a1, a2]; this.x1 = this.x2 = 0; }
  reset() { this.x1 = this.x2 = 0; }
  step(x) { // transposed direct form II
    const c = this.c, y = c[0] * x + this.x1;
    this.x1 = c[1] * x - c[3] * y + this.x2;
    this.x2 = c[2] * x - c[4] * y;
    return y;
  }
}

/** The two K-weighting stages for any sample rate (the standard only prints 48 kHz numbers). */
function kWeighting(rate) {
  let K = Math.tan((Math.PI * 1681.974450955533) / rate), Q = 0.7071752369554196;
  const Vh = 10 ** (3.999843853973347 / 20), Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q + K * K;
  const shelf = new Biquad((Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0);
  K = Math.tan((Math.PI * 38.13547087602444) / rate); Q = 0.5003270373238773;
  a0 = 1 + K / Q + K * K;
  return [shelf, new Biquad(1, -2, 1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0)];
}

/** Loudness values in 0.05 LU bins, each keeping its exact energy: gating a song of any length in fixed memory. */
class Histogram {
  constructor() { this.count = new Uint32Array(2000); this.power = new Float64Array(2000); }
  reset() { this.count.fill(0); this.power.fill(0); }
  add(power) {
    const l = db(power);
    if (!(l > -70)) return; // absolute gate
    const i = Math.min(1999, Math.floor((l + 70) * 20));
    this.count[i]++; this.power[i] += power;
  }
  /** mean power of everything louder than `from` LUFS */
  mean(from) {
    let n = 0, p = 0;
    for (let i = Math.max(0, Math.floor((from + 70) * 20)); i < 2000; i++) { n += this.count[i]; p += this.power[i]; }
    return n ? p / n : 0;
  }
  integrated() { return db(this.mean(db(this.mean(-70)) - 10)); }
  range() {
    const from = Math.max(0, Math.floor((db(this.mean(-70)) - 20 + 70) * 20)) || 0;
    let n = 0;
    for (let i = from; i < 2000; i++) n += this.count[i];
    if (n < 2) return 0;
    const at = (share) => { let left = Math.round((n - 1) * share); for (let i = from; i < 2000; i++) { left -= this.count[i]; if (left < 0) return i; } return 1999; };
    return (at(0.95) - at(0.1)) / 20;
  }
}

/** Highest point the waveform reaches between samples: 4x oversampling with a 24-tap windowed sinc. */
const TAPS = 24;
const PHASES = [0.25, 0.5, 0.75].map((frac) => {
  const h = new Float64Array(TAPS);
  let sum = 0;
  for (let k = 0; k < TAPS; k++) {
    const t = k - (TAPS / 2 - 1) - frac, x = Math.PI * t;
    h[k] = (Math.sin(x) / x) * (0.5 + 0.5 * Math.cos((2 * x) / TAPS));
    sum += h[k];
  }
  return h.map((v) => v / sum);
});
class TruePeak {
  constructor() { this.line = new Float64Array(TAPS * 2); this.at = 0; }
  reset() { this.line.fill(0); this.at = 0; }
  /** highest |value| up to and including this sample's neighbourhood */
  step(x) {
    const n = this.at;
    this.line[n] = this.line[n + TAPS] = x;
    this.at = (n + 1) % TAPS;
    const from = this.at;
    let top = Math.abs(x);
    for (let p = 0; p < 3; p++) {
      const h = PHASES[p];
      let y = 0;
      for (let k = 0; k < TAPS; k++) y += h[k] * this.line[from + k];
      if (y > top) top = y; else if (-y > top) top = -y;
    }
    return top;
  }
}

/** Momentary (0.4 s), short-term (3 s), gated integrated loudness, range, true peak, correlation, levels. */
class LoudnessMeter {
  constructor(rate) {
    this.rate = rate;
    this.k = [kWeighting(rate), kWeighting(rate)];
    this.tp = [new TruePeak(), new TruePeak()];
    this.step = Math.round(rate / 10);
    this.ring = new Float64Array(30);
    this.gate = new Histogram();
    this.shorts = new Histogram();
    this.reset();
  }
  reset() {
    this.k.flat().forEach((f) => f.reset());
    this.tp.forEach((t) => t.reset());
    this.ring.fill(0); this.gate.reset(); this.shorts.reset();
    this.blocks = 0; this.n = 0; this.power = 0; this.warm = 0;
    this.truePeak = 0; this.samplePeak = 0; this.sumSquares = 0; this.frames = 0;
    this.momentary = this.shortTerm = this.integrated = this.maxShort = this.maxMomentary = -Infinity;
    this.range = 0;
    this.lr = this.ll = this.rr = 0; this.correlation = 0;
    this.takeLevels();
  }
  /** per channel peak and RMS since the last call */
  takeLevels() {
    const n = Math.max(1, this.ln || 0), p = this.pk || [0, 0], s = this.sq || [0, 0];
    this.pk = [0, 0]; this.sq = [0, 0]; this.ln = 0;
    return { peak: p, rms: [Math.sqrt(s[0] / n), Math.sqrt(s[1] / n)] };
  }
  /** left and right (the same array for mono sources played on both sides), any length */
  process(left, right, from = 0, to = left.length) {
    const [k0, k1] = this.k, [t0, t1] = this.tp;
    for (let i = from; i < to; i++) {
      // a sound that breaks up (NaN, infinity) must not stick in the filters for the rest of the session
      const l = Number.isFinite(left[i]) ? left[i] : 0, r = Number.isFinite(right[i]) ? right[i] : 0;
      const a = k0[1].step(k0[0].step(l)), b = k1[1].step(k1[0].step(r));
      this.power += a * a + b * b;
      const al = Math.abs(l), ar = Math.abs(r);
      if (al > this.pk[0]) this.pk[0] = al;
      if (ar > this.pk[1]) this.pk[1] = ar;
      if (al > this.samplePeak) this.samplePeak = al;
      if (ar > this.samplePeak) this.samplePeak = ar;
      const pl = t0.step(l), pr = t1.step(r);
      // starting in the middle of a sound looks like a jump: until the filter is full, only the samples count
      if (this.warm < TAPS) { this.warm++; this.truePeak = Math.max(this.truePeak, al, ar); } else this.truePeak = Math.max(this.truePeak, pl, pr);
      const ll = l * l, rr = r * r;
      this.sq[0] += ll; this.sq[1] += rr; this.ln++;
      this.lr += l * r; this.ll += ll; this.rr += rr;
      this.sumSquares += ll + rr; this.frames++;
      if (++this.n === this.step) this.block();
    }
  }
  block() {
    this.ring[this.blocks % 30] = this.power / this.step;
    this.blocks++; this.n = 0; this.power = 0;
    const mean = (n) => { let s = 0; for (let i = 1; i <= n; i++) s += this.ring[(this.blocks - i) % 30]; return s / n; };
    if (this.blocks >= 4) {
      const p = mean(4);
      this.momentary = db(p); this.maxMomentary = Math.max(this.maxMomentary, this.momentary);
      this.gate.add(p);
      this.integrated = this.gate.integrated();
    }
    if (this.blocks >= 30) {
      const p = mean(30);
      this.shortTerm = db(p); this.maxShort = Math.max(this.maxShort, this.shortTerm);
      this.shorts.add(p);
      this.range = this.shorts.range();
    }
    // about the last half second decides whether the two sides agree
    const both = Math.sqrt(this.ll * this.rr);
    this.correlation = both > 1e-9 ? Math.max(-1, Math.min(1, this.lr / both)) : 0;
    this.lr *= 0.8; this.ll *= 0.8; this.rr *= 0.8;
  }
  read() {
    const rms = Math.sqrt(this.sumSquares / Math.max(1, this.frames * 2));
    return {
      blocks: this.blocks, momentary: this.momentary, shortTerm: this.shortTerm, integrated: this.integrated,
      maxShort: this.maxShort, range: this.range, correlation: this.correlation,
      truePeakDb: this.truePeak > 0 ? 20 * Math.log10(this.truePeak) : -Infinity,
      samplePeakDb: this.samplePeak > 0 ? 20 * Math.log10(this.samplePeak) : -Infinity,
      crestDb: rms > 0 ? 20 * Math.log10(this.samplePeak / rms) : 0,
    };
  }
}

/**
 * How busy the audio thread is, for browsers that don't say. The sound card takes `hardware` frames at a time,
 * so the browser renders that much in a burst and then rests: the rests are found by their regular place, and
 * the remaining time between calls is work. Also counts the times sound fell behind the clock.
 */
class LoadEstimator {
  constructor(rate, hardware) { this.rate = rate; this.hardware = hardware; this.dropouts = 0; this.reset(); }
  reset() { this.dts = []; this.last = null; this.lag = null; this.lowest = Infinity; this.load = null; }
  /** once per 128-frame quantum; ms = any wall clock, frame = the audio clock. Returns true when `load` is fresh. */
  tick(ms, frame) {
    if (this.last !== null) {
      const dt = ms - this.last;
      if (dt > 1000 || dt < 0) { this.reset(); this.last = ms; return false; } // laptop slept, clock was set
      this.dts.push(dt);
    }
    this.last = ms;
    this.lowest = Math.min(this.lowest, ms - (frame / this.rate) * 1000);
    if (this.dts.length < this.rate / 128) return false;
    // the audio clock only stands still while the sound card is starved
    const slip = this.lag === null ? 0 : this.lowest - this.lag, late = Math.max(4, (this.hardware / this.rate) * 500);
    if (slip > late) this.dropouts++;
    this.lag = this.lowest; this.lowest = Infinity;
    const fresh = this.estimate();
    this.load = fresh === null || this.load === null ? fresh : this.load + (fresh - this.load) * 0.4;
    this.dts = [];
    return true;
  }
  estimate() {
    const H = this.hardware, dts = this.dts;
    if (!(H >= 256)) return null; // one quantum at a time: nothing to compare with
    const total = dts.reduce((a, b) => a + b, 0);
    let best = 0, rests = 1;
    for (let shift = 0; shift < H; shift += 32) {
      let sum = 0, n = 0;
      for (let q = 1; q <= dts.length; q++) if (Math.floor((q * 128 + shift) / H) !== Math.floor(((q - 1) * 128 + shift) / H)) { sum += dts[q - 1]; n++; }
      if (sum > best) { best = sum; rests = n; }
    }
    const working = dts.length - rests;
    if (working <= 0 || total <= 0) return null;
    return Math.max(0, Math.min(1, (total - best) / working / (128000 / this.rate)));
  }
}

if (typeof registerProcessor === "function") {
  const SILENCE = new Float32Array(128);
  registerProcessor("pf-loudness", class extends AudioWorkletProcessor {
    constructor(options) {
      super();
      this.meter = new LoudnessMeter(sampleRate);
      this.load = new LoadEstimator(sampleRate, options.processorOptions?.hardware ?? 0);
      this.runs = []; // [from frame, measuring?, start over?]
      this.on = false;
      this.wait = 0;
      this.port.onmessage = (e) => {
        if (e.data.type === "run") this.runs.push(e.data);
        if (e.data.type === "reset") { this.meter.reset(); this.post(); }
        if (e.data.type === "awake") this.load.reset();
      };
    }
    post() { this.port.postMessage({ ...this.meter.read(), ...this.meter.takeLevels(), measuring: this.on }); }
    process(inputs) {
      const [left, right = left] = inputs[0];
      let at = 0;
      while (this.runs.length && this.runs[0].time * sampleRate < currentFrame + 128) {
        const r = this.runs.shift(), to = Math.max(at, Math.min(128, Math.round(r.time * sampleRate - currentFrame)));
        if (this.on && left) this.meter.process(left, right, at, to);
        at = to; this.on = r.on;
        if (r.fresh) this.meter.reset();
        this.wait = 0;
      }
      if (this.on) {
        const n = left ? left.length : 128;
        if (left) this.meter.process(left, right, at, n);
        else this.meter.process(SILENCE, SILENCE, at, n);
      }
      if (this.wait-- <= 0) { this.wait = 12; if (this.on || !this.idle) this.post(); this.idle = !this.on; }
      if (this.load.tick(globalThis.performance?.now?.() ?? Date.now(), currentFrame)) this.port.postMessage({ load: this.load.load, dropouts: this.load.dropouts });
      return true;
    }
  });
} else {
  globalThis.pfLoudness = { LoudnessMeter, TruePeak, LoadEstimator };
}
