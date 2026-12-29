/**
 * MP3 encoder (MPEG-1 Layer III, 44.1 and 48 kHz, constant bitrate, mono or joint stereo), written
 * from the ISO/IEC 11172-3 specification for PulseForge.
 *
 * How it decides: every band of the spectrum gets a "how much noise will the music hide here" level
 * (Masking). One number, `ease`, then moves every band's noise up or down together until the frame
 * fits its bits, so whatever has to give, gives evenly. Drum hits switch to short blocks so noise
 * can't be heard before the hit, and quiet passages save bits for busy ones (the reservoir).
 */
import { BitWriter } from "./bit-writer";
import { concatBytes, id3v23, type AudioTags } from "./audio-tags";
import { BANDS_LONG, BANDS_SHORT, BITRATES, HUFFMAN, LINBITS, PRETAB, QUAD_CODES, QUAD_LENGTHS, SLEN1, SLEN2, WINDOW } from "./mp3-tables";

const GR = 576; // samples in a granule; a frame is two
const LEAD = 576; // silence in front, so the first hit isn't in the encoder's warm-up
const DECODER_DELAY = 529;
const FILTER_DELAY = 1057; // analysis + synthesis, samples

// ---------- time to frequency ----------

const ANALYSIS = new Float64Array(512);
for (let i = 0; i <= 256; i++) {
  ANALYSIS[i] = WINDOW[i]! / 65536 / 32;
  if (i & 63) ANALYSIS[512 - i] = -ANALYSIS[i]!; else if (i) ANALYSIS[512 - i] = ANALYSIS[i]!;
}
// cos((2i+1)(k-16)pi/64) is even around k = 16 and odd around 48, so 64 inputs fold to 32
const DCT = new Float64Array(32 * 32);
for (let i = 0; i < 32; i++) for (let k = 0; k < 32; k++) DCT[i * 32 + k] = Math.cos(((2 * i + 1) * k * Math.PI) / 64);

const CS = new Float64Array(8), CA = new Float64Array(8);
[-0.6, -0.535, -0.33, -0.185, -0.095, -0.041, -0.0142, -0.0037].forEach((c, i) => { CS[i] = 1 / Math.sqrt(1 + c * c); CA[i] = c / Math.sqrt(1 + c * c); });

/** 0 long, 1 long-to-short, 2 short, 3 short-to-long */
type BlockType = 0 | 1 | 2 | 3;
const mdctTable = (n: number, window: (i: number) => number, scale: number) => {
  const t = new Float64Array((n / 2) * n);
  for (let k = 0; k < n / 2; k++) for (let i = 0; i < n; i++) t[k * n + i] = scale * window(i) * Math.cos((Math.PI / (2 * n)) * (2 * i + 1 + n / 2) * (2 * k + 1));
  return t;
};
const sin36 = (i: number) => Math.sin((Math.PI / 36) * (i + 0.5)), sin12 = (i: number) => Math.sin((Math.PI / 12) * (i + 0.5));
const LONG_MDCT = [
  mdctTable(36, sin36, 1 / 9),
  mdctTable(36, (i) => (i < 18 ? sin36(i) : i < 24 ? 1 : i < 30 ? sin12(i - 18) : 0), 1 / 9),
  new Float64Array(0),
  mdctTable(36, (i) => (i < 6 ? 0 : i < 12 ? sin12(i - 6) : i < 18 ? 1 : sin36(i)), 1 / 9),
];
const SHORT_MDCT = mdctTable(12, sin12, 1 / 3);

class Filterbank {
  private past = new Float64Array(512 + GR);
  private before = new Float64Array(GR); // last granule's subbands: [subband * 18 + slot]
  private now = new Float64Array(GR);
  private y = new Float64Array(64);
  private z = new Float64Array(32);

  /** 576 samples in, subband signals ready for transform(). */
  feed(x: Float32Array, from: number): void {
    const p = this.past, y = this.y, z = this.z, out = this.now;
    p.copyWithin(0, GR, GR + 512);
    for (let i = 0; i < GR; i++) p[512 + i] = x[from + i] ?? 0;
    for (let slot = 0; slot < 18; slot++) {
      const newest = 512 + slot * 32 + 31;
      for (let i = 0; i < 64; i++) {
        let s = 0;
        for (let j = i; j < 512; j += 64) s += ANALYSIS[j]! * p[newest - j]!;
        y[i] = s;
      }
      z[0] = y[16]!;
      for (let k = 1; k <= 16; k++) z[k] = y[16 + k]! + y[16 - k]!;
      for (let k = 17; k < 32; k++) z[k] = y[16 + k]! - y[80 - k]!;
      for (let sb = 0; sb < 32; sb++) {
        let s = 0;
        const row = sb * 32;
        for (let k = 0; k < 32; k++) s += DCT[row + k]! * z[k]!;
        out[sb * 18 + slot] = sb & slot & 1 ? -s : s;
      }
    }
  }

