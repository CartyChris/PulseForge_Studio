// PulseForge touch effects: what the finger does to the whole beat, on the audio thread.
// It is given the finished mix and puts out only the CHANGE to it, which is added back on top. While nothing is touched
// that is silence, so the song sounds exactly as it does without it. Plain JS, no import/export (see loudness-processor.js);
// the unit tests load this same file.

const TFX_TAU = Math.PI * 2;
/** beats, from the left edge of the pad to the right */
const TFX_REPEATS = [1, 1 / 2, 1 / 4, 1 / 8, 1 / 16];
const TFX_GATES = [1 / 2, 1 / 4, 1 / 8, 1 / 16];
const TFX_ECHOES = [1 / 4, 1 / 2, 3 / 4, 1, 3 / 2];
const tfxPick = (list, x) => list[Math.min(list.length - 1, Math.max(0, Math.floor(x * list.length)))];
const tfxSoft = (v) => Math.tanh(v);
/** a broken sample (not a number) in the mix would ring in the echo for good; the engine mends the mix itself */
const tfxSafe = (v) => (v > -100 && v < 100 ? v : 0);

class TouchFx {
  constructor(rate) {
    this.rate = rate;
    this.size = Math.ceil(rate * 4);
    this.past = [new Float32Array(this.size), new Float32Array(this.size)];
    this.write = 0;
    this.mode = "filter";
    this.on = false;
    this.x = this.tx = 0.5; this.y = this.ty = 0.5;
    this.env = 0;
    this.bpm = 120; this.beat = 0; this.beatFrame = 0;
    this.glide = 1 - Math.exp(-1 / (rate * 0.012));
    this.fade = 1 / (rate * 0.006);
    // filter
    this.s1 = [0, 0]; this.s2 = [0, 0];
    // repeat
    this.slice = [new Float32Array(this.size), new Float32Array(this.size)];
    this.sliceAt = 0; this.sliceLen = 0; this.head = 0; this.looping = false;
    // echo: a loop of tape
    this.tape = [new Float32Array(this.size), new Float32Array(this.size)];
    this.tapeAt = 0; this.tapeLag = rate * 0.375; this.tapeLp = [0, 0]; this.send = 0; this.feed = 0; this.echoes = 0;
    // space: four lines feeding each other
    this.lines = [1687, 2053, 2521, 3169].map((n) => new Float32Array(Math.round((n * rate) / 44100)));
    this.lineAt = [0, 0, 0, 0]; this.lineLp = [0, 0, 0, 0]; this.wash = 0; this.washes = 0;
    // crush
    this.held = [0, 0]; this.hold = 0;
    // jet
    this.jet = [new Float32Array(2048), new Float32Array(2048)]; this.jetAt = 0;
    // tape stop
    this.lag = 0; this.speed = 1; this.stopLp = [0, 0];
    this.gate = 1;
    this.took = null;
  }

  set(m) {
    if (m.bpm > 0) this.bpm = m.bpm;
    if (m.beat !== undefined) { this.beat = m.beat; this.beatFrame = m.frame; }
    if (m.x !== undefined) this.tx = Math.min(1, Math.max(0, m.x));
    if (m.y !== undefined) this.ty = Math.min(1, Math.max(0, m.y));
    if (m.mode && m.mode !== this.mode) { this.mode = m.mode; this.fresh = true; if (this.on) this.begin = true; }
    if (m.on !== undefined && m.on !== this.on) { this.on = m.on; if (m.on) { this.begin = true; if (this.env === 0 || m.mode) { this.x = this.tx; this.y = this.ty; } } }
    if (m.take === true) this.took = { l: [], r: [], n: 0 };
  }

  beatAt(frame) { return this.beat + ((frame - this.beatFrame) / this.rate) * (this.bpm / 60); }
  /** nothing held, nothing ringing out */
  get idle() { return !this.on && this.env === 0 && this.echoes < 1e-5 && this.washes < 1e-5; }

