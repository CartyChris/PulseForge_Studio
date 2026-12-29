// PulseForge OTT: three bands, each pulled down when loud and pushed up when quiet. Output 0 = the effect,
// output 1 = the same signal through the same filters with nothing done to it (for a phase-true dry/wet).
// Per band: level it settles towards (dB), attack and release (s), makeup (dB).
const BANDS = [
  { down: -33.8, up: -40.8, attack: 0.048, release: 0.28, makeup: 10.3 },
  { down: -30.2, up: -41.8, attack: 0.022, release: 0.28, makeup: 5.7 },
  { down: -35.5, up: -40.8, attack: 0.0135, release: 0.13, makeup: 10.3 },
];
const LOW_HZ = 120, HIGH_HZ = 2500, STEP = 16;

class Biquad {
  constructor(type, hz) {
    const w = (2 * Math.PI * hz) / sampleRate, c = Math.cos(w), a = Math.sin(w) / Math.SQRT2, a0 = 1 + a;
    const b = type === "low" ? [(1 - c) / 2, 1 - c, (1 - c) / 2] : type === "high" ? [(1 + c) / 2, -(1 + c), (1 + c) / 2] : [1 - a, -2 * c, 1 + a];
    this.b0 = b[0] / a0; this.b1 = b[1] / a0; this.b2 = b[2] / a0; this.a1 = (-2 * c) / a0; this.a2 = (1 - a) / a0;
    this.s1 = 0; this.s2 = 0;
  }
  run(x) {
    const y = this.b0 * x + this.s1;
    this.s1 = this.b1 * x - this.a1 * y + this.s2;
    this.s2 = this.b2 * x - this.a2 * y;
    return y;
  }
}
const pair = (type, hz) => [new Biquad(type, hz), new Biquad(type, hz)]; // twice = Linkwitz-Riley: the bands add back up flat
const through = (p, x) => p[1].run(p[0].run(x));

class PFOtt extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    const p = (name, defaultValue, minValue, maxValue) => ({ name, defaultValue, minValue, maxValue, automationRate: "k-rate" });
    return [p("depth", 0.35, 0, 1), p("time", 1, 0.1, 10), p("up", 1, 0, 1), p("down", 1, 0, 1), p("in", 0, -24, 24), p("out", 0, -24, 24)];
  }
  constructor() {
    super();
    this.alive = true;
    this.port.onmessage = () => { this.alive = false; };
    this.split = [0, 1].map(() => ({ low: pair("low", LOW_HZ), align: new Biquad("all", HIGH_HZ), rest: pair("high", LOW_HZ), mid: pair("low", HIGH_HZ), high: pair("high", HIGH_HZ) }));
    this.power = [0, 0, 0];
    this.gainDb = [0, 0, 0];
    this.gain = [1, 1, 1];
    this.outGain = 1;
    this.first = true;
  }
  process(inputs, outputs, p) {
    const input = inputs[0], [wet, dry] = outputs, n = wet[0].length;
    const depth = p.depth[0], inDb = p.in[0], outTo = 10 ** (p.out[0] / 20), detect = 1 - Math.exp(-1 / (0.005 * sampleRate));
    const band = [0, 0, 0, 0, 0, 0], step = [0, 0, 0];
    for (let from = 0; from < n; from += STEP) {
      const count = Math.min(STEP, n - from);
      // how much each band should move right now, glided to over the next few samples
      for (let k = 0; k < 3; k++) {
        const b = BANDS[k], level = 10 * Math.log10(this.power[k] + 1e-12) + inDb;
        let move = 0;
        if (level > b.down) move = (b.down - level) * (1 - 1 / 66) * p.down[0];
        else if (level < b.up) move = (b.up - level) * (1 - 1 / 4.17) * p.up[0] * Math.min(1, Math.max(0, (level + 80) / 20)); // leaves silence and hiss alone
        const target = move + b.makeup;
        const sec = (target < this.gainDb[k] ? b.attack : b.release) * p.time[0];
        this.gainDb[k] += (target - this.gainDb[k]) * (1 - Math.exp(-count / (sec * sampleRate)));
        const to = 10 ** ((this.gainDb[k] * depth + inDb) / 20);
        if (this.first) this.gain[k] = to;
        step[k] = (to - this.gain[k]) / count;
      }
      if (this.first) { this.outGain = outTo; this.first = false; }
      const outStep = (outTo - this.outGain) / count;
      for (let i = from; i < from + count; i++) {
        for (let c = 0; c < 2; c++) {
          const src = input[c] || input[0];
          let x = src ? src[i] : 0;
          if (!(Math.abs(x) < 1e6)) x = 0; // NaN and infinities would stay in the filters forever
          const s = this.split[c];
          const rest = through(s.rest, x + 1e-20);
          band[c] = s.align.run(through(s.low, x));
          band[2 + c] = through(s.mid, rest);
          band[4 + c] = through(s.high, rest);
        }
        this.outGain += outStep;
        let l = 0, r = 0;
        for (let k = 0; k < 3; k++) {
          const a = band[2 * k], b = band[2 * k + 1];
          this.power[k] += (Math.max(a * a, b * b) - this.power[k]) * detect;
          this.gain[k] += step[k];
          l += a * this.gain[k];
          r += b * this.gain[k];
        }
        if (dry && dry.length) { dry[0][i] = band[0] + band[2] + band[4]; if (dry[1]) dry[1][i] = band[1] + band[3] + band[5]; }
        wet[0][i] = ceiling(l * this.outGain);
        if (wet[1]) wet[1][i] = ceiling(r * this.outGain);
      }
    }
    return this.alive;
  }
}
/** Hits that outrun the attack are rounded off just under full scale. */
function ceiling(x) {
  const a = Math.abs(x);
  return a <= 0.9 ? x : Math.sign(x) * (0.9 + 0.1 * Math.tanh((a - 0.9) / 0.1));
}
registerProcessor("pf-ott", PFOtt);