  /** Spectrum of the last two granules; short blocks come out in stream order (band, window, line). */
  transform(type: BlockType, out: Float64Array, shortOrder: Int32Array): void {
    const a = this.before, b = this.now;
    if (type === 2) {
      const line = new Float64Array(GR); // [window * 192 + line]
      for (let sb = 0; sb < 32; sb++) {
        for (let w = 0; w < 3; w++) for (let k = 0; k < 6; k++) {
          let s = 0;
          for (let i = 0; i < 12; i++) { const at = 6 + 6 * w + i; s += SHORT_MDCT[k * 12 + i]! * (at < 18 ? a[sb * 18 + at]! : b[sb * 18 + at - 18]!); }
          line[w * 192 + sb * 6 + k] = s;
        }
      }
      for (let i = 0; i < GR; i++) out[i] = line[shortOrder[i]!]!;
    } else {
      const t = LONG_MDCT[type]!;
      for (let sb = 0; sb < 32; sb++) {
        const o = sb * 18;
        for (let k = 0; k < 18; k++) {
          let s = 0;
          const row = k * 36;
          for (let i = 0; i < 18; i++) s += t[row + i]! * a[o + i]! + t[row + 18 + i]! * b[o + i]!;
          out[o + k] = s;
        }
      }
      for (let edge = 18; edge < GR; edge += 18) for (let i = 0; i < 8; i++) { // undo the aliasing between neighbours
        const lo = out[edge - 1 - i]!, hi = out[edge + i]!;
        out[edge - 1 - i] = lo * CS[i]! + hi * CA[i]!;
        out[edge + i] = hi * CS[i]! - lo * CA[i]!;
      }
    }
    this.now = a;
    this.before = b;
  }
}

/** Which granules hold a sudden hit, from the highs jumping up out of quiet; both channels switch together. */
function blockTypes(data: Float32Array[], granules: number): Uint8Array {
  const types = new Uint8Array(granules + 1), STEP = 96;
  for (const x of data) {
    const recent = new Float64Array(12);
    let p1 = 0, p2 = 0;
    for (let j = 0; j * STEP < x.length; j++) {
      let e = 0;
      for (let i = j * STEP; i < Math.min(x.length, (j + 1) * STEP); i++) { const v = x[i]!, d = v - 2 * p1 + p2; p2 = p1; p1 = v; e += d * d; }
      e /= STEP;
      let ref = 0;
      for (let k = 0; k < 12; k++) ref += recent[k]!;
      if (e > 1e-7 && e > (ref / 12) * 10) {
        const slot = (LEAD + j * STEP + 225) / 32, half = Math.floor(slot / 18), s = slot % 18;
        if (s < 12 && half < granules) types[half] = 2;
        if (s >= 6 && half + 1 < granules) types[half + 1] = 2;
      }
      recent[j % 12] = e;
    }
  }
  // the window shapes only fit together as long, start, short..., stop, long
  for (let g = 0; g < granules; g++) {
    if (types[g] === 2) continue;
    const before = g > 0 && types[g - 1] === 2, after = types[g + 1] === 2;
    types[g] = before && after ? 2 : after ? 1 : before ? 3 : 0;
  }
  return types;
}

// ---------- what the ear will hide ----------

const bark = (hz: number) => 13 * Math.atan(0.00076 * hz) + 3.5 * Math.atan((hz / 7500) ** 2);
/** Quietest audible tone, dB SPL (Terhardt), with full scale taken as 96. */
const hearing = (khz: number) => 3.64 * khz ** -0.8 - 6.5 * Math.exp(-0.6 * (khz - 3.3) ** 2) + 0.001 * khz ** 4;

interface Bands { count: number; edge: Int32Array; /** masking spread, [to * count + from] */ spread: Float64Array; quiet: Float64Array }

function makeBands(edges: number[], lineHz: number, quietCap: number): Bands {
  const count = edges.length - 1, spread = new Float64Array(count * count), quiet = new Float64Array(count);
  const z = edges.slice(0, count).map((e, i) => bark(((e + edges[i + 1]!) / 2) * lineHz));
  for (let to = 0; to < count; to++) for (let from = 0; from < count; from++) {
    const d = z[to]! - z[from]!;
    spread[to * count + from] = 10 ** (-(d > 0 ? 15 * d : -27 * d) / 10);
  }
  for (let b = 0; b < count; b++) {
    let low = Infinity;
    for (let i = edges[b]!; i < edges[b + 1]!; i++) low = Math.min(low, hearing(Math.max(0.03, ((i + 0.5) * lineHz) / 1000)));
    quiet[b] = 0.5 * GR * 0.5 * 10 ** ((Math.min(low, quietCap) - 96 - 4) / 10) / 9;
  }
  return { count, edge: Int32Array.from(edges), spread, quiet };
}