  start(frame) {
    this.begin = false;
    const spb = (60 / this.bpm) * this.rate;
    if (this.mode === "repeat") {
      // the slice begins where the last step of the grid did, so the repeats sit on the beat
      const every = tfxPick(TFX_REPEATS, this.tx), now = this.beatAt(frame), since = Math.min(this.size - 1, Math.max(0, Math.round((now - Math.floor(now / every + 1e-6) * every) * spb)));
      for (let c = 0; c < 2; c++) for (let i = 0; i < since; i++) this.slice[c][i] = this.past[c][(this.write - since + i + this.size * 2) % this.size];
      this.sliceAt = since; this.head = since; this.looping = false;
    } else if (this.mode === "stop") { this.lag = 0; this.speed = 1; this.stopLp[0] = this.stopLp[1] = 0; }
    else if (this.mode === "filter") { this.s1[0] = this.s1[1] = this.s2[0] = this.s2[1] = 0; }
    else if (this.mode === "jet") { this.jet[0].fill(0); this.jet[1].fill(0); }
    else if (this.mode === "crush") this.hold = 0;
    else if (this.mode === "echo" && !this.echoes) this.tapeLag = Math.min(this.size - 2, tfxPick(TFX_ECHOES, this.tx) * spb); // nothing ringing: no need to slide there
  }

