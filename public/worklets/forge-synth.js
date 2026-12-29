/**
 * Forge: PulseForge's own wavetable synth, as one AudioWorklet file with no imports.
 *
 * Everything above the last block is plain JS with no browser in it: the unit tests and the panel load this same
 * file and read the classes from globalThis.PFForge. All waves are computed here, nothing is sampled.
 *
 * Time: every event carries an absolute audio frame and lands on exactly that sample. Modulation is worked out on
 * a fixed grid of 16 frames and ramped in between, so a render does not depend on how the host cuts its blocks.
 */
(() => {
  "use strict";
  const GRID = 16, MAX_UNI = 7, POLY = 16, SPARE = 8, FRAMES = 16, SIZE = 2048;
  const TAU = Math.PI * 2;

  // ───────────────────────────── parameters (flat numbers, same keys as src/engine/forge/params.ts) ─────────────
  const osc = (o) => ["On", "Table", "Pos", "Oct", "Semi", "Fine", "Uni", "Det", "Spread", "Phase", "Rand", "Level", "Pan", "Warp", "WarpAmt", "Route"].map((k) => o + k);
  const filt = (f) => ["Type", "Cut", "Res", "Drive", "Key", "Env"].map((k) => f + k);
  const env = (e) => ["A", "D", "S", "R", "C"].map((k) => e + k);
  const lfo = (l) => ["Shape", "Rate", "Sync", "Fade", "Phase", "Once", "Global"].map((k) => l + k);
  const KEYS = [
    ...osc("a"), ...osc("b"),
    "subLevel", "subOct", "subShape", "subRoute", "noiseLevel", "noiseType", "noiseRate", "noiseRoute",
    ...filt("f1"), ...filt("f2"), "filtPar",
    ...env("e1"), ...env("e2"), ...env("e3"), ...lfo("l1"), ...lfo("l2"), ...lfo("l3"),
    ...Array.from({ length: 12 }, (_, i) => [`m${i + 1}Src`, `m${i + 1}Dst`, `m${i + 1}Amt`]).flat(),
    "mac1", "mac2", "mac3", "mac4",
    "mode", "voices", "glide", "bendRange", "velAmt", "velCurve",
    "fxDrive", "drive", "tone", "fxChorus", "chMix", "chRate", "chDepth",
    "fxDelay", "dMix", "dSync", "dFb", "dPing", "fxReverb", "rMix", "rSize", "rDamp", "gain",
  ];
  const I = {};
  KEYS.forEach((k, i) => { I[k] = i; });
  /** Choices and switches: these jump. Everything else glides for a few ms when a knob moves, so it never zips. */
  const STEPPED = new Set(KEYS.filter((k) => /(On|Table|Oct|Semi|Uni|Warp|Route|Type|Shape|Sync|Once|Global|Src|Dst|Ping|Par)$|^(mode|voices|bendRange|fx\w+)$/.test(k)));

  const SOURCES = ["None", "Envelope 1", "Envelope 2", "Envelope 3", "LFO 1", "LFO 2", "LFO 3", "Velocity", "Key", "Mod wheel", "Aftertouch", "Random per note", "Macro 1", "Macro 2", "Macro 3", "Macro 4"];
  const DESTS = [
    "None", "A position", "B position", "Pitch", "A pitch", "B pitch", "A level", "B level", "Sub level", "Noise level",
    "A detune", "B detune", "A warp / FM", "B warp / FM", "Filter 1 cutoff", "Filter 1 resonance", "Filter 2 cutoff", "Filter 2 resonance",
    "Pan", "Volume", "LFO 1 speed", "LFO 2 speed", "LFO 3 speed", "Drive", "Chorus", "Delay", "Reverb", "Filter 1 drive",
  ];
  const D = { posA: 1, posB: 2, pitch: 3, pitchA: 4, pitchB: 5, levA: 6, levB: 7, sub: 8, noise: 9, detA: 10, detB: 11, warpA: 12, warpB: 13, cut1: 14, res1: 15, cut2: 16, res2: 17, pan: 18, vol: 19, rate1: 20, drive: 23, chorus: 24, delay: 25, reverb: 26, drv1: 27 };
  /** beats per LFO cycle / delay repeat; 0 = free-running */
  const SYNC_BEATS = [0, 16, 8, 4, 2, 1.5, 1, 2 / 3, 0.75, 0.5, 1 / 3, 0.25, 1 / 6, 0.125];
  const SYNC_NAMES = ["Free", "4 bars", "2 bars", "1 bar", "1/2", "1/4 dotted", "1/4", "1/4 triplet", "1/8 dotted", "1/8", "1/8 triplet", "1/16", "1/16 triplet", "1/32"];

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const sat = (x) => { if (x > 3) return 1; if (x < -3) return -1; const q = x * x; return (x * (27 + q)) / (27 + 9 * q); };

  // ───────────────────────────── wavetables ─────────────────────────────
  const twiddles = new Map();
  /** In-place radix-2 FFT (dir = 1 inverse, without scaling). */
  function fft(re, im, dir) {
    const n = re.length;
    let tw = twiddles.get(n);
    if (!tw) {
      tw = { c: new Float64Array(n / 2), s: new Float64Array(n / 2) };
      for (let i = 0; i < n / 2; i++) { tw.c[i] = Math.cos((TAU * i) / n); tw.s[i] = Math.sin((TAU * i) / n); }
      twiddles.set(n, tw);
    }
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1, step = n / len;
      for (let i = 0; i < n; i += len) for (let k = 0; k < half; k++) {
        const c = tw.c[k * step], s = dir * tw.s[k * step], p = i + k, q = p + half;
        const tr = re[q] * c - im[q] * s, ti = re[q] * s + im[q] * c;
        re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
      }
    }
  }

  const HMAX = SIZE / 2 - 1;
  /** Two copies per octave, each with only the harmonics that fit; short waves need fewer points. */
  const LEVELS = [];
  for (let h = HMAX, l = 1; ; l++) {
    LEVELS.push({ h, n: h > 181 ? 2048 : h > 64 ? 1024 : 512 });
    if (h === 1) break;
    h = Math.max(1, Math.min(h - 1, Math.round(SIZE / 2 / Math.pow(2, l / 2))));
  }

  const hash = (n) => { let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b); x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16; return (x >>> 0) / 4294967296; };
  const lerp = (a, b, t) => a + (b - a) * t;
  const morph = (list, t) => { const x = clamp(t, 0, 1) * (list.length - 1), i = Math.min(list.length - 2, Math.floor(x)); return [list[i], list[i + 1], x - i]; };
  const peakAt = (hz, centre, width) => { const d = (hz - centre) / width; return 1 / (1 + d * d); };
  const VOWELS = [[730, 1090, 2440], [530, 1840, 2480], [270, 2290, 3010], [570, 840, 2410], [300, 870, 2240]]; // A E I O U
  /** saw through three resonances, as if sung at `f0` */
  const sung = (h, t, f0, width, floor, vowels = VOWELS) => {
    const [a, b, x] = morph(vowels, t), hz = h * f0;
    let g = floor;
    for (let i = 0; i < 3; i++) g += peakAt(hz, lerp(a[i], b[i], x), width * (1 + i * 0.35)) / (1 + i * 0.7);
    return g / Math.pow(h, 0.75);
  };
  const DRAWBARS = [[0, 1, 0, 0, 0, 0, 0, 0, 0], [0.8, 1, 0.6, 0, 0, 0, 0, 0, 0], [0.9, 1, 1, 0.6, 0, 0, 0, 0, 0], [0.7, 1, 0.3, 0.9, 0.3, 0.8, 0.2, 0.2, 0.4], [1, 1, 1, 1, 1, 1, 1, 1, 1]];
  const BAR_HARM = [1, 2, 3, 4, 6, 8, 10, 12, 16];
  const saw = (p) => 1 - 2 * p;

  /** amp(h, t) = sine harmonics; wave(p, t) = one cycle sampled in time; ph(h, t) = phase of a harmonic. t runs 0..1. */
  const TABLES = [
    { name: "Analog", amp: (h, t) => { // sine, triangle, saw, square
      const sine = h === 1 ? 1 : 0, tri = h & 1 ? ((h & 2 ? -1 : 1) * 0.81) / (h * h) : 0, sw = 0.64 / h, sq = h & 1 ? 1.27 / h : 0;
      const [a, b, x] = morph([sine, tri, sw, sq], t); return lerp(a, b, x);
    } },
    { name: "Pulse Width", wave: (p, t) => (p < 0.5 - 0.46 * t ? 1 : -1) },
    { name: "Octave Saws", amp: (h, t) => 1 / h + (h % 2 === 0 ? (t * 2) / h : 0) + (h % 3 === 0 ? (Math.max(0, t - 0.4) * 2.4) / h : 0) },
    { name: "Vowels", amp: (h, t) => sung(h, t, 110, 90, 0.02) },
    { name: "Choir", amp: (h, t) => sung(h, t, 160, 190, 0.05, [[320, 800, 2200], [430, 900, 2400], [600, 1050, 2600], [760, 1250, 2800]]), ph: (h) => hash(h + 77) * TAU },
    { name: "Robot Talk", wave: (p, t) => { let s = 0; const [a, b, x] = morph(VOWELS, t); for (let i = 0; i < 3; i++) s += Math.sin(TAU * p * (lerp(a[i], b[i], x) / 90)) * Math.exp(-p * (5 + i * 2)) * (1 - p) / (1 + i * 0.5); return s; } },
    { name: "FM Bell", wave: (p, t) => Math.sin(TAU * p + (0.15 + t * 3.2) * Math.sin(TAU * 7 * p) + t * 0.8 * Math.sin(TAU * 11 * p)) },
    { name: "FM Glass", wave: (p, t) => Math.sin(TAU * p + (0.1 + t * 2.4) * Math.sin(TAU * 4 * p)) + 0.35 * t * Math.sin(TAU * 9 * p + 2 * Math.sin(TAU * 5 * p)) },
    { name: "FM Bass", wave: (p, t) => Math.sin(TAU * p + (0.3 + t * 5) * Math.sin(TAU * p + t * 1.3 * Math.sin(TAU * 2 * p))) },
    { name: "Drawbars", amp: (h, t) => { const i = BAR_HARM.indexOf(h); if (i < 0) return 0; const [a, b, x] = morph(DRAWBARS, t); return lerp(a[i], b[i], x); } },
    { name: "Church Organ", amp: (h, t) => { const o = Math.log2(h); return Number.isInteger(o) ? 1 / (1 + o * (1.4 - t)) : h % 3 === 0 && Number.isInteger(Math.log2(h / 3)) ? (t * 0.7) / (1 + Math.log2(h / 3)) : h < 40 ? (0.1 * t) / Math.sqrt(h) : 0; }, ph: (h) => hash(h + 5) * TAU },
    { name: "Reed", amp: (h, t) => ((h & 1 ? 1 : 0.15 + t * 0.6) * (0.3 + peakAt(h, 3 + t * 9, 3 + t * 4) * 1.8)) / Math.pow(h, 1.05) },
    { name: "Bit Steps", wave: (p, t) => { const n = Math.round(lerp(48, 4, Math.sqrt(t))); return Math.round(Math.sin(TAU * (Math.floor(p * n) + 0.5) / n) * n / 4) / (n / 4); } },
    { name: "Glitch", amp: (h, t) => { const i = Math.floor(t * 15.999); return h < 90 && hash(h * 131 + i * 7919) > 0.62 ? hash(h * 17 + i) / Math.pow(h, 0.55) : h === 1 ? 0.8 : 0; }, ph: (h, t) => hash(h * 3 + Math.floor(t * 15.999)) * TAU },
    { name: "Sync Sweep", wave: (p, t) => saw((p * (1 + t * 4.5)) % 1) * Math.min(1, (1 - p) * 12) },
    { name: "Hollow", amp: (h, t) => (h & 1 ? (1 / h) * (1 - 0.95 * peakAt(h, 2 + t * 20, 2 + t * 4)) : 0) },
    { name: "Comb Notch", amp: (h, t) => (1 / Math.pow(h, 0.85)) * Math.abs(Math.cos((Math.PI * h * (0.6 + t * 2.4)) / 9)) },
    { name: "Growl", amp: (h, t) => { const c = 3 + 22 * Math.pow(Math.sin(t * Math.PI), 2) + t * 8; return (0.25 + 5 * peakAt(h, c, 1.4 + t) + 2.5 * peakAt(h, c * 2.3, 2.5)) / Math.pow(h, 0.7); }, ph: (h, t) => (h * h * 0.06 * t) % TAU },
    { name: "Snarl", wave: (p, t) => sat((1.5 + t * 6) * (Math.sin(TAU * p) + 0.6 * Math.sin(TAU * (2 + 5 * t) * p) * (1 - p) + 0.35 * Math.sin(TAU * 3 * p + t * 7))) },
    { name: "Reese", amp: (h, t) => (1 / h) * (0.35 + 0.65 * Math.abs(Math.cos(h * (0.25 + t * 2.1)))), ph: (h, t) => Math.sin(h * 0.9 + t * 9) * 1.6 },
    { name: "Wavefold", wave: (p, t) => Math.sin((1 + t * 5.5) * 1.5 * Math.sin(TAU * p) + t * 0.5) },
    { name: "Brass", amp: (h, t) => { const edge = 2 + t * t * 34; return (h < edge ? 1 : Math.pow(edge / h, 2.6)) * (0.5 + peakAt(h, 2 + t * 4, 4)) / Math.pow(h, 0.85); }, ph: (h) => h * 0.35 },
    { name: "Bowed", amp: (h, t) => ((0.35 + 0.65 * Math.abs(Math.sin(h * (0.42 + t * 0.35)))) * (1 + 1.2 * peakAt(h, 5 + t * 6, 2))) / Math.pow(h, 1.25 - t * 0.35), ph: (h) => hash(h + 900) * 1.4 },
    { name: "Chip", wave: (p, t) => { const duty = [0.5, 0.25, 0.125], tri = Math.round((p < 0.5 ? 4 * p - 1 : 3 - 4 * p) * 7.5) / 7.5; const [a, b, x] = morph([tri, p < duty[0] ? 1 : -1, p < duty[1] ? 1 : -1, p < duty[2] ? 1 : -1], t); return lerp(a, b, x); } },
  ];

  /** One frame of a table as harmonics: x(p) = sum re*sin + im*cos, levelled so that morphing keeps its loudness. */
  function frameSpectrum(def, frame, re, im) {
    const t = frame / (FRAMES - 1);
    re.fill(0); im.fill(0);
    if (def.wave) {
      const x = new Float64Array(SIZE), y = new Float64Array(SIZE);
      for (let i = 0; i < SIZE; i++) x[i] = def.wave((i + 0.5) / SIZE, t);
      fft(x, y, -1);
      for (let h = 1; h <= HMAX; h++) { // undo the half-sample shift, then to sine/cosine parts
        const a = (Math.PI * h) / SIZE, c = Math.cos(a), s = Math.sin(a), r = x[h] * c + y[h] * s, q = y[h] * c - x[h] * s;
        re[h] = (-2 * q) / SIZE; im[h] = (2 * r) / SIZE;
      }
    } else {
      for (let h = 1; h <= HMAX; h++) {
        const a = def.amp(h, t), ph = def.ph ? def.ph(h, t) : 0;
        re[h] = a * Math.cos(ph); im[h] = a * Math.sin(ph);
      }
    }
    let sum = 0;
    for (let h = 1; h <= HMAX; h++) sum += re[h] * re[h] + im[h] * im[h];
    const g = 0.5 / Math.sqrt(sum || 1); // RMS 0.35
    for (let h = 1; h <= HMAX; h++) { re[h] *= g; im[h] *= g; }
  }

  class Wavetable {
    constructor(index) {
      this.def = TABLES[index];
      this.done = 0; // frames ready
      this.levels = LEVELS.map(({ n }) => new Float32Array(FRAMES * (n + 1)));
      this.re = new Float64Array(SIZE / 2); this.im = new Float64Array(SIZE / 2);
    }
    get ready() { return this.done === FRAMES; }
    buildFrame() {
      if (this.ready) return;
      const f = this.done, { re, im } = this;
      frameSpectrum(this.def, f, re, im);
      for (let l = 0; l < LEVELS.length;) { // a real wave needs only half of a transform: do two sizes in one
        const n = LEVELS[l].n, two = l + 1 < LEVELS.length && LEVELS[l + 1].n === n, x = new Float64Array(n), y = new Float64Array(n), at = f * (n + 1);
        const h1 = Math.min(LEVELS[l].h, n / 2 - 1), h2 = two ? Math.min(LEVELS[l + 1].h, n / 2 - 1) : 0;
        for (let k = 1; k <= h1; k++) {
          const a = im[k] / 2, b = re[k] / 2, m = n - k;
          x[k] = a; y[k] = -b; x[m] = a; y[m] = b;
          if (k <= h2) { x[k] += b; y[k] += a; x[m] -= b; y[m] += a; }
        }
        fft(x, y, 1);
        for (let b = 0; b < (two ? 2 : 1); b++) {
          const out = this.levels[l + b], s = b ? y : x;
          for (let i = 0; i < n; i++) out[at + i] = s[i];
          out[at + n] = s[0]; // so that reading between the last point and the first needs no wrap
        }
        l += two ? 2 : 1;
      }
      this.done++;
    }
  }
  const tableCache = new Array(TABLES.length).fill(null); // shared by every Forge in this audio context
  function getTable(index, now) {
    const i = clamp(Math.round(index) || 0, 0, TABLES.length - 1);
    const t = tableCache[i] ?? (tableCache[i] = new Wavetable(i));
    if (now) while (!t.ready) t.buildFrame();
    return t;
  }

  /** Half-band low-pass: bent, mirrored and synced waves are drawn at twice the rate and brought down through this. */
  const HB = 31, HALF = Float64Array.from({ length: HB }, (_, i) => {
    const x = i - (HB - 1) / 2, w = 0.42 + 0.5 * Math.cos((TAU * x) / (HB + 1)) + 0.08 * Math.cos((2 * TAU * x) / (HB + 1));
    return x === 0 ? 0.5 : (Math.sin((Math.PI * x) / 2) / (Math.PI * x)) * w;
  });

  // ───────────────────────────── voice ─────────────────────────────
  class Filter {
    constructor(comb) {
      this.z = new Float64Array(24); // two channels, 12 states each
      this.buf = new Float32Array((comb + 1) * 2); this.mask = comb; this.w = 0; this.used = false;
      this.g = 0; this.k = 0; this.d = 0; this.type = 0;
    }
    reset() { this.z.fill(0); if (this.used) { this.buf.fill(0); this.used = false; } this.w = 0; this.g = -1; }
  }

  class Voice {
    constructor(sr) {
      this.active = false; this.id = 0; this.midi = 60; this.vel = 1; this.velPan = 0; this.held = false; this.kill = 0; this.age = 0; this.order = 0;
      this.pitch = 60; this.pitchTo = 60; this.pitchLeft = 0;
      this.stage = new Int32Array(3); this.t = new Float64Array(3); this.from = new Float64Array(3); this.lev = new Float64Array(3);
      this.lph = new Float64Array(3); this.lval = new Float64Array(3); this.la = new Float64Array(3); this.lb = new Float64Array(3);
      this.ph = new Float64Array(MAX_UNI * 2 + 1); // A, B, sub
      this.tab = [null, null, null]; this.pos = new Float64Array(3);
      this.gain = new Float64Array(10); // last gains: A L/R, B L/R, sub L/R, noise L/R, amp L/R
      this.f1 = new Filter(sr > 50000 ? 8191 : 4095); this.f2 = new Filter(sr > 50000 ? 8191 : 4095);
      this.past = [0, 1, 2, 3].map(() => new Float64Array(HB - 1 + GRID * 2)); // A L/R, B L/R at twice the rate
      this.rnd = 0; this.seed = 1; this.fmLast = 0; this.nz = new Float64Array(8); this.fresh = true;
    }
    next() { let s = this.seed; s ^= s << 13; s ^= s >>> 17; s ^= s << 5; this.seed = s; return s * 4.656612873077393e-10; } // -1..1
  }

  const envShape = (x, k) => (k < 0.01 && k > -0.01 ? x : (1 - Math.exp(-k * x)) / (1 - Math.exp(-k)));

  // ───────────────────────────── engine ─────────────────────────────
  class ForgeEngine {
    /** @param opts {params, bpm, offline, seed}: offline builds waves at once instead of a frame per block */
    constructor(sampleRate, opts = {}) {
      this.sr = sampleRate; this.nyq = sampleRate * 0.49; this.offline = opts.offline !== false;
      this.goal = new Float64Array(KEYS.length); this.v = new Float64Array(KEYS.length); this.moving = false;
      this.voices = Array.from({ length: POLY + SPARE }, () => new Voice(sampleRate));
      this.queue = []; this.head = 0; this.frame = 0; this.order = 0; this.counter = opts.seed ?? 1; this.newest = null;
      this.bpm = opts.bpm ?? 120; this.bendTo = 0; this.bendNow = 0; this.wheelTo = 0; this.wheel = 0; this.pressTo = 0; this.press = 0; this.lastPitch = -1;
      this.stack = []; // held keys in the one-note modes
      this.gl = new Float64Array(3); this.gph = new Float64Array(3); this.ga = new Float64Array(3); this.gb = new Float64Array(3); this.gseed = 99;
      this.src = new Float64Array(SOURCES.length); this.mod = new Float64Array(DESTS.length); this.fxMod = new Float64Array(DESTS.length);
      this.smooth = 1 - Math.exp(-GRID / (0.006 * sampleRate));
      this.oL = [new Float64Array(GRID), new Float64Array(GRID)]; this.oR = [new Float64Array(GRID), new Float64Array(GRID)];
      this.xL = new Float64Array(GRID); this.xR = new Float64Array(GRID); this.yL = new Float64Array(GRID); this.yR = new Float64Array(GRID);
      this.zL = new Float64Array(GRID); this.zR = new Float64Array(GRID); this.sL = new Float64Array(GRID); this.sR = new Float64Array(GRID);
      this.mix = new Float64Array(GRID); this.incs = new Float64Array(MAX_UNI);
      const size = 1 << Math.ceil(Math.log2(sampleRate * 2.7));
      this.dly = [new Float32Array(size), new Float32Array(size)]; this.dMask = size - 1; this.dW = 0; this.dTime = 0; this.dLp = [0, 0]; this.dMixNow = 0;
      this.cho = [new Float32Array(4096), new Float32Array(4096)]; this.cW = 0; this.cPh = 0; this.cMixNow = 0;
      const k = sampleRate / 48000;
      this.lines = [1327, 1621, 1861, 2111, 2399, 2671, 2903, 3181].map((n) => Math.round(n * k * 1.25));
      this.rBuf = this.lines.map((n) => new Float32Array(1 << Math.ceil(Math.log2(n + 64)))); this.rLp = new Float64Array(8); this.rW = 0; this.rOut = new Float64Array(8); this.rMixNow = 0; this.rPh = 0;
      this.apLen = [142, 107, 379, 277].map((n) => Math.round(n * k)); this.apBuf = this.apLen.map((n) => new Float32Array(n)); this.apW = new Int32Array(4);
      this.dr = new Float64Array(2); this.toneZ = new Float64Array(2); this.driveNow = 0; this.gainNow = -1;
      this.quiet = 0; this.asleep = true; this.pos0 = 0; this.fmLast = 0;
      this.setParams(opts.params ?? {}, true);
      this.clearTails();
    }

    setParams(params, now = false) {
      const idle = now || (this.asleep && !this.voices.some((v) => v.active));
      for (const key in params) {
        const i = I[key], x = params[key];
        if (i === undefined || !Number.isFinite(x)) continue;
        this.goal[i] = x;
        if (idle || STEPPED.has(key)) this.v[i] = x; else this.moving = true;
      }
      if (now) this.gainNow = -1;
      this.slots = [];
      for (let m = 0; m < 12; m++) {
        const at = I.m1Src + m * 3, s = this.v[at] | 0, d = this.v[at + 1] | 0;
        if (s > 0 && d > 0 && s < SOURCES.length && d < DESTS.length) this.slots.push(s, d, at + 2);
      }
      for (const t of [I.aTable, I.bTable]) getTable(this.v[t], this.offline || now);
      getTable(0, true); // the sub reads its shapes from Analog
    }

    /** Events: {t:"on",frame,id,midi,vel,pan} {t:"off",frame,id|midi} {t:"glide",frame,id,midi,dur} {t:"bend"|"wheel"|"press",frame,x} {t:"set",frame,p} {t:"tempo",frame,x} {t:"panic",frame} */
    push(ev) {
      if (!Number.isFinite(ev.frame)) ev.frame = this.frame;
      if (ev.t === "off" && this.v[I.mode] === 2) ev.frame += Math.round(this.sr * 0.002); // notes drawn end to end still tie
      ev.rank = ev.t === "on" ? 2 : ev.t === "off" ? 1 : ev.t === "glide" ? 3 : 0;
      ev.order = this.order++;
      const q = this.queue;
      let i = q.length;
      q.push(ev);
      while (i > this.head) {
        const p = q[i - 1];
        if (p.frame < ev.frame || (p.frame === ev.frame && (p.rank < ev.rank || (p.rank === ev.rank && p.order < ev.order)))) break;
        q[i] = p; i--;
      }
      q[i] = ev;
    }

    /** Everything stops ringing on (releases still play out) and nothing already queued will sound. */
    releaseAll() {
      for (let i = this.head; i < this.queue.length; i++) { const e = this.queue[i]; if (e.t === "on" || e.t === "off" || e.t === "glide") e.t = "skip"; }
      this.stack.length = 0;
      for (const v of this.voices) if (v.active) this.release(v);
    }

    handle(e) {
      if (e.t === "on") this.noteOn(e);
      else if (e.t === "off") this.noteOff(e);
      else if (e.t === "glide") {
        for (const v of this.voices) if (v.active && !v.kill && v.id === e.id) { v.pitchTo = e.midi; v.pitchLeft = Math.max(1, Math.round(e.dur * this.sr)); }
      } else if (e.t === "bend") this.bendTo = e.x;
      else if (e.t === "wheel") this.wheelTo = clamp(e.x, 0, 1);
      else if (e.t === "press") this.pressTo = clamp(e.x, 0, 1);
      else if (e.t === "set") this.setParams(e.p);
      else if (e.t === "tempo") { if (e.x > 0) this.bpm = e.x; }
      else if (e.t === "panic") { this.stack.length = 0; for (const v of this.voices) if (v.active) this.release(v); }
    }

    release(v) { v.held = false; for (let e = 0; e < 3; e++) if (v.stage[e] !== 0 && v.stage[e] !== 4) { v.stage[e] = 4; v.t[e] = 0; v.from[e] = v.lev[e]; } }

    noteOn(e) {
      const mode = this.v[I.mode] | 0;
      let glide = this.v[I.glide];
      if (mode > 0) {
        const cur = this.voices.find((v) => v.active && !v.kill && v.order === this.monoOrder);
        const tied = !!cur && cur.held;
        if (mode === 2 && !tied) glide = 0; // legato slides only between notes that touch
        this.stack.push({ id: e.id, midi: e.midi });
        if (cur) {
          cur.id = e.id; cur.midi = e.midi; cur.held = true; this.slide(cur, e.midi, glide);
          if (mode === 1 || !tied) { cur.vel = e.vel; cur.velPan = e.pan ?? 0; cur.rnd = cur.next() * 0.5 + 0.5; this.retrigger(cur); }
          return;
        }
      }
      let held = 0, oldest = null, free = null, dying = null;
      for (const v of this.voices) {
        if (!v.active) { free ??= v; continue; }
        if (v.kill) { if (!dying || v.kill < dying.kill) dying = v; continue; }
        held++;
        // steal what is already fading first, then the oldest
        if (!oldest || (v.held === oldest.held ? v.order < oldest.order : !v.held)) oldest = v;
      }
      if (held >= clamp(this.v[I.voices] | 0, 1, POLY) && oldest) oldest.kill = this.killFrames();
      this.startVoice(free ?? dying ?? oldest, e, glide);
    }

    killFrames() { return Math.round(this.sr * 0.005 / GRID) * GRID; }
    slide(v, midi, sec) { v.pitchTo = midi; v.pitchLeft = sec > 0.001 ? Math.round(sec * this.sr) : 0; if (!v.pitchLeft) v.pitch = midi; this.lastPitch = midi; }

    retrigger(v) {
      for (let e = 0; e < 3; e++) { v.stage[e] = 1; v.t[e] = 0; v.from[e] = e === 0 ? v.lev[0] : 0; }
      v.age = 0;
      for (let l = 0; l < 3; l++) { v.lph[l] = this.v[I.l1Phase + l * 7]; v.la[l] = v.next(); v.lb[l] = v.next(); }
    }

    startVoice(v, e, glide) {
      const n = this.counter++;
      v.active = true; v.kill = 0; v.id = e.id; v.midi = e.midi; v.vel = e.vel; v.velPan = e.pan ?? 0; v.held = true; v.order = n; this.newest = v; this.monoOrder = n;
      v.seed = (hash(n * 7 + e.midi) * 4294967295) | 1; v.next(); v.rnd = v.next() * 0.5 + 0.5;
      for (const h of v.past) h.fill(0);
      v.lev.fill(0); v.gain.fill(0); v.fmLast = 0; v.nz.fill(0); v.f1.reset(); v.f2.reset(); v.fresh = true;
      v.pitch = glide > 0.001 && this.lastPitch >= 0 ? this.lastPitch : e.midi; v.pitchLeft = 0;
      this.slide(v, e.midi, glide);
      this.retrigger(v);
      for (let o = 0; o < 2; o++) {
        const at = I.aOn + o * 16, base = this.v[at + 9], rand = this.v[at + 10];
        for (let u = 0; u < MAX_UNI; u++) { const p = base + (v.next() * 0.5 + 0.5) * rand; v.ph[o * MAX_UNI + u] = p - Math.floor(p); }
        v.tab[o] = null;
      }
      v.ph[MAX_UNI * 2] = 0;
      this.asleep = false; this.quiet = 0;
    }

    noteOff(e) {
      const s = this.stack;
      if (this.v[I.mode] > 0) {
        const i = e.id !== undefined ? s.findIndex((x) => x.id === e.id) : s.findIndex((x) => x.midi === e.midi);
        if (i < 0) return;
        const top = i === s.length - 1; s.splice(i, 1);
        if (!top) return;
        const v = this.voices.find((x) => x.active && !x.kill && x.order === this.monoOrder);
        if (!v) return;
        const back = s[s.length - 1];
        if (back) { v.id = back.id; v.midi = back.midi; this.slide(v, back.midi, this.v[I.glide]); if (this.v[I.mode] === 1) this.retrigger(v); } else this.release(v);
        return;
      }
      s.length = 0;
      for (const v of this.voices) if (v.active && v.held && (e.id !== undefined ? v.id === e.id : v.midi === e.midi)) { this.release(v); if (e.id === undefined) break; }
    }

    // ── control rate ──
    stepEnv(v, e, dt) {
      const at = I.e1A + e * 5, p = this.v, k = p[at + 4] * 7;
      let left = dt;
      for (let guard = 0; guard < 4; guard++) {
        const st = v.stage[e];
        if (st === 0) { v.lev[e] = 0; return; }
        if (st === 3) { v.lev[e] += (p[at + 2] - v.lev[e]) * 0.2; return; }
        const dur = Math.max(st === 4 ? 0.003 : 0.0005, st === 1 ? p[at] : st === 2 ? p[at + 1] : p[at + 3]);
        const room = dur - v.t[e];
        if (left < room) {
          v.t[e] += left;
          const x = envShape(v.t[e] / dur, k), to = st === 1 ? 1 : st === 2 ? p[at + 2] : 0;
          v.lev[e] = v.from[e] + (to - v.from[e]) * x;
          return;
        }
        left -= Math.max(0, room); v.t[e] = 0;
        if (st === 1) { v.stage[e] = 2; v.lev[e] = v.from[e] = 1; }
        else if (st === 2) { v.stage[e] = 3; v.lev[e] = p[at + 2]; return; }
        else { v.stage[e] = 0; v.lev[e] = 0; return; }
      }
    }

    lfoHz(l, rateMod) {
      const at = I.l1Shape + l * 7, beats = SYNC_BEATS[this.v[at + 2] | 0] ?? 0;
      return (beats ? this.bpm / 60 / beats : this.v[at + 1]) * (rateMod ? Math.pow(2, rateMod * 4) : 1);
    }
    lfoAt(shape, x, a, b) {
      switch (shape) {
        case 1: return x < 0.25 ? 4 * x : x < 0.75 ? 2 - 4 * x : 4 * x - 4;
        case 2: return 2 * x - 1;
        case 3: return 1 - 2 * x;
        case 4: return x < 0.5 ? 1 : -1;
        case 5: return a;
        case 6: return a + (b - a) * (0.5 - 0.5 * Math.cos(Math.PI * x));
        default: return Math.sin(TAU * x);
      }
    }

    stepShared(dt) {
      if (this.moving) {
        let still = true;
        for (let i = 0; i < KEYS.length; i++) {
          const d = this.goal[i] - this.v[i];
          if (d === 0) continue;
          if (Math.abs(d) < 1e-5 * (1 + Math.abs(this.goal[i]))) this.v[i] = this.goal[i]; else { this.v[i] += d * this.smooth; still = false; }
        }
        if (still) this.moving = false;
      }
      this.bendNow += (this.bendTo - this.bendNow) * 0.12; this.wheel += (this.wheelTo - this.wheel) * 0.06; this.press += (this.pressTo - this.press) * 0.06;
      for (let l = 0; l < 3; l++) {
        const at = I.l1Shape + l * 7;
        if (!this.v[at + 6]) continue;
        let x = this.gph[l] + this.lfoHz(l, 0) * dt;
        if (x >= 1) { x -= Math.floor(x); this.ga[l] = this.gb[l]; this.gseed = (this.gseed * 1103515245 + 12345) & 0x7fffffff; this.gb[l] = this.gseed / 0x3fffffff - 1; }
        this.gph[l] = x;
        const p = x + this.v[at + 4];
        this.gl[l] = this.lfoAt(this.v[at] | 0, p - Math.floor(p), this.ga[l], this.gb[l]);
      }
    }

    modulate(v, dt) {
      const { src, mod, slots } = this, p = this.v, s0 = v.fresh;
      for (let e = 0; e < 3; e++) { this.stepEnv(v, e, dt); src[1 + e] = v.lev[e]; }
      for (let l = 0; l < 3; l++) {
        const at = I.l1Shape + l * 7;
        if (p[at + 6]) { v.lval[l] = this.gl[l]; } else {
          let x = v.lph[l] + (s0 ? 0 : this.lfoHz(l, mod[D.rate1 + l]) * dt); // last tick's speed mod
          if (x >= 1) { if (p[at + 5]) x = 0.999999; else { x -= Math.floor(x); v.la[l] = v.lb[l]; v.lb[l] = v.next(); } }
          v.lph[l] = x; v.lval[l] = this.lfoAt(p[at] | 0, x, v.la[l], v.lb[l]);
        }
        const fade = p[at + 3];
        src[4 + l] = fade > 0.001 && v.age < fade ? (v.lval[l] * v.age) / fade : v.lval[l];
      }
      v.age += dt;
      src[7] = v.vel; src[8] = (v.pitch - 60) / 48; src[9] = this.wheel; src[10] = this.press; src[11] = v.rnd;
      for (let m = 0; m < 4; m++) src[12 + m] = p[I.mac1 + m];
      mod.fill(0);
      for (let i = 0; i < slots.length; i += 3) mod[slots[i + 1]] += src[slots[i]] * p[slots[i + 2]];
      if (v === this.newest) this.fxMod.set(mod);
    }

    // ── audio ──
    /** One oscillator, all its unison copies, into oL/oR. `fm` is the other oscillator's output or null. */
    renderOsc(v, o, semis, det, warpAmt, fm, len, table, fade) {
      const p = this.v, at = I.aOn + o * 16, L = this.oL[o], R = this.oR[o], { incs, sr } = this;
      const uni = o < 2 ? clamp(p[at + 6] | 0, 1, MAX_UNI) : 1, spread = p[at + 8], warp = o < 2 ? p[at + 13] | 0 : 0;
      const hz = Math.min(sr * 0.45, 440 * Math.pow(2, (semis - 69) / 12));
      let top = 0;
      for (let u = 0; u < uni; u++) {
        const side = uni > 1 ? (2 * u) / (uni - 1) - 1 : 0, c = side * det * 0.0288811325; // up to 50 cents each way
        incs[u] = (hz * (1 + c + c * c * 0.5)) / sr;
        if (incs[u] > top) top = incs[u];
      }
      const ratio = warp === 1 ? 1 + warpAmt * 7 : 1, knee = warp === 2 ? 0.5 - 0.44 * warpAmt : 0.5, depth = warp === 3 ? warpAmt * warpAmt * 1.6 : 0;
      const reach = warp === 1 ? ratio : warp === 2 ? 0.5 / knee : warp === 3 ? 1 + depth * 9 : warp === 4 ? 1 + warpAmt * 3 : 1;
      const os = warp === 0 ? 1 : 2, pastL = os === 2 ? v.past[o * 2] : L, pastR = os === 2 ? v.past[o * 2 + 1] : R, w0 = os === 2 ? HB - 1 : 0, steps = len * os;
      const hTop = (0.49 / Math.max(1e-6, top * reach)) | 0;
      let l = clamp(Math.floor(2 * Math.log2(SIZE / 2 / Math.max(1, hTop))) - 1, 0, LEVELS.length - 1);
      while (l < LEVELS.length - 1 && LEVELS[l].h > hTop) l++;
      const n = LEVELS[l].n, row = n + 1, data = table.levels[l];
      const at1 = v.pos[o] * (FRAMES - 1), from = this.pos0 * (FRAMES - 1), f = Math.min(FRAMES - 2, Math.floor(at1)), a0 = f * row;
      const m1 = at1 - f, m0 = clamp(from - f, 0, 1), dm = (m1 - m0) / len, norm = 1 / Math.sqrt(uni), edge = warp === 1 ? Math.max(0.03, top * 4) : 0;
      if (fade <= 0) { L.fill(0); R.fill(0); if (os === 2) { pastL.fill(0, w0); pastR.fill(0, w0); } }
      const f0 = fade === 0 ? 1 : fade < 0 ? 1 : 0, df = fade === 0 ? 0 : fade < 0 ? -1 / len : 1 / len; // changing waves: old out, new in
      for (let u = 0; u < uni; u++) {
        const inc = incs[u], pan = uni > 1 ? (u & 1 ? 1 : -1) * spread * (1 - Math.floor(u / 2) * (2 / uni) * 0.6) * (uni & 1 && u === uni - 1 ? 0 : 1) : 0;
        const gl = norm * Math.sqrt(1 - pan), gr = norm * Math.sqrt(1 + pan);
        let ph = v.ph[o * MAX_UNI + u], mx = m0, g = f0;
        if (warp === 0) {
          for (let i = 0; i < len; i++) {
            const x = ph * n, j = x | 0, fr = x - j, q = a0 + j, r = q + row;
            const s0 = data[q] + (data[q + 1] - data[q]) * fr, s1 = data[r] + (data[r + 1] - data[r]) * fr, s = (s0 + (s1 - s0) * mx) * g;
            L[i] += s * gl; R[i] += s * gr;
            ph += inc; if (ph >= 1) ph -= 1;
            mx += dm; g += df;
          }
        } else {
          const step = inc / os, dmx = dm / os, dg = df / os;
          for (let i = 0; i < steps; i++) {
            let y = ph, w = g;
            if (warp === 1) { y = ph * ratio; y -= Math.floor(y); if (1 - ph < edge) w *= (1 - ph) / edge; }
            else if (warp === 2) y = ph < knee ? (ph * 0.5) / knee : 0.5 + ((ph - knee) * 0.5) / (1 - knee);
            else if (warp === 3) { if (fm) { const h = i >> 1; y = ph + depth * (i & 1 ? fm[h] : (fm[h] + (h ? fm[h - 1] : this.fmLast)) * 0.5); y -= Math.floor(y); } }
            let x = y * n, j = x | 0, fr = x - j, q = a0 + j, r = q + row;
            let s0 = data[q] + (data[q + 1] - data[q]) * fr, s = s0 + (data[r] + (data[r + 1] - data[r]) * fr - s0) * mx;
            if (warp === 4) { // the wave forwards, then mirrored
              x = (1 - Math.abs(2 * ph - 1)) * (n - 1); j = x | 0; fr = x - j; q = a0 + j; r = q + row;
              s0 = data[q] + (data[q + 1] - data[q]) * fr; s += (s0 + (data[r] + (data[r + 1] - data[r]) * fr - s0) * mx - s) * warpAmt;
            }
            s *= w; pastL[w0 + i] += s * gl; pastR[w0 + i] += s * gr;
            ph += step; if (ph >= 1) ph -= 1;
            mx += dmx; g += dg;
          }
        }
        if (fade >= 0) v.ph[o * MAX_UNI + u] = ph;
      }
      if (os === 2 && fade >= 0) for (let c = 0; c < 2; c++) {
        const x = c ? pastR : pastL, out = c ? R : L, mid = (HB - 1) / 2;
        for (let i = 0; i < len; i++) {
          const j = i * 2 + mid + 1;
          let s = x[j] * 0.5;
          for (let k = 1; k <= mid; k += 2) s += (x[j - k] + x[j + k]) * HALF[mid + k];
          out[i] = s;
        }
        x.copyWithin(0, steps, steps + HB - 1);
      }
    }

    /** Add src to a bus with the gain gliding from where the last chunk left it. */
    add(v, slot, sL, sR, level, pan, route, len) {
      const gl = level * Math.sqrt(clamp(1 - pan, 0, 2)), gr = level * Math.sqrt(clamp(1 + pan, 0, 2)), g = v.gain;
      if (v.fresh) { g[slot] = gl; g[slot + 1] = gr; }
      let a = g[slot], b = g[slot + 1];
      const da = (gl - a) / len, db = (gr - b) / len;
      const tL = route === 1 ? this.yL : route === 2 ? this.zL : this.xL, tR = route === 1 ? this.yR : route === 2 ? this.zR : this.xR;
      for (let i = 0; i < len; i++) { a += da; b += db; tL[i] += sL[i] * a; tR[i] += sR[i] * b; }
      g[slot] = gl; g[slot + 1] = gr;
    }

    filter(F, type, L, R, len, hz, res, drive) {
      if (F.type !== type) { F.reset(); F.type = type; }
      if (type === 0) return;
      const z = F.z, sr = this.sr, pre = 1 + drive * drive * 11, post = 1 / Math.sqrt(1 + (pre - 1) * 0.55);
      hz = clamp(hz, 16, sr * 0.45);
      if (drive > 0.002) for (let i = 0; i < len; i++) { L[i] = sat(L[i] * pre * 0.8) * post * 1.25; R[i] = sat(R[i] * pre * 0.8) * post * 1.25; }
      if (type === 6) { // comb: a tuned echo of itself
        const size = F.mask, buf = F.buf, to = Math.min(size - 4, sr / hz), fb = res * 0.985, d0 = F.g < 0 ? to : F.g, dd = (to - d0) / len;
        F.used = true;
        let d = d0, w = F.w, l0 = z[0], l1 = z[1];
        for (let i = 0; i < len; i++) {
          d += dd;
          const rd = w - d + size + 1, j = Math.floor(rd), fr = rd - j, a = j & size, b = (j + 1) & size, o = size + 1;
          const eL = buf[a] + (buf[b] - buf[a]) * fr, eR = buf[o + a] + (buf[o + b] - buf[o + a]) * fr;
          l0 += (eL - l0) * 0.75; l1 += (eR - l1) * 0.75;
          const yL = L[i] * 0.7 + l0 * fb, yR = R[i] * 0.7 + l1 * fb;
          buf[w] = 2 * sat(yL * 0.5); buf[o + w] = 2 * sat(yR * 0.5);
          L[i] = yL; R[i] = yR; w = (w + 1) & size;
        }
        F.w = w; F.g = to; z[0] = l0; z[1] = l1;
        return;
      }
      if (type === 7) { // formant: cutoff sings A E I O U from low to high, resonance narrows the mouth
        const x = clamp(Math.log2(hz / 60) / 7, 0, 1) * 4, i0 = Math.min(3, Math.floor(x)), fr = x - i0, va = VOWELS[i0], vb = VOWELS[i0 + 1], k = 1 / (3 + res * 14);
        this.sL.fill(0); this.sR.fill(0);
        for (let b = 0; b < 3; b++) {
          const g = Math.tan((Math.PI * lerp(va[b], vb[b], fr)) / sr), a1 = 1 / (1 + g * (g + k)), a2 = g * a1, amp = (1.7 + res * 2.2) * k / (1 + b * 0.45) * 2.2, zi = b * 2;
          for (let c = 0; c < 2; c++) {
            const X = c ? R : L, Y = c ? this.sR : this.sL, s = zi + c * 12;
            let i1 = z[s], i2 = z[s + 1];
            for (let i = 0; i < len; i++) { const v3 = X[i] - i2, v1 = a1 * i1 + a2 * v3, v2 = i2 + g * v1; i1 = 2 * v1 - i1; i2 = 2 * v2 - i2; Y[i] += v1 * amp; }
            z[s] = i1; z[s + 1] = i2;
          }
        }
        for (let i = 0; i < len; i++) { L[i] = this.sL[i]; R[i] = this.sR[i]; }
        return;
      }
      const gT = Math.tan((Math.PI * hz) / sr), g0 = F.g < 0 ? gT : F.g, dg = (gT - g0) / len;
      if (type === 1) { // four-pole ladder, feedback solved for this very sample, input stage saturates
        const kT = res * 4.15, k0 = F.g < 0 ? kT : F.k, dk = (kT - k0) / len;
        let a1 = z[0], a2 = z[1], a3 = z[2], a4 = z[3], b1 = z[12], b2 = z[13], b3 = z[14], b4 = z[15], g = g0, k = k0;
        for (let i = 0; i < len; i++) {
          g += dg; k += dk;
          const h = 1 / (1 + g), G = g * h, G2 = G * G, inv = 1 / ((1 + k * G2 * G2) * 1.5), lift = 1 + k * 0.45;
          let u = 1.5 * sat((L[i] * lift - k * h * (((a1 * G + a2) * G + a3) * G + a4)) * inv), y = (u - a1) * G;
          u = y + a1; a1 = u + y; y = (u - a2) * G; u = y + a2; a2 = u + y; y = (u - a3) * G; u = y + a3; a3 = u + y; y = (u - a4) * G; u = y + a4; a4 = u + y;
          L[i] = u;
          u = 1.5 * sat((R[i] * lift - k * h * (((b1 * G + b2) * G + b3) * G + b4)) * inv); y = (u - b1) * G;
          u = y + b1; b1 = u + y; y = (u - b2) * G; u = y + b2; b2 = u + y; y = (u - b3) * G; u = y + b3; b3 = u + y; y = (u - b4) * G; u = y + b4; b4 = u + y;
          R[i] = u;
        }
        z[0] = a1; z[1] = a2; z[2] = a3; z[3] = a4; z[12] = b1; z[13] = b2; z[14] = b3; z[15] = b4;
        F.k = kT;
      } else { // state-variable: 2 low, 3 high, 4 band, 5 notch
        const kT = 1.42 - Math.sqrt(res) * 1.38, k0 = F.g < 0 ? kT : F.k, dk = (kT - k0) / len;
        for (let c = 0; c < 2; c++) {
          const X = c ? R : L, s = c * 12;
          let i1 = z[s], i2 = z[s + 1], g = g0, k = k0;
          for (let i = 0; i < len; i++) {
            g += dg; k += dk;
            const x = X[i], a1 = 1 / (1 + g * (g + k)), v3 = x - i2, v1 = a1 * (i1 + g * v3), v2 = i2 + g * v1;
            i1 = 2 * v1 - i1; i2 = 2 * v2 - i2;
            if (i1 > 1.5 || i1 < -1.5) i1 = 3 * sat(i1 / 3); // the peak rounds off instead of running away
            X[i] = type === 2 ? v2 : type === 3 ? x - k * v1 - v2 : type === 4 ? v1 * (0.6 + k * 0.4) : x - k * v1;
          }
          z[s] = i1; z[s + 1] = i2;
        }
        F.k = kT;
      }
      F.g = gT;
    }

    renderVoice(v, len, outL, outR) {
      const p = this.v, m = this.mod, dt = len / this.sr;
      this.modulate(v, dt);
      if (v.pitchLeft > 0) { const step = Math.min(len, v.pitchLeft); v.pitch += ((v.pitchTo - v.pitch) * step) / v.pitchLeft; v.pitchLeft -= step; if (!v.pitchLeft) v.pitch = v.pitchTo; }
      const semi = (x) => x * Math.abs(x) * 24;
      const base = v.pitch + this.bendNow + semi(m[D.pitch]);
      const { xL, xR, yL, yR, zL, zR } = this;
      for (let i = 0; i < len; i++) { xL[i] = 0; xR[i] = 0; yL[i] = 0; yR[i] = 0; zL[i] = 0; zR[i] = 0; }

      const fmA = (p[I.aWarp] | 0) === 3, fmB = (p[I.bWarp] | 0) === 3 && !fmA; // each can listen to the other, not both at once
      this.levA = p[I.aOn] ? clamp(p[I.aLevel] + m[D.levA], 0, 1.5) : 0; this.levB = p[I.bOn] ? clamp(p[I.bLevel] + m[D.levB], 0, 1.5) : 0;
      for (let turn = 0; turn < 2; turn++) {
        const o = fmA ? 1 - turn : turn, at = I.aOn + o * 16, level = o ? this.levB : this.levA;
        if (level < 1e-5 && v.gain[o * 2] < 1e-5 && !(o ? fmA : fmB)) continue;
        this.pos0 = v.pos[o]; v.pos[o] = clamp(p[at + 2] + m[D.posA + o], 0, 1);
        if (v.fresh) this.pos0 = v.pos[o];
        const semis = base + p[at + 3] * 12 + p[at + 4] + p[at + 5] / 100 + semi(m[D.pitchA + o]), det = clamp(p[at + 7] + m[D.detA + o], 0, 1), amt = clamp(p[at + 14] + m[D.warpA + o], 0, 1);
        let fm = null;
        if (o ? fmB : fmA) { fm = this.mix; const a = this.oL[1 - o], b = this.oR[1 - o]; for (let i = 0; i < len; i++) fm[i] = a[i] + b[i]; this.fmLast = v.fmLast; v.fmLast = fm[len - 1]; }
        let t = getTable(p[at + 1], this.offline);
        if (!t.ready) t = v.tab[o] ?? getTable(0, false); // still being computed: keep the old wave
        if (v.tab[o] && v.tab[o] !== t) { this.renderOsc(v, o, semis, det, amt, fm, len, v.tab[o], -1); this.renderOsc(v, o, semis, det, amt, fm, len, t, 1); }
        else this.renderOsc(v, o, semis, det, amt, fm, len, t, 0);
        v.tab[o] = t;
      }
      if (this.levA > 0 || v.gain[0] > 0) this.add(v, 0, this.oL[0], this.oR[0], this.levA, p[I.aPan], p[I.aRoute] | 0, len);
      if (this.levB > 0 || v.gain[2] > 0) this.add(v, 2, this.oL[1], this.oR[1], this.levB, p[I.bPan], p[I.bRoute] | 0, len);

      const sub = clamp(p[I.subLevel] + m[D.sub], 0, 1.5);
      if (sub > 1e-5 || v.gain[4] > 1e-5) {
        // sine, triangle, square: three frames of the Analog table
        const inc = Math.min(0.4, (440 * Math.pow(2, (base + (p[I.subOct] | 0) * 12 - 69) / 12)) / this.sr), t = tableCache[0], shape = p[I.subShape] | 0;
        const hTop = (0.49 / inc) | 0; let l = 0; while (l < LEVELS.length - 1 && LEVELS[l].h > hTop) l++;
        const n = LEVELS[l].n, data = t.levels[l], a0 = (shape === 1 ? 5 : shape === 2 ? 15 : 0) * (n + 1), s = this.mix;
        let ph = v.ph[MAX_UNI * 2];
        for (let i = 0; i < len; i++) { const x = ph * n, j = x | 0; s[i] = data[a0 + j] + (data[a0 + j + 1] - data[a0 + j]) * (x - j); ph += inc; if (ph >= 1) ph -= 1; }
        v.ph[MAX_UNI * 2] = ph;
        this.add(v, 4, s, s, sub * 1.3, 0, p[I.subRoute] | 0, len);
      }
      const noise = clamp(p[I.noiseLevel] + m[D.noise], 0, 1.5);
      if (noise > 1e-5 || v.gain[6] > 1e-5) { this.renderNoise(v, len); this.add(v, 6, this.sL, this.sR, noise, 0, p[I.noiseRoute] | 0, len); }

      const e2 = v.lev[1], key = v.pitch - 60;
      const cut = (f, dst) => p[f + 1] * Math.pow(2, clamp(p[f + 4] * key / 12 + p[f + 5] * e2 + m[dst] * 8, -14, 14));
      const t1 = p[I.f1Type] | 0, t2 = p[I.f2Type] | 0, par = p[I.filtPar] | 0;
      v.cutNow = cut(I.f1Type, D.cut1);
      if (par) for (let i = 0; i < len; i++) { yL[i] += xL[i]; yR[i] += xR[i]; }
      this.filter(v.f1, t1, xL, xR, len, v.cutNow, clamp(p[I.f1Res] + m[D.res1], 0, 1), clamp(p[I.f1Drive] + m[D.drv1], 0, 1));
      if (!par) for (let i = 0; i < len; i++) { yL[i] += xL[i]; yR[i] += xR[i]; }
      this.filter(v.f2, t2, yL, yR, len, cut(I.f2Type, D.cut2), clamp(p[I.f2Res] + m[D.res2], 0, 1), p[I.f2Drive]);
      if (par) for (let i = 0; i < len; i++) { yL[i] = (yL[i] + xL[i]) * 0.7; yR[i] = (yR[i] + xR[i]) * 0.7; }

      let kill = 1;
      if (v.kill) { kill = Math.max(0, v.kill - len) / v.kill; }
      const velo = Math.pow(clamp(v.vel, 0, 1), Math.pow(2, -p[I.velCurve] * 2)), amp = v.lev[0] * (1 - p[I.velAmt] + p[I.velAmt] * velo) * clamp(1 + m[D.vol], 0, 2) * 0.5;
      const pan = clamp(v.velPan + m[D.pan], -1, 1), g = v.gain;
      const hold = v.kill ? (v.killGain = (v.killGain ?? 1) * kill) : (v.killGain = 1), aL = amp * Math.sqrt(1 - pan) * hold, aR = amp * Math.sqrt(1 + pan) * hold;
      let a = g[8], b = g[9];
      const da = (aL - a) / len, db = (aR - b) / len;
      for (let i = 0; i < len; i++) { a += da; b += db; outL[i] += (yL[i] + zL[i]) * a; outR[i] += (yR[i] + zR[i]) * b; }
      g[8] = aL; g[9] = aR; v.fresh = false;
      if (v.kill) { v.kill = Math.max(0, v.kill - len); if (!v.kill) v.active = false; }
      if (v.stage[0] === 0) v.active = false;
    }

    renderNoise(v, len) {
      const type = this.v[I.noiseType] | 0, L = this.sL, R = this.sR, z = v.nz;
      if (type === 3) { // sample & hold: a new level so many times a second
        const inc = this.v[I.noiseRate] / this.sr;
        for (let i = 0; i < len; i++) { z[0] += inc; if (z[0] >= 1) { z[0] -= Math.floor(z[0]); z[1] = v.next(); z[2] = v.next(); } L[i] = z[1] * 0.5; R[i] = z[2] * 0.5; }
      } else if (type === 2) { // vinyl: soft hiss and the odd crackle
        for (let i = 0; i < len; i++) {
          const h = v.next(), c = v.next(); z[0] += (h - z[0]) * 0.2;
          if (c > 0.9994) z[1] = v.next() * 1.8; else if (c < -0.9996) z[2] = v.next() * 1.8;
          L[i] = z[0] * 0.12 + z[1]; R[i] = z[0] * 0.12 + z[2]; z[1] *= -0.72; z[2] *= -0.72;
        }
      } else if (type === 1) { // pink, Paul Kellet's three-pole version
        for (let i = 0; i < len; i++) for (let c = 0; c < 2; c++) {
          const w = v.next(), k = c * 3; z[k] = 0.99765 * z[k] + w * 0.099046; z[k + 1] = 0.963 * z[k + 1] + w * 0.2965164; z[k + 2] = 0.57 * z[k + 2] + w * 1.0526913;
          (c ? R : L)[i] = (z[k] + z[k + 1] + z[k + 2] + w * 0.1848) * 0.22;
        }
      } else for (let i = 0; i < len; i++) { L[i] = v.next() * 0.5; R[i] = v.next() * 0.5; }
    }

    effects(L, R, at, len) {
      const p = this.v, m = this.fxMod, glide = (now, to) => now + (to - now) * 0.1;
      // drive: tanh with its antiderivative, so the added harmonics do not fold back; then a tilt
      const drv = p[I.fxDrive] ? clamp(p[I.drive] + m[D.drive], 0, 1) : 0;
      this.driveNow = drv < 1e-4 && this.driveNow < 1e-4 ? 0 : glide(this.driveNow, drv);
      if (this.driveNow > 0) {
        const pre = 1 + this.driveNow * this.driveNow * 24, wet = Math.min(1, this.driveNow * 8), post = 1 / Math.pow(pre, 0.62);
        for (let c = 0; c < 2; c++) {
          const X = c ? R : L; let last = this.dr[c];
          for (let i = at; i < at + len; i++) {
            const x = X[i] * pre, d = x - last;
            const y = Math.abs(d) < 1e-4 ? Math.tanh((x + last) * 0.5) : (Math.log(Math.cosh(clamp(x, -300, 300))) - Math.log(Math.cosh(clamp(last, -300, 300)))) / d;
            last = x; X[i] += (y * post * 1.1 - X[i]) * wet;
          }
          this.dr[c] = last;
        }
      }
      const tilt = p[I.fxDrive] ? p[I.tone] : 0;
      if (Math.abs(tilt) > 0.005) {
        const k = 1 - Math.exp((-TAU * 900) / this.sr), lo = Math.pow(10, (-tilt * 9) / 20), hi = Math.pow(10, (tilt * 9) / 20);
        for (let c = 0; c < 2; c++) { const X = c ? R : L; let z = this.toneZ[c]; for (let i = at; i < at + len; i++) { z += (X[i] - z) * k; X[i] = z * lo + (X[i] - z) * hi; } this.toneZ[c] = z; }
      }
      const cm = p[I.fxChorus] ? clamp(p[I.chMix] + m[D.chorus], 0, 1) : 0;
      this.cMixNow = glide(this.cMixNow, cm);
      const cL = this.cho[0], cR = this.cho[1], ms = this.sr / 1000;
      if (this.cMixNow > 1e-4 || cm > 0) {
        const inc = p[I.chRate] / this.sr, dep = p[I.chDepth] * 5 * ms, base = 7 * ms + dep * 0.2, wet = this.cMixNow * 0.75, dry = 1 - this.cMixNow * 0.35;
        for (let i = at; i < at + len; i++) {
          const w = this.cW; cL[w] = L[i]; cR[w] = R[i];
          this.cPh += inc; if (this.cPh >= 1) this.cPh -= 1;
          const s1 = Math.sin(TAU * this.cPh), s2 = Math.sin(TAU * this.cPh + 2.1);
          let q = w - base - dep * (0.5 + 0.5 * s1) + 4096, j = q | 0; const a = cL[j & 4095] + (cL[(j + 1) & 4095] - cL[j & 4095]) * (q - j);
          q = w - base * 1.31 - dep * (0.5 - 0.5 * s2) + 4096; j = q | 0; const b = cR[j & 4095] + (cR[(j + 1) & 4095] - cR[j & 4095]) * (q - j);
          L[i] = L[i] * dry + (a - b * 0.25) * wet; R[i] = R[i] * dry + (b - a * 0.25) * wet;
          this.cW = (w + 1) & 4095;
        }
      } else for (let i = at; i < at + len; i++) { cL[this.cW] = L[i]; cR[this.cW] = R[i]; this.cW = (this.cW + 1) & 4095; }
      const dm = p[I.fxDelay] ? clamp(p[I.dMix] + m[D.delay], 0, 1) : 0;
      this.dMixNow = glide(this.dMixNow, dm);
      if (p[I.fxDelay] || this.dMixNow > 1e-4) {
        const want = Math.min(this.dMask - 8, ((SYNC_BEATS[p[I.dSync] | 0] || 0.75) * 60 / this.bpm) * this.sr);
        if (!this.dTime) this.dTime = want;
        const bL = this.dly[0], bR = this.dly[1], mask = this.dMask, fb = p[I.dFb], ping = p[I.dPing], size = mask + 1, wet = this.dMixNow;
        for (let i = at; i < at + len; i++) {
          this.dTime += (want - this.dTime) * 0.0003;
          const w = this.dW, q = w - this.dTime + size, j = Math.floor(q), fr = q - j, a = j & mask, b = (j + 1) & mask;
          this.dLp[0] += (bL[a] + (bL[b] - bL[a]) * fr - this.dLp[0]) * 0.45; this.dLp[1] += (bR[a] + (bR[b] - bR[a]) * fr - this.dLp[1]) * 0.45;
          const eL = this.dLp[0], eR = this.dLp[1];
          if (ping) { bL[w] = (L[i] + R[i]) * 0.6 + eR * fb; bR[w] = eL * fb; } else { bL[w] = L[i] + eL * fb; bR[w] = R[i] + eR * fb; }
          L[i] += eL * wet; R[i] += eR * wet; this.dW = (w + 1) & mask;
        }
      }
      const rm = p[I.fxReverb] ? clamp(p[I.rMix] + m[D.reverb], 0, 1) : 0;
      this.rMixNow = glide(this.rMixNow, rm);
      if (p[I.fxReverb] || this.rMixNow > 1e-4) this.plate(L, R, at, len, this.rMixNow);
      const g = Math.pow(10, p[I.gain] / 20);
      if (this.gainNow < 0) this.gainNow = g;
      const dg = (g - this.gainNow) / len;
      for (let i = at; i < at + len; i++) { this.gainNow += dg; L[i] *= this.gainNow; R[i] *= this.gainNow; }
      this.gainNow = g;
    }

    /** Plate: four smearing all-passes into eight cross-fed lines, highs dying first. */
    plate(L, R, at, len, mix) {
      const p = this.v, size = 0.45 + p[I.rSize] * 0.55, t60 = 0.5 + p[I.rSize] * p[I.rSize] * 4, damp = 0.25 + (1 - p[I.rDamp]) * 0.7;
      const { rBuf, rLp, rOut, apBuf, apW, lines } = this;
      this.rFb ??= new Float64Array(8); this.rLen ??= new Float64Array(8);
      this.rPh += (len * 0.7) / this.sr; if (this.rPh > 1) this.rPh -= 1;
      const wob = Math.sin(TAU * this.rPh) * 6;
      for (let k = 0; k < 8; k++) { const n = lines[k] * size + (k === 2 ? wob : k === 5 ? -wob : 0); this.rLen[k] = n; this.rFb[k] = Math.pow(10, (-3 * n) / (this.sr * t60)); }
      const wet = mix * 0.6, dry = 1 - mix * 0.45;
      for (let i = at; i < at + len; i++) {
        let x = (L[i] + R[i]) * 0.5;
        const side = (L[i] - R[i]) * 0.35;
        for (let a = 0; a < 4; a++) { const b = apBuf[a], w = apW[a], d = b[w], y = d - 0.65 * x; b[w] = x + 0.65 * y; x = y; apW[a] = w + 1 === b.length ? 0 : w + 1; }
        let sum = 0;
        for (let k = 0; k < 8; k++) {
          const b = rBuf[k], mask = b.length - 1, q = this.rW - this.rLen[k] + b.length * 4, j = q | 0, fr = q - j, s = b[j & mask] + (b[(j + 1) & mask] - b[j & mask]) * fr;
          rLp[k] += (s - rLp[k]) * damp; rOut[k] = rLp[k] * this.rFb[k]; sum += rOut[k];
        }
        sum *= 0.25;
        for (let k = 0; k < 8; k++) rBuf[k][this.rW & (rBuf[k].length - 1)] = rOut[k] - sum + x * 0.5 + (k & 1 ? -side : side);
        this.rW = (this.rW + 1) & 0xffffff;
        L[i] = L[i] * dry + (rOut[0] - rOut[2] + rOut[4] + rOut[6]) * wet; R[i] = R[i] * dry + (rOut[1] - rOut[3] + rOut[5] + rOut[7]) * wet;
      }
    }

    /** Fill n samples starting at the absolute frame `frame`. Returns false when it stayed asleep (output is silence). */
    render(L, R, n, frame = this.frame) {
      this.frame = frame;
      const q = this.queue;
      if (this.asleep && (this.head >= q.length || q[this.head].frame >= frame + n)) { this.frame = frame + n; return false; }
      for (let i = 0; i < n; i++) { L[i] = 0; R[i] = 0; }
      if (!this.offline) for (const t of [this.v[I.aTable], this.v[I.bTable]]) { const w = getTable(t, false); if (!w.ready) { w.buildFrame(); break; } }
      let pos = 0;
      while (pos < n) {
        while (this.head < q.length && q[this.head].frame <= frame + pos) { const e = q[this.head++]; this.handle(e); if (this.head === q.length) { q.length = 0; this.head = 0; } else if (this.head > 512) { q.splice(0, this.head); this.head = 0; } }
        let len = Math.min(n - pos, GRID - ((frame + pos) % GRID));
        if (this.head < q.length) len = Math.min(len, q[this.head].frame - frame - pos);
        this.stepShared(len / this.sr);
        const cL = (this.cL ??= new Float64Array(GRID)), cR = (this.cR ??= new Float64Array(GRID));
        cL.fill(0); cR.fill(0);
        let playing = false;
        for (let i = 0; i < this.voices.length; i++) { const v = this.voices[i]; if (v.active) { this.renderVoice(v, len, cL, cR); playing = true; } }
        this.effects(cL, cR, 0, len);
        let peak = 0;
        for (let i = 0; i < len; i++) { const a = cL[i], b = cR[i]; L[pos + i] = a; R[pos + i] = b; peak = Math.max(peak, Math.abs(a), Math.abs(b)); }
        if (!(peak < 1e4)) { this.heal(); for (let i = 0; i < n; i++) { L[i] = 0; R[i] = 0; } this.frame = frame + n; return true; }
        // asleep once nothing has been heard for longer than an echo can wait
        this.quiet = playing || peak > 1e-6 ? 0 : this.quiet + len;
        if (this.quiet > this.sr * 0.3 + (this.v[I.fxDelay] ? this.dTime * 2 : 0) && !this.asleep) this.sleep();
        pos += len;
      }
      this.frame = frame + n;
      return true;
    }
    sleep() { this.asleep = true; this.clearTails(); }
    clearTails() {
      for (const b of [...this.dly, ...this.cho, ...this.rBuf, ...this.apBuf]) b.fill(0);
      this.rLp.fill(0); this.dLp[0] = this.dLp[1] = 0; this.dr.fill(0); this.toneZ.fill(0); this.dTime = 0;
      this.fxMod.fill(0); this.v.set(this.goal); this.moving = false; this.gainNow = -1;
      this.cMixNow = this.v[I.chMix]; this.dMixNow = this.v[I.dMix]; this.rMixNow = this.v[I.rMix]; this.driveNow = this.v[I.fxDrive] ? this.v[I.drive] : 0;
    }
    /** Last resort: never let a bad number reach the speakers or stay in a filter. */
    heal() { for (const v of this.voices) { v.active = false; v.f1.reset(); v.f2.reset(); } this.clearTails(); this.asleep = true; }

    /** What the panel draws: the newest note's moving parts. */
    snapshot() {
      const v = this.newest && this.newest.active ? this.newest : null;
      return { on: !!v, posA: v ? v.pos[0] : this.v[I.aPos], posB: v ? v.pos[1] : this.v[I.bPos], cut: v ? v.cutNow : this.v[I.f1Cut], env: v ? [...v.lev] : [0, 0, 0], lfo: v ? [...v.lval] : [0, 0, 0], lph: v ? [...v.lph] : [0, 0, 0], voices: this.voices.reduce((c, x) => c + (x.active ? 1 : 0), 0) };
    }
  }

  globalThis.PFForge = { KEYS, STEPPED, SOURCES, DESTS, SYNC_NAMES, SYNC_BEATS, TABLES, FRAMES, SIZE, LEVELS, HMAX, GRID, POLY, frameSpectrum, fft, getTable, envShape, ForgeEngine };

  // ───────────────────────────── the worklet itself ─────────────────────────────
  if (typeof registerProcessor === "function") {
    registerProcessor("pf-forge", class extends AudioWorkletProcessor {
      constructor(options) {
        super();
        const o = options.processorOptions ?? {};
        this.engine = new ForgeEngine(sampleRate, o); this.alive = true; this.watch = 0;
        for (const e of o.events ?? []) this.engine.push(e);
        this.port.onmessage = ({ data }) => {
          const e = this.engine;
          if (data.events) for (const ev of data.events) e.push(ev);
          if (data.set) e.setParams(data.set);
          if (data.bpm) e.bpm = data.bpm;
          if (data.releaseAll) e.releaseAll();
          if (data.watch !== undefined) this.watch = data.watch ? currentFrame + 1 : 0;
          if (data.dispose) this.alive = false;
          if (data.ack !== undefined) this.port.postMessage({ ack: data.ack });
        };
      }
      process(_inputs, outputs) {
        const out = outputs[0];
        this.engine.render(out[0], out[1] ?? out[0], out[0].length, currentFrame);
        if (this.watch && currentFrame >= this.watch) { this.watch = currentFrame + sampleRate / 30; this.port.postMessage({ now: this.engine.snapshot() }); }
        return this.alive;
      }
    });
  }
})();