/** Noise each band may carry (energy in spectrum units) before it can be heard. */
class Masking {
  private smooth = new Float64Array(GR + 2);
  constructor(private bands: Bands) {}
  measure(x: Float64Array, from: number, energy: Float64Array, allowed: Float64Array): void {
    const { count, edge, spread, quiet } = this.bands, p = this.smooth, last = edge[count]!;
    // a steady tone flickers from block to block; borrowing the neighbours steadies the reading
    for (let i = 0; i < last; i++) { const v = x[from + i]!, d = (i + 1 < last ? x[from + i + 1]! : 0) - (i ? x[from + i - 1]! : 0); p[i] = 0.5 * (v * v + d * d) + 1e-20; }
    const masker = new Float64Array(count);
    for (let b = 0; b < count; b++) {
      const lo = edge[b]!, hi = edge[b + 1]!;
      let real = 0, e = 0;
      for (let i = lo; i < hi; i++) { real += x[from + i]! ** 2; e += p[i]!; }
      energy[b] = real;
      const a = Math.max(0, lo - 3), z = Math.min(last, hi + 3);
      let sum = 0, logs = 0;
      for (let i = a; i < z; i++) { sum += p[i]!; logs += Math.log(p[i]!); }
      const flat = 10 * Math.log10(Math.exp(logs / (z - a)) / (sum / (z - a)));
      const tonal = Math.max(0, Math.min(1, (-flat - 3) / 10)); // noise hides noise well, a clean tone hides little
      masker[b] = e * 10 ** (-(tonal * 18 + (1 - tonal) * 8) / 10);
    }
    for (let b = 0; b < count; b++) {
      let t = 0;
      for (let f = 0; f < count; f++) t += spread[b * count + f]! * masker[f]!;
      allowed[b] = Math.max(t, quiet[b]!);
    }
  }
}

// ---------- numbers to bits ----------

/** Bits (sign included) for a pair, one table per Huffman table: [x * 16 + y]. */
const COST: Uint8Array[] = [];
for (const [t, h] of Object.entries(HUFFMAN)) {
  const c = new Uint8Array(256);
  for (let x = 0; x < h.size; x++) for (let y = 0; y < h.size; y++) c[x * 16 + y] = h.lengths[x * h.size + y]! + (x ? 1 : 0) + (y ? 1 : 0);
  COST[Number(t)] = c;
}
const FITS: number[][] = [[], [1], [2, 3], [5, 6], [7, 8, 9], [7, 8, 9], [10, 11, 12], [10, 11, 12], ...Array.from({ length: 8 }, () => [13, 15])];

/** Cheapest table for q[from..to) and what it costs. */
function pickTable(q: Int32Array, from: number, to: number, out: { table: number; bits: number }): void {
  let max = 0;
  for (let i = from; i < to; i++) if (q[i]! > max) max = q[i]!;
  out.table = 0; out.bits = 0;
  if (!max) return;
  if (max < 16) {
    const [t1, t2, t3] = FITS[max] as [number, number?, number?];
    const c1 = COST[t1]!, c2 = COST[t2 ?? t1]!, c3 = COST[t3 ?? t1]!;
    let b1 = 0, b2 = 0, b3 = 0;
    for (let i = from; i < to; i += 2) { const at = q[i]! * 16 + q[i + 1]!; b1 += c1[at]!; b2 += c2[at]!; b3 += c3[at]!; }
    out.table = t1; out.bits = b1;
    if (t2 && b2 < out.bits) { out.table = t2; out.bits = b2; }
    if (t3 && b3 < out.bits) { out.table = t3; out.bits = b3; }
    return;
  }
  const c1 = COST[16]!, c2 = COST[24]!;
  let b1 = 0, b2 = 0, big = 0;
  for (let i = from; i < to; i += 2) {
    let x = q[i]!, y = q[i + 1]!;
    if (x > 14) { x = 15; big++; }
    if (y > 14) { y = 15; big++; }
    b1 += c1[x * 16 + y]!; b2 += c2[x * 16 + y]!;
  }
  let t1 = 0, t2 = 8;
  while (max - 15 >= 1 << LINBITS[t1]!) t1++;
  while (max - 15 >= 1 << LINBITS[t2]!) t2++;
  b1 += big * LINBITS[t1]!; b2 += big * LINBITS[t2]!;
  if (b1 <= b2) { out.table = 16 + t1; out.bits = b1; } else { out.table = 16 + t2; out.bits = b2; }
}

/** One granule of one channel, ready to write. */
interface Coded {
  type: BlockType;
  q: Int32Array;
  negative: Uint8Array;
  gain: number;
  scale: number; // 0: scale factors of 1.5 dB steps, 1: 3 dB steps
  sf: Int32Array;
  windowGain: [number, number, number];
  pretab: number;
  compress: number;
  sfBits: number;
  bigEnd: number;
  oneEnd: number;
  regions: [number, number]; // counts as stored: region0, region1
  cuts: [number, number]; // the same as line numbers
  tables: [number, number, number];
  quadTable: number;
  bits: number; // scale factors + Huffman
}

const POW43 = new Float64Array(8210);
for (let i = 0; i < POW43.length; i++) POW43[i] = i ** (4 / 3);
const BIAS = 0.38;
/** Rounds x^(3/4)/step^(3/4); gains are offset by 210 as in the stream. */
const INV34 = new Float64Array(400), STEP = new Float64Array(400);
for (let g = 0; g < 400; g++) { STEP[g] = 2 ** ((g - 60 - 210) / 4); INV34[g] = STEP[g]! ** -0.75; }
const inv34 = (g: number) => INV34[g + 60]!, stepOf = (g: number) => STEP[g + 60]!;

function noiseAt(abs: Float64Array, x34: Float64Array, from: number, to: number, g: number): number {
  const k = inv34(g), step = stepOf(g);
  let n = 0;
  for (let i = from; i < to; i++) { const d = abs[i]! - POW43[(x34[i]! * k + BIAS) | 0]! * step; n += d * d; }
  return n;
}