  /** `inL`, `inR`: the mix. `outL`, `outR`: what to add to it. */
  process(inL, inR, outL, outR, frame) {
    const n = inL.length, { rate, size } = this, insert = this.mode !== "echo" && this.mode !== "space", spb = (60 / this.bpm) * rate;
    if (this.begin) this.start(frame);
    if (this.idle && !this.took) { // keep listening, so a repeat has something to go back to
      for (let i = 0; i < n; i++) { this.past[0][this.write] = tfxSafe(inL[i]); this.past[1][this.write] = tfxSafe(inR[i]); if (++this.write === size) this.write = 0; outL[i] = outR[i] = 0; }
      return;
    }
    let peakEcho = 0, peakWash = 0;
    const want = insert && this.on ? 1 : 0, dry = [0, 0], wet = [0, 0], out = [outL, outR];
    for (let i = 0; i < n; i++) {
      this.x += (this.tx - this.x) * this.glide; this.y += (this.ty - this.y) * this.glide;
      const x = this.x, y = this.y;
      dry[0] = tfxSafe(inL[i]); dry[1] = tfxSafe(inR[i]);
      this.past[0][this.write] = dry[0]; this.past[1][this.write] = dry[1];
      this.env += Math.min(this.fade, Math.max(-this.fade, want - this.env));
      if (this.env < 1e-6) this.env = want ? this.env : 0;
      let addL = 0, addR = 0;

      if (this.env > 0) {
        wet[0] = dry[0]; wet[1] = dry[1];
        switch (this.mode) {
          case "filter": {
            // left half: closes from the top. Right half: thins out from the bottom. The middle is open.
            const low = x < 0.5, d = Math.min(1, Math.abs(x - 0.5) * 2), depth = Math.max(0, (d - 0.06) / 0.94);
            if ((i & 15) === 0 || this.fresh) {
              const hz = low ? 18000 * Math.pow(90 / 18000, depth) : 20 * Math.pow(6500 / 20, depth);
              this.g = Math.tan((Math.PI * Math.min(hz, rate * 0.45)) / rate); this.k = 1.35 - 1.2 * y; this.fresh = false;
            }
            const g = this.g, k = this.k, a = 1 / (1 + g * (g + k)), mix = Math.min(1, depth * 12);
            for (let c = 0; c < 2; c++) {
              const hp = (dry[c] - (g + k) * this.s1[c] - this.s2[c]) * a, bp = g * hp + this.s1[c], lp = g * bp + this.s2[c];
              this.s1[c] = g * hp + bp; this.s2[c] = g * bp + lp;
              wet[c] = dry[c] + ((low ? lp : hp) - dry[c]) * mix;
            }
            break;
          }
          case "repeat": {
            const len = Math.max(64, Math.min(size - 1, Math.round(tfxPick(TFX_REPEATS, this.tx) * spb)));
            if (this.sliceAt < size) { this.slice[0][this.sliceAt] = dry[0]; this.slice[1][this.sliceAt] = dry[1]; this.sliceAt++; }
            if (!this.looping && this.head >= len) { this.looping = true; this.head %= len; }
            if (this.looping) {
              if (this.head >= len) this.head %= len;
              const at = Math.floor(this.head), f = this.head - at, next = (at + 1) % len, ramp = Math.min(96, len / 4);
              const seam = Math.min(1, (this.head + 1) / ramp, (len - this.head) / ramp);
              for (let c = 0; c < 2; c++) wet[c] = (this.slice[c][at] * (1 - f) + this.slice[c][next] * f) * seam;
              const bend = y < 0.4 ? (y - 0.4) / 0.4 : y > 0.6 ? (y - 0.6) / 0.4 : 0; // an octave down to an octave up, flat in the middle
              this.head += Math.pow(2, bend);
            } else this.head++;
            break;
          }
          case "gate": {
            const every = tfxPick(TFX_GATES, this.tx), at = this.beatAt(frame + i) / every, open = at - Math.floor(at) < 0.5 ? 1 : 1 - y;
            this.gate += (open - this.gate) * (1 - Math.exp(-1 / (rate * 0.0015)));
            wet[0] = dry[0] * this.gate; wet[1] = dry[1] * this.gate;
            break;
          }
          case "crush": {
            const every = 1 + Math.pow(x, 2) * (rate / 1400), steps = Math.pow(2, 12 - 9.5 * y);
            if (this.hold <= 0) { this.hold += every; for (let c = 0; c < 2; c++) this.held[c] = Math.round(dry[c] * steps) / steps; }
            this.hold--;
            wet[0] = this.held[0]; wet[1] = this.held[1];
            break;
          }
          case "jet": {
            const lag = (0.0003 + 0.008 * (1 - x) * (1 - x)) * rate, fb = 0.9 * y, N = 2048;
            for (let c = 0; c < 2; c++) {
              const pos = (this.jetAt - lag - (c ? 3 : 0) + N * 2) % N, a = Math.floor(pos), f = pos - a, back = this.jet[c][a] * (1 - f) + this.jet[c][(a + 1) % N] * f;
              this.jet[c][this.jetAt] = tfxSoft(dry[c] + back * fb);
              wet[c] = (dry[c] + back) * 0.72;
            }
            this.jetAt = (this.jetAt + 1) % N;
            break;
          }
          case "stop": {
            const sec = 0.12 + 1.9 * (1 - x);
            if (this.speed > 0) this.speed = Math.max(0, this.speed - 1 / (sec * rate));
            this.lag = Math.min(size - 4, this.lag + (1 - this.speed));
            const pos = (this.write - this.lag + size * 2) % size, a = Math.floor(pos), f = pos - a, loud = Math.min(1, this.speed * 6);
            const dull = Math.min(1, 0.02 + Math.pow(this.speed, 0.4 + y * 2.2)); // the slower the tape, the duller
            for (let c = 0; c < 2; c++) {
              const v = this.past[c][a] * (1 - f) + this.past[c][(a + 1) % size] * f;
              this.stopLp[c] += (v - this.stopLp[c]) * dull;
              wet[c] = this.stopLp[c] * loud;
            }
            break;
          }
        }
        addL += (wet[0] - dry[0]) * this.env; addR += (wet[1] - dry[1]) * this.env;
      }

      // what you throw into the echo or the space rings on after you let go
      const throwing = this.on && this.mode === "echo" ? 1 : 0, blooming = this.on && this.mode === "space" ? 1 : 0;
      this.send += (throwing - this.send) * this.glide; this.wash += (blooming - this.wash) * this.glide;
      if (throwing || this.echoes > 1e-5) {
        const lag = Math.min(size - 2, tfxPick(TFX_ECHOES, this.tx) * spb);
        if (throwing) { this.tapeTo = lag; this.feed = 0.25 + 0.68 * y; }
        else this.feed = Math.min(this.feed, Math.pow(10, (-3 * this.tapeLag) / (6 * rate))); // let go: gone in some six seconds
        this.tapeLag += ((this.tapeTo ?? lag) - this.tapeLag) * (1 - Math.exp(-1 / (rate * 0.06)));
        const pos = (this.tapeAt - this.tapeLag + size * 2) % size, a = Math.floor(pos), f = pos - a;
        const l = this.tape[0][a] * (1 - f) + this.tape[0][(a + 1) % size] * f, r = this.tape[1][a] * (1 - f) + this.tape[1][(a + 1) % size] * f;
        this.tapeLp[0] += (l - this.tapeLp[0]) * 0.45; this.tapeLp[1] += (r - this.tapeLp[1]) * 0.45;
        // the sides swap each time round
        this.tape[0][this.tapeAt] = tfxSoft(dry[0] * this.send + this.tapeLp[1] * this.feed); this.tape[1][this.tapeAt] = tfxSoft(dry[1] * this.send + this.tapeLp[0] * this.feed);
        addL += l * 0.8; addR += r * 0.8;
        peakEcho = Math.max(peakEcho, Math.abs(this.tape[0][this.tapeAt]), Math.abs(this.tape[1][this.tapeAt]));
        if (++this.tapeAt === size) this.tapeAt = 0;
      }
      if (blooming || this.washes > 1e-5) {
        if (blooming) { this.dark = 0.12 + 0.8 * x; this.rise = 0.35 + 1.15 * y; this.long = 0.8 + 0.165 * y; } else this.long = Math.min(this.long, 0.9);
        const o = [0, 0, 0, 0];
        for (let k = 0; k < 4; k++) { const v = this.lines[k][this.lineAt[k]]; this.lineLp[k] += (v - this.lineLp[k]) * this.dark; o[k] = this.lineLp[k] * this.long; }
        const sum = (o[0] + o[1] + o[2] + o[3]) * 0.5, inA = dry[0] * this.wash * 0.5, inB = dry[1] * this.wash * 0.5;
        for (let k = 0; k < 4; k++) { const v = tfxSoft((k % 2 ? inB : inA) + o[k] - sum); this.lines[k][this.lineAt[k]] = v; if (++this.lineAt[k] >= this.lines[k].length) this.lineAt[k] = 0; peakWash = Math.max(peakWash, Math.abs(v)); }
        addL += (o[0] - o[2]) * this.rise; addR += (o[1] - o[3]) * this.rise;
      }
      out[0][i] = addL; out[1][i] = addR;
      if (++this.write === size) this.write = 0;
    }
    // measured over each stretch and let down slowly: one quiet gap between echoes is not the end
    this.echoes = Math.max(peakEcho, this.echoes * Math.exp(-n / (rate * 0.5))); this.washes = Math.max(peakWash, this.washes * Math.exp(-n / (rate * 0.2)));
    if (!this.on || this.mode !== "echo") if (this.echoes < 2e-5) { this.echoes = 0; this.tape[0].fill(0); this.tape[1].fill(0); }
    if (!this.on || this.mode !== "space") if (this.washes < 2e-5) { this.washes = 0; for (const l of this.lines) l.fill(0); this.lineLp.fill(0); }
    if (this.took) { const l = new Float32Array(n), r = new Float32Array(n); for (let i = 0; i < n; i++) { l[i] = inL[i] + outL[i]; r[i] = inR[i] + outR[i]; } this.took.l.push(l); this.took.r.push(r); this.took.n += n; }
  }
}
globalThis.pfTouchFx = { TouchFx, TFX_REPEATS, TFX_GATES, TFX_ECHOES };