class Quantizer {
  private abs = new Float64Array(GR);
  private x34 = new Float64Array(GR);
  private pick = { table: 0, bits: 0 };
  private lastEase = 0;
  constructor(private long: Bands, private short: Bands, private topSlack: number) {}

  /** Best quality for at most `budget` bits. `allowed`: per band, or [band * 3 + window] for short blocks. */
  code(x: Float64Array, type: BlockType, allowed: Float64Array, budget: number): Coded {
    const { abs, x34 } = this, isShort = type === 2;
    const bands = isShort ? this.short.count * 3 : this.long.count;
    const edge = new Int32Array(bands + 1);
    if (isShort) for (let b = 0, at = 0; b < bands; b++) { const s = Math.floor(b / 3); at += this.short.edge[s + 1]! - this.short.edge[s]!; edge[b + 1] = at; }
    else edge.set(this.long.edge);
    const c: Coded = {
      type, q: new Int32Array(GR), negative: new Uint8Array(GR), gain: 210, scale: 0, sf: new Int32Array(bands), windowGain: [0, 0, 0], pretab: 0,
      compress: 0, sfBits: 0, bigEnd: 0, oneEnd: 0, regions: [0, 0], cuts: [0, 0], tables: [0, 0, 0], quadTable: 0, bits: 0,
    };
    let loudest = 0;
    for (let i = 0; i < GR; i++) { const v = x[i]!, a = v < 0 ? -v : v; abs[i] = a; x34[i] = Math.sqrt(a * Math.sqrt(a)); c.negative[i] = v < 0 ? 1 : 0; if (a > loudest) loudest = a; }
    if (loudest < 1e-9) return c;

    // per band: the coarsest step whose noise stays hidden, and the step where the band disappears
    const want = new Int32Array(bands), gone = new Int32Array(bands);
    const floor = Math.ceil(214 + 4 * Math.log2(loudest / POW43[8190]!)); // values above 8191 can't be stored
    for (let b = 0; b < bands; b++) {
      const lo = edge[b]!, hi = edge[b + 1]!;
      let max = 0, roots = 0;
      for (let i = lo; i < hi; i++) { if (abs[i]! > max) max = abs[i]!; roots += Math.sqrt(abs[i]!); }
      gone[b] = max > 1e-12 ? Math.max(floor, Math.ceil(210 + 4 * Math.log2(max / 0.499))) : -1000;
      if (max <= 1e-12) { want[b] = -1000; continue; }
      const limit = allowed[b]!;
      let g = Math.max(floor, Math.min(gone[b]!, Math.round(210 + (8 / 3) * Math.log2(limit / (0.148 * roots)))));
      if (noiseAt(abs, x34, lo, hi, g) > limit) { for (let n = 0; n < 12 && g > floor; n++) if (noiseAt(abs, x34, lo, hi, --g) <= limit) break; }
      else for (let n = 0; n < 12 && g < gone[b]! && noiseAt(abs, x34, lo, hi, g + 1) <= limit; n++) g++;
      want[b] = g;
    }

    const fits = (ease: number, finer = 0, care: 0 | 1 | 2 = 0) => { this.shape(c, want, gone, edge, ease, floor, finer); return this.count(c, edge, care) <= budget; };
    let ease = this.lastEase;
    if (fits(ease)) {
      let jump = 1;
      while (ease > -120 && fits(ease - jump)) { ease -= jump; jump *= 2; }
      while (jump > 1) { jump >>= 1; if (fits(ease - jump)) ease -= jump; }
    } else {
      let jump = 1;
      ease += jump;
      while (!fits(ease)) { jump *= 2; ease += jump; }
      while (jump > 1) { jump >>= 1; if (fits(ease - jump)) ease -= jump; }
    }
    this.lastEase = Math.max(-60, Math.min(80, ease));
    // that search guessed how to split the Huffman regions; a proper split leaves bits over: spend them, low bands first
    while (ease > -120 && fits(ease - 1, 0, 1)) ease--;
    let finer = 0;
    for (let jump = 16; jump; jump >>= 1) if (finer + jump < bands && fits(ease, finer + jump, 1)) finer += jump;
    fits(ease, finer, 2);
    return c;
  }

  /** Turn wanted steps into the stream's global gain, window gains and scale factors, then quantize. */
  private shape(c: Coded, want: Int32Array, gone: Int32Array, edge: Int32Array, ease: number, floor: number, finer: number): void {
    const { x34 } = this, q = c.q, isShort = c.type === 2, bands = want.length, group = isShort ? 3 : 1, tail = bands - group;
    const w = new Int32Array(bands);
    let top = -1000;
    for (let b = 0; b < bands; b++) { w[b] = gone[b]! < 0 ? -1000 : Math.max(floor, Math.min(gone[b]!, want[b]! + ease - (b < finer ? 1 : 0))); if (w[b]! > top) top = w[b]!; }
    const per = [-1000, -1000, -1000];
    if (isShort) for (let b = 0; b < bands; b++) per[b % 3] = Math.max(per[b % 3]!, w[b]!);
    const limit = (b: number) => (b >= tail ? 0 : Math.floor(b / group) < (isShort ? 6 : 11) ? 15 : 7);
    let gain = top;
    for (;;) {
      c.windowGain = isShort ? (per.map((p) => (p < 0 ? 0 : Math.max(0, Math.min(7, (gain - p) >> 3)))) as [number, number, number]) : [0, 0, 0];
      const under = (b: number) => (w[b]! >= gone[b]! || w[b]! < 0 ? 0 : gain - 8 * c.windowGain[b % 3 as 0 | 1 | 2]! * (isShort ? 1 : 0) - w[b]!);
      c.scale = 0;
      let short = 0;
      for (let b = 0; b < tail; b++) if (under(b) > 2 * limit(b)) c.scale = 1;
      for (let b = 0; b < tail; b++) short = Math.max(short, under(b) - 4 * limit(b));
      for (let b = tail; b < bands; b++) short = Math.max(short, under(b) - this.topSlack); // the top band has no scale factor of its own
      if (short > 0 && gain > floor) { gain = Math.max(floor, gain - short); continue; }
      const unit = c.scale ? 4 : 2;
      for (let b = 0; b < bands; b++) c.sf[b] = b < tail ? Math.max(0, Math.min(limit(b), Math.floor(under(b) / unit))) : 0;
      break;
    }
    c.gain = gain;
    c.pretab = 0;
    if (!isShort && PRETAB.every((p, b) => c.sf[b]! >= p || w[b]! < 0)) { c.pretab = 1; for (let b = 0; b < 21; b++) c.sf[b] = Math.max(0, c.sf[b]! - PRETAB[b]!); }
    for (let b = 0; b < bands; b++) {
      const g = gain - (isShort ? 8 * c.windowGain[b % 3 as 0 | 1 | 2]! : 0) - (c.scale ? 4 : 2) * (c.sf[b]! + (c.pretab ? PRETAB[b] ?? 0 : 0)), k = inv34(g);
      for (let i = edge[b]!, to = edge[b + 1]!; i < to; i++) q[i] = (x34[i]! * k + BIAS) | 0;
    }
  }

  /** Bits this granule takes; `care` is how hard to look for the best Huffman split. */
  private count(c: Coded, edge: Int32Array, care: 0 | 1 | 2): number {
    const { q, sf } = c, isShort = c.type === 2, split = isShort ? 18 : 11, last = isShort ? 36 : 21;
    let m1 = 0, m2 = 0;
    for (let b = 0; b < split; b++) if (sf[b]! > m1) m1 = sf[b]!;
    for (let b = split; b < last; b++) if (sf[b]! > m2) m2 = sf[b]!;
    c.sfBits = Infinity;
    for (let i = 0; i < 16; i++) {
      const bits = split * SLEN1[i]! + (last - split) * SLEN2[i]!;
      if (m1 < 1 << SLEN1[i]! && m2 < 1 << SLEN2[i]! && bits < c.sfBits) { c.compress = i; c.sfBits = bits; }
    }
    let end = GR;
    while (end > 0 && !q[end - 1] && !q[end - 2]) end -= 2;
    let one = end, quadA = 0, quadB = 0;
    // from the top down: groups of four small values
    let fours = 0;
    while (one >= 4 && q[one - 1]! < 2 && q[one - 2]! < 2 && q[one - 3]! < 2 && q[one - 4]! < 2) {
      const at = q[one - 4]! * 8 + q[one - 3]! * 4 + q[one - 2]! * 2 + q[one - 1]!, signs = q[one - 1]! + q[one - 2]! + q[one - 3]! + q[one - 4]!;
      quadA += QUAD_LENGTHS[at]! + signs; quadB += 4 + signs;
      one -= 4; fours++;
    }
    c.oneEnd = one + fours * 4;
    c.bigEnd = one;
    c.quadTable = quadB < quadA ? 1 : 0;
    let bits = c.sfBits + Math.min(quadA, quadB);
    const pick = this.pick;
    if (c.type !== 0) { // fixed regions for anything but plain long blocks
      const cut = Math.min(36, one);
      c.cuts = [cut, one];
      c.regions = [isShort ? 8 : 7, 36];
      pickTable(q, 0, cut, pick); const t0 = pick.table; bits += pick.bits;
      pickTable(q, cut, one, pick); bits += pick.bits;
      c.tables = [t0, pick.table, 0];
      return (c.bits = bits);
    }
    let top = 0;
    while (edge[top]! < one) top++; // the first band edge at or past the end
    const at = (b: number) => Math.min(one, edge[Math.min(b, 22)]!);
    let best = Infinity;
    const firsts = new Map<number, [number, number]>(), lasts = new Map<number, [number, number]>(); // [table, bits] by band
    const once = (seen: typeof firsts, band: number, from: number, to: number) => {
      let hit = seen.get(band);
      if (!hit) { pickTable(q, from, to, pick); seen.set(band, (hit = [pick.table, pick.bits])); }
      return hit;
    };
    const attempt = (r0: number, r1: number) => {
      const a = at(r0 + 1), b = at(r0 + r1 + 2);
      const head = once(firsts, r0, 0, a);
      if (head[1] >= best) return;
      const tail = once(lasts, r0 + r1, b, one);
      if (head[1] + tail[1] >= best) return;
      pickTable(q, a, b, pick);
      const sum = head[1] + tail[1] + pick.bits;
      if (sum < best) { best = sum; c.regions = [r0, r1]; c.cuts = [a, b]; c.tables = [head[0], pick.table, tail[0]]; }
    };
    const r0 = Math.max(0, Math.min(15, Math.round(top / 3) - 1)), r1 = Math.max(0, Math.min(7, Math.round((top * 2) / 3) - r0 - 2));
    attempt(r0, r1);
    const reach = [0, 1, 4][care]!;
    if (care) for (let i = Math.max(0, r0 - reach); i <= Math.min(15, r0 + reach); i++) for (let j = Math.max(0, r1 - reach); j <= Math.min(7, r1 + reach); j++) if (i + j + 2 <= 22) attempt(i, j);
    return (c.bits = bits + best);
  }
}