if (typeof registerProcessor === "function") {
  const join = (parts, n) => { const a = new Float32Array(n); let at = 0; for (const p of parts) { a.set(p, at); at += p.length; } return a; };
  registerProcessor("pf-touch-fx", class extends AudioWorkletProcessor {
    constructor() {
      super();
      this.fx = new TouchFx(sampleRate);
      this.was = true;
      this.none = new Float32Array(128);
      this.port.onmessage = ({ data }) => {
        this.fx.set(data);
        if (data.take === false) { this.flush(); this.fx.took = null; this.port.postMessage({ done: true }); }
      };
    }
    /** hand over what was recorded, a second or so at a time */
    flush() {
      const t = this.fx.took;
      if (!t || !t.n) return;
      const l = join(t.l, t.n), r = join(t.r, t.n);
      this.port.postMessage({ l, r }, [l.buffer, r.buffer]);
      this.fx.took = { l: [], r: [], n: 0 };
    }
    process([input], [output]) {
      const l = input[0] ?? this.none, r = input[1] ?? l;
      this.fx.process(l, r, output[0], output[1] ?? output[0], currentFrame);
      if (this.fx.took && this.fx.took.n >= sampleRate) this.flush();
      if (this.fx.idle !== this.was) { this.was = this.fx.idle; this.port.postMessage({ idle: this.was }); }
      return true;
    }
  });
}