const GROUPS = [0, 6, 11, 16, 21];

function writeCoded(b: BitWriter, c: Coded, shared: boolean[]): void {
  const isShort = c.type === 2, l1 = SLEN1[c.compress]!, l2 = SLEN2[c.compress]!;
  if (isShort) for (let i = 0; i < 36; i++) b.put(c.sf[i]!, i < 18 ? l1 : l2);
  else for (let g = 0; g < 4; g++) if (!shared[g]) for (let i = GROUPS[g]!; i < GROUPS[g + 1]!; i++) b.put(c.sf[i]!, i < 11 ? l1 : l2);
  const { q, negative } = c;
  for (let r = 0; r < 3; r++) {
    const from = r ? c.cuts[r - 1]! : 0, to = r < 2 ? c.cuts[r]! : c.bigEnd, t = c.tables[r]!;
    if (!t) continue;
    const h = HUFFMAN[t < 16 ? t : t < 24 ? 16 : 24]!, lin = t < 16 ? 0 : LINBITS[t - 16]!;
    for (let i = from; i < to; i += 2) {
      const x = q[i]!, y = q[i + 1]!, at = (lin ? Math.min(x, 15) : x) * h.size + (lin ? Math.min(y, 15) : y);
      b.put(h.codes[at]!, h.lengths[at]!);
      if (lin && x > 14) b.put(x - 15, lin);
      if (x) b.put(negative[i]!, 1);
      if (lin && y > 14) b.put(y - 15, lin);
      if (y) b.put(negative[i + 1]!, 1);
    }
  }
  for (let i = c.bigEnd; i < c.oneEnd; i += 4) {
    const at = q[i]! * 8 + q[i + 1]! * 4 + q[i + 2]! * 2 + q[i + 3]!;
    b.put(c.quadTable ? 15 - at : QUAD_CODES[at]!, c.quadTable ? 4 : QUAD_LENGTHS[at]!);
    for (let k = i; k < i + 4; k++) if (q[k]) b.put(negative[k]!, 1);
  }
}

// ---------- the file ----------

export interface Mp3Options {
  sampleRate: number;
  /** kbit/s, 64 to 320 */
  bitrate: number;
  jointStereo?: boolean;
  tags?: AudioTags;
  onProgress?: (done: number) => void;
}

/** Highest frequency worth spending bits on, Hz. */
const lowpass = (kbpsPerChannel: number) => (kbpsPerChannel >= 160 ? 20300 : kbpsPerChannel >= 128 ? 19800 : kbpsPerChannel >= 96 ? 18800 : kbpsPerChannel >= 80 ? 17500 : kbpsPerChannel >= 64 ? 16300 : 15000);

/** `data`: float samples, 1 or 2 channels. */
export function encodeMp3(data: Float32Array[], opts: Mp3Options): Uint8Array {
  const { sampleRate, bitrate } = opts, channels = data.length, length = data[0]?.length ?? 0;
  const rateIndex = { 44100: 0, 48000: 1 }[sampleRate], bitrateIndex = BITRATES.indexOf(bitrate) + 1;
  if (rateIndex === undefined) throw new Error("MP3 export works at 44.1 or 48 kHz");
  if (!bitrateIndex) throw new Error(`MP3 can't be made at ${bitrate} kbit/s`);
  if (channels < 1 || channels > 2) throw new Error("MP3 export needs mono or stereo audio");

  const perChannel = bitrate / channels, lineHz = sampleRate / 2 / GR;
  const cap = perChannel >= 128 ? 25 : perChannel >= 96 ? 40 : 60; // with bits to spare, keep the air at the very top
  const long = makeBands(BANDS_LONG[sampleRate]!, lineHz, cap), short = makeBands(BANDS_SHORT[sampleRate]!, lineHz * 3, cap);
  for (let i = 0; i < short.count; i++) short.quiet[i]! /= 3;
  const shortOrder = new Int32Array(GR);
  for (let b = 0, at = 0; b < 13; b++) for (let w = 0; w < 3; w++) for (let i = short.edge[b]!; i < short.edge[b + 1]!; i++) shortOrder[at++] = w * 192 + i;
  const cutLong = Math.round(lowpass(perChannel) / lineHz), cutShort = Math.round(cutLong / 3);

  const samples = LEAD + FILTER_DELAY + length, frames = Math.ceil(samples / 1152), granules = frames * 2;
  const padded = data.map((x) => { const y = new Float32Array(frames * 1152); for (let i = 0; i < length; i++) { const v = x[i]!; y[LEAD + i] = v === v ? v : 0; } return y; });
  const types = blockTypes(data, granules);
  const banks = padded.map(() => new Filterbank()), maskLong = new Masking(long), maskShort = new Masking(short);
  const slack = perChannel >= 160 ? 2 : perChannel >= 128 ? 5 : perChannel >= 96 ? 9 : 100;
  const quant = padded.map(() => new Quantizer(long, short, slack));
  const previous = Array.from({ length: 4 }, () => new Float64Array(22).fill(Infinity)); // L R M S

  const main = new BitWriter(), side = channels === 2 ? 32 : 17, heads: Uint8Array[] = [], bodies: number[] = [];
  let slots = 0, padAcc = 0, reservoir = 0, usualDemand = 0; // slots: main-data bytes offered by the frames so far
  const frameBase = Math.floor((144000 * bitrate) / sampleRate), remainder = (144000 * bitrate) % sampleRate;
  const reservoirMax = Math.max(0, Math.min(511, 1440 - frameBase)) * 8;

  for (let f = 0; f < frames; f++) {
    padAcc += remainder;
    const pad = padAcc >= sampleRate ? 1 : 0;
    if (pad) padAcc -= sampleRate;
    const room = frameBase + pad - 4 - side, start = main.len, backPointer = slots - start;

    // analyse both granules, and decide whether sum-and-difference says the same in fewer bits
    const spectra: Float64Array[][] = [], allowed: Float64Array[][] = [], demand: number[][] = [];
    let plain = 0, summed = 0;
    for (let g = 0; g < 2; g++) {
      const type = types[f * 2 + g] as BlockType, isShort = type === 2;
      const xs = banks.map((bank, c) => {
        bank.feed(padded[c]!, (f * 2 + g) * GR);
        const x = new Float64Array(GR);
        bank.transform(type, x, shortOrder);
        if (!isShort) for (let i = cutLong; i < GR; i++) x[i]! *= i < cutLong + 6 ? 1 - (i - cutLong) / 6 : 0;
        else for (let i = 0; i < GR; i++) if (shortOrder[i]! % 192 >= cutShort) x[i] = 0;
        return x;
      });
      if (channels === 2) {
        const [l, r] = xs as [Float64Array, Float64Array];
        xs.push(l.map((v, i) => (v + r[i]!) * Math.SQRT1_2), l.map((v, i) => (v - r[i]!) * Math.SQRT1_2));
      }
      const levels = xs.map((x, c) => {
        const bands = isShort ? 39 : 22, energy = new Float64Array(bands), limit = new Float64Array(bands);
        if (isShort) {
          const line = new Float64Array(GR), e = new Float64Array(13), a = new Float64Array(13);
          for (let i = 0; i < GR; i++) line[shortOrder[i]!] = x[i]!;
          for (let w = 0; w < 3; w++) { maskShort.measure(line, w * 192, e, a); for (let b = 0; b < 13; b++) { energy[b * 3 + w] = e[b]!; limit[b * 3 + w] = a[b]!; } }
          previous[c]!.fill(Infinity);
        } else {
          maskLong.measure(x, 0, energy, limit);
          const prev = previous[c]!;
          for (let b = 0; b < 22; b++) { const now = limit[b]!; limit[b] = Math.max(long.quiet[b]!, Math.min(now, prev[b]! * 2)); prev[b] = now; } // don't let a new sound excuse noise that starts before it
        }
        return { energy, limit };
      });
      const need = (c: number, limit: Float64Array) => {
        let bits = 0;
        const e = levels[c]!.energy;
        for (let b = 0; b < e.length; b++) {
          const lines = isShort ? short.edge[Math.floor(b / 3) + 1]! - short.edge[Math.floor(b / 3)]! : long.edge[b + 1]! - long.edge[b]!;
          if (e[b]! > limit[b]!) bits += lines * 0.5 * Math.log2(e[b]! / limit[b]! + 1);
        }
        return bits + 30;
      };
      const limits = levels.map((l) => l.limit), d = [need(0, limits[0]!)];
      if (channels === 2) {
        d.push(need(1, limits[1]!));
        const both = limits[0]!.map((v, b) => Math.min(v, limits[1]![b]!)); // noise in the sum or the difference lands in both ears
        limits[2] = both; limits[3] = both;
        d.push(need(2, both), need(3, both));
        plain += d[0]! + d[1]!; summed += d[2]! + d[3]!;
      }
      spectra.push(xs); allowed.push(limits); demand.push(d);
    }
    const ms = channels === 2 && opts.jointStereo !== false && summed < plain, base = ms ? 2 : 0;

    const coded: Coded[][] = [];
    const total = room * 8;
    let spent = 0;
    for (let g = 0; g < 2; g++) {
      const needs = data.map((_, c) => demand[g]![base + c]!), sum = needs.reduce((a, b) => a + b, 0);
      usualDemand = usualDemand ? usualDemand * 0.98 + sum * 0.02 : sum;
      const even = total / 2;
      const have = reservoir + total - spent - (g ? 0 : total / 2); // the most this granule may take
      let want = Math.max(0.85, Math.min(2.2, sum / usualDemand)) * (total / 2);
      if (want > even) want = Math.min(want, even + (have - even) * 0.6);
      want = Math.max(want, have - reservoirMax); // a full reservoir can't save more
      want = Math.floor(Math.min(want, have));
      const row: Coded[] = [];
      for (let c = 0, left = want; c < channels; c++) {
        const share = channels === 1 ? left : c === 0 ? Math.floor(want * (0.15 + 0.7 * (needs[0]! / sum))) : left;
        const out = quant[c]!.code(spectra[g]![base + c]!, types[f * 2 + g] as BlockType, allowed[g]![base + c]!, Math.min(4095, share));
        left -= out.bits;
        spent += out.bits;
        row.push(out);
      }
      coded.push(row);
    }

    // header and side information
    const h = new BitWriter();
    h.put(0xfffb, 16);
    h.put(bitrateIndex, 4); h.put(rateIndex, 2); h.put(pad, 1); h.put(0, 1);
    h.put(channels === 1 ? 3 : opts.jointStereo === false ? 0 : 1, 2); h.put(ms ? 2 : 0, 2); h.put(4, 4); // "original", no emphasis
    h.put(backPointer, 9);
    h.put(0, channels === 2 ? 3 : 5);
    const shared = data.map((_, c) => {
      const [a, b] = [coded[0]![c]!, coded[1]![c]!];
      const ok = a.type !== 2 && b.type !== 2;
      return [0, 1, 2, 3].map((k) => { if (!ok) return false; for (let i = GROUPS[k]!; i < GROUPS[k + 1]!; i++) if (a.sf[i] !== b.sf[i]) return false; return true; });
    });
    for (const s of shared) for (const v of s) h.put(v ? 1 : 0, 1);
    for (let g = 0; g < 2; g++) for (let c = 0; c < channels; c++) {
      const x = coded[g]![c]!, skip = g ? shared[c]! : [false, false, false, false];
      const before = main.len * 8 + main.pending;
      writeCoded(main, x, skip);
      h.put(main.len * 8 + main.pending - before, 12);
      h.put(x.bigEnd / 2, 9);
      h.put(x.gain, 8);
      h.put(x.compress, 4);
      h.put(x.type ? 1 : 0, 1);
      if (x.type) {
        h.put(x.type, 2); h.put(0, 1);
        h.put(x.tables[0], 5); h.put(x.tables[1], 5);
        for (const w of x.windowGain) h.put(w, 3);
      } else {
        for (const t of x.tables) h.put(t, 5);
        h.put(x.regions[0], 4); h.put(x.regions[1], 3);
      }
      h.put(x.pretab, 1); h.put(x.scale, 1); h.put(x.quadTable, 1);
    }
    main.align();
    slots += room;
    while (slots - main.len > reservoirMax / 8) main.put(0, 8);
    reservoir = (slots - main.len) * 8;
    heads.push(h.buf.slice(0, h.len));
    bodies.push(room);
    if (f % 64 === 0) opts.onProgress?.(f / frames);
  }
  while (main.len < slots) main.put(0, 8);

  const out: Uint8Array[] = [];
  let at = 0;
  heads.forEach((h, i) => { out.push(h, main.buf.subarray(at, at + bodies[i]!)); at += bodies[i]!; });
  const stream = concatBytes(out);
  const sizes = bodies.map((b) => b + 4 + side);
  return concatBytes([id3v23(opts.tags ?? {}), infoFrame(stream, sizes, { bitrate, rateIndex, sampleRate, channels, side, length }), stream]);
}

/** A silent first frame telling players the exact length, where to seek, and which samples are padding. */
function infoFrame(stream: Uint8Array, sizes: number[], o: { bitrate: number; rateIndex: number; sampleRate: number; channels: number; side: number; length: number }): Uint8Array {
  // big enough for the tag even at low bitrates
  const kbps = BITRATES.find((b) => b >= o.bitrate && Math.floor((144000 * b) / o.sampleRate) >= 4 + o.side + 156)!;
  const frame = new Uint8Array(Math.floor((144000 * kbps) / o.sampleRate)), view = new DataView(frame.buffer);
  frame.set([0xff, 0xfb, ((BITRATES.indexOf(kbps) + 1) << 4) | (o.rateIndex << 2), o.channels === 1 ? 0xc4 : 0x44]);
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) frame[at + i] = s.charCodeAt(i); };
  const at = 4 + o.side, bytes = stream.length + frame.length;
  text(at, "Info");
  view.setUint32(at + 4, 15);
  view.setUint32(at + 8, sizes.length);
  view.setUint32(at + 12, bytes);
  const starts: number[] = [];
  let sum = frame.length;
  for (const s of sizes) { starts.push(sum); sum += s; }
  for (let i = 0; i < 100; i++) frame[at + 16 + i] = Math.min(255, Math.floor((starts[Math.floor((i / 100) * sizes.length)]! / bytes) * 256));
  view.setUint32(at + 116, 100);
  text(at + 120, "LAMEtag"); // names the layout that follows, not the encoder: players only honour the padding below when they see it
  const startPad = LEAD + FILTER_DELAY - DECODER_DELAY, endPad = sizes.length * 1152 - startPad - o.length;
  frame.set([startPad >> 4, ((startPad & 15) << 4) | (endPad >> 8), endPad & 255], at + 141);
  view.setUint32(at + 148, bytes);
  view.setUint16(at + 152, crc(stream, 0));
  view.setUint16(at + 154, crc(frame.subarray(0, at + 154), 0));
  return frame;
}

function crc(b: Uint8Array, c: number): number {
  for (const v of b) { c ^= v; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xa001 : c >>> 1; }
  return c;
}
