/**
 * FLAC encoder: lossless, about 60% of the size of a WAV. Pure TypeScript, no dependencies.
 * Fixed and LPC predictors, partitioned Rice codes, stereo decorrelation, MD5, seek table, tags, cover.
 */
import { concatBytes, flacPicture, vorbisComment, type AudioTags } from "./audio-tags";

const BLOCK = 4096;
const MAX_LPC = 8;
const PRECISION = 14;
const MAX_PARTITIONS = 6; // 2^6 pieces

class Bits {
  buf = new Uint8Array(1 << 16);
  len = 0;
  private acc = 0;
  private n = 0;
  /** `v` is taken modulo 2^bits, so negative numbers come out as two's complement; bits <= 32. */
  put(v: number, bits: number): void {
    if (bits > 16) { this.put(Math.floor(v / 65536), bits - 16); this.put(v & 0xffff, 16); return; }
    this.acc = (this.acc << bits) | (v & ((1 << bits) - 1));
    this.n += bits;
    while (this.n >= 8) { this.n -= 8; this.byte((this.acc >>> this.n) & 255); }
    this.acc &= (1 << this.n) - 1;
  }
  private byte(b: number): void {
    if (this.len === this.buf.length) { const bigger = new Uint8Array(this.len * 2); bigger.set(this.buf); this.buf = bigger; }
    this.buf[this.len++] = b;
  }
  rice(v: number, k: number): void {
    const u = v < 0 ? -2 * v - 1 : 2 * v;
    let q = Math.floor(u / 2 ** k);
    for (; q >= 16; q -= 16) this.put(0, 16);
    this.put(1, q + 1);
    if (k) this.put(u % 2 ** k, k);
  }
  align(): void { if (this.n) this.put(0, 8 - this.n); }
}

const CRC8 = new Uint8Array(256), CRC16 = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let a = i, b = i << 8;
  for (let k = 0; k < 8; k++) { a = a & 128 ? ((a << 1) ^ 7) & 255 : a << 1; b = b & 0x8000 ? ((b << 1) ^ 0x8005) & 0xffff : b << 1; }
  CRC8[i] = a; CRC16[i] = b;
}
const crc8 = (b: Uint8Array, from: number, to: number) => { let c = 0; for (let i = from; i < to; i++) c = CRC8[c ^ b[i]!]!; return c; };
const crc16 = (b: Uint8Array, from: number, to: number) => { let c = 0; for (let i = from; i < to; i++) c = ((c << 8) & 0xffff) ^ CRC16[(c >> 8) ^ b[i]!]!; return c; };

interface Rice { bits: number; order: number; params: number[] }

/** Cheapest split of the residual into 2^order equal pieces with one Rice parameter each. */
function planRice(res: Float64Array, n: number, predictor: number): Rice {
  let max = 0;
  while (max < MAX_PARTITIONS && (n >> (max + 1)) << (max + 1) === n && n >> (max + 1) > predictor) max++;
  let sums: number[] = [];
  const size = n >> max;
  for (let p = 0; p < 1 << max; p++) {
    let s = 0;
    for (let i = p ? p * size : predictor; i < (p + 1) * size; i++) { const v = res[i]!; s += v < 0 ? -2 * v - 1 : 2 * v; }
    sums.push(s);
  }
  let best: Rice = { bits: Infinity, order: 0, params: [] };
  for (let order = max; order >= 0; order--) {
    const len = n >> order, params: number[] = [];
    let bits = 6, wide = false;
    sums.forEach((s, p) => {
      const count = p ? len : len - predictor;
      const cost = (k: number) => count * (k + 1) + Math.floor(s / 2 ** k) - (k ? count / 2 : 0); // what the dropped low bits save on average
      let k = Math.max(0, Math.min(30, Math.floor(Math.log2(Math.max(1, s / Math.max(1, count))))));
      if (k > 0 && cost(k - 1) < cost(k)) k--;
      if (k > 14) wide = true;
      params.push(k);
      bits += cost(k);
    });
    bits += params.length * (wide ? 5 : 4);
    if (bits < best.bits) best = { bits, order, params };
    sums = sums.filter((_, i) => i % 2 === 0).map((s, i) => s + (sums[2 * i + 1] ?? 0));
  }
  return best;
}

interface Plan { bits: number; kind: "constant" | "verbatim" | "fixed" | "lpc"; order: number; coefs: number[]; shift: number; res: Float64Array; rice: Rice | null }

const FIXED = [[], [1], [2, -1], [3, -3, 1], [4, -6, 4, -1]];

/** x[i] minus its prediction. Sums stay under 2^53, so doubles are exact where 32-bit integers would overflow. */
function residual(x: Float64Array, n: number, coefs: number[], shift: number): Float64Array {
  const res = new Float64Array(n), order = coefs.length, k = 2 ** -shift;
  for (let i = order; i < n; i++) {
    let s = 0;
    for (let j = 0; j < order; j++) s += coefs[j]! * x[i - 1 - j]!;
    res[i] = x[i]! - Math.floor(s * k);
  }
  return res;
}

function tukey(n: number): Float64Array {
  const w = new Float64Array(n).fill(1), t = n >> 2;
  for (let i = 0; i < t; i++) w[i] = w[n - 1 - i] = 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / t);
  return w;
}

/** Levinson-Durbin: the best coefficients for every order up to MAX_LPC, and how much each leaves over. */
function lpc(x: Float64Array, n: number, window: Float64Array): Array<{ coefs: number[]; error: number }> {
  const w = new Float64Array(n), r = new Float64Array(MAX_LPC + 1);
  for (let i = 0; i < n; i++) w[i] = x[i]! * window[i]!;
  for (let lag = 0; lag <= MAX_LPC; lag++) { let s = 0; for (let i = lag; i < n; i++) s += w[i]! * w[i - lag]!; r[lag] = s; }
  const out: Array<{ coefs: number[]; error: number }> = [];
  let a: number[] = [], e = r[0]!;
  for (let m = 0; m < MAX_LPC && e > 0; m++) {
    let k = r[m + 1]!;
    for (let j = 0; j < m; j++) k -= a[j]! * r[m - j]!;
    k /= e;
    a = [...a.map((v, j) => v - k * a[m - 1 - j]!), k];
    e *= 1 - k * k;
    out.push({ coefs: a, error: e });
  }
  return out;
}

function planSubframe(x: Float64Array, n: number, bps: number, window: Float64Array | null): Plan {
  if (x.every((v) => v === x[0])) return { bits: 8 + bps, kind: "constant", order: 0, coefs: [], shift: 0, res: x, rice: null };
  let best: Plan = { bits: 8 + n * bps, kind: "verbatim", order: 0, coefs: [], shift: 0, res: x, rice: null };
  const consider = (kind: "fixed" | "lpc", coefs: number[], shift: number) => {
    const res = residual(x, n, coefs, shift), rice = planRice(res, n, coefs.length);
    const bits = 8 + coefs.length * bps + (kind === "lpc" ? 9 + coefs.length * PRECISION : 0) + rice.bits;
    if (bits < best.bits) best = { bits, kind, order: coefs.length, coefs, shift, res, rice };
  };
  // fixed: the order with the smallest differences
  const d = new Float64Array(5), sums = new Float64Array(5);
  for (let i = 0; i < n; i++) {
    let v = x[i]!;
    for (let o = 0; o < 5; o++) { const next = v - d[o]!; d[o] = v; if (i >= 4) sums[o]! += Math.abs(v); v = next; }
  }
  const fixed = sums.indexOf(Math.min(...sums));
  if (n > 4) consider("fixed", FIXED[fixed]!, 0);
  if (window && n > MAX_LPC * 2) {
    const all = lpc(x, n, window);
    const size = (i: number) => n * Math.max(0, 0.5 * Math.log2((Math.LN2 * Math.LN2 * 0.5 * all[i]!.error) / n) + 1) + (i + 1) * (bps + PRECISION);
    const order = all.map((_, i) => i).sort((a, b) => size(a) - size(b))[0];
    if (order !== undefined) {
      const c = all[order]!.coefs, big = Math.max(...c.map(Math.abs));
      const shift = Math.max(0, Math.min(15, PRECISION - 2 - Math.floor(Math.log2(big))));
      const top = 2 ** (PRECISION - 1) - 1;
      let err = 0;
      const q = c.map((v) => { const want = v * 2 ** shift + err, got = Math.max(-top, Math.min(top, Math.round(want))); err = want - got; return got; });
      if (big > 0 && Number.isFinite(big)) consider("lpc", q, shift);
    }
  }
  return best;
}

function writeSubframe(b: Bits, p: Plan, x: Float64Array, n: number, bps: number): void {
  const type = p.kind === "constant" ? 0 : p.kind === "verbatim" ? 1 : p.kind === "fixed" ? 8 + p.order : 31 + p.order;
  b.put(type << 1, 8);
  if (p.kind === "constant") return b.put(x[0]!, bps);
  if (p.kind === "verbatim") { for (let i = 0; i < n; i++) b.put(x[i]!, bps); return; }
  for (let i = 0; i < p.order; i++) b.put(x[i]!, bps);
  if (p.kind === "lpc") {
    b.put(PRECISION - 1, 4);
    b.put(p.shift, 5);
    for (const c of p.coefs) b.put(c, PRECISION);
  }
  const { order, params } = p.rice!, wide = params.some((k) => k > 14), len = n >> order;
  b.put(wide ? 1 : 0, 2);
  b.put(order, 4);
  params.forEach((k, part) => {
    b.put(k, wide ? 5 : 4);
    for (let i = part ? part * len : p.order; i < (part + 1) * len; i++) b.rice(p.res[i]!, k);
  });
}

export interface FlacOptions { sampleRate: number; bitDepth: 16 | 24; tags?: AudioTags; onProgress?: (done: number) => void }

/** `pcm`: whole-number samples per channel (see dither.ts), 1 or 2 channels. */
export function encodeFlac(pcm: Int32Array[], opts: FlacOptions): Uint8Array {
  const { sampleRate, bitDepth: bps } = opts, channels = pcm.length, total = pcm[0]?.length ?? 0;
  if (channels < 1 || channels > 2) throw new Error("FLAC export needs mono or stereo audio");
  const b = new Bits(), md5 = new Md5();
  const seek: Array<[number, number, number]> = []; // first sample, byte offset, samples in the frame
  let minFrame = Infinity, maxFrame = 0, nextSeek = 0;
  const full = tukey(BLOCK);
  const rateCode = { 88200: 1, 32000: 8, 44100: 9, 48000: 10, 96000: 11 }[sampleRate] ?? 0;
  if (!rateCode && sampleRate >= 2 ** 20) throw new Error("Sample rate too high for FLAC");
  const chunk = new Uint8Array((BLOCK * channels * bps) / 8);

  for (let from = 0, frame = 0; from < total; from += BLOCK, frame++) {
    const n = Math.min(BLOCK, total - from), start = b.len;
    // MD5 covers the audio exactly as a WAV would store it
    let at = 0;
    for (let i = from; i < from + n; i++) for (const ch of pcm) { const v = ch[i]!; chunk[at++] = v; chunk[at++] = v >> 8; if (bps === 24) chunk[at++] = v >> 16; }
    md5.update(chunk.subarray(0, at));

    const window = n === BLOCK ? full : tukey(n);
    const chans = pcm.map((c) => Float64Array.from(c.subarray(from, from + n)));
    let plans: Plan[], signals = chans, depth = chans.map(() => bps), assignment = channels - 1;
    if (channels === 2) {
      const [l, r] = chans as [Float64Array, Float64Array];
      const side = l.map((v, i) => v - r[i]!), mid = l.map((v, i) => Math.floor((v + r[i]!) / 2));
      const [pl, pr, pm, ps] = [planSubframe(l, n, bps, window), planSubframe(r, n, bps, window), planSubframe(mid, n, bps, window), planSubframe(side, n, bps + 1, window)] as const;
      const ways: Array<[number, Plan[], Float64Array[], number[]]> = [
        [1, [pl, pr], [l, r], [bps, bps]], [8, [pl, ps], [l, side], [bps, bps + 1]],
        [9, [ps, pr], [side, r], [bps + 1, bps]], [10, [pm, ps], [mid, side], [bps, bps + 1]],
      ];
      [assignment, plans, signals, depth] = ways.reduce((a, c) => (c[1][0]!.bits + c[1][1]!.bits < a[1][0]!.bits + a[1][1]!.bits ? c : a));
    } else plans = chans.map((c) => planSubframe(c, n, bps, window));

    b.put(0xfff8, 16); // sync, fixed block size
    b.put(n === BLOCK ? 12 : 7, 4);
    b.put(rateCode, 4);
    b.put(assignment, 4);
    b.put(bps === 16 ? 4 : 6, 3);
    b.put(0, 1);
    for (const byte of utf8Number(frame)) b.put(byte, 8);
    if (n !== BLOCK) b.put(n - 1, 16);
    b.put(crc8(b.buf, start, b.len), 8);
    plans.forEach((p, c) => writeSubframe(b, p, signals[c]!, n, depth[c]!));
    b.align();
    b.put(crc16(b.buf, start, b.len), 16);
    const size = b.len - start;
    minFrame = Math.min(minFrame, size); maxFrame = Math.max(maxFrame, size);
    if (from >= nextSeek) { seek.push([from, start, n]); nextSeek = from + sampleRate * 5; } // a point every 5 s
    if (frame % 16 === 0) opts.onProgress?.(from / total);
  }

  const info = new Bits();
  info.put(BLOCK, 16); info.put(BLOCK, 16);
  info.put(total ? minFrame : 0, 24); info.put(maxFrame, 24);
  info.put(sampleRate, 20); info.put(channels - 1, 3); info.put(bps - 1, 5);
  info.put(Math.floor(total / 2 ** 32), 4); info.put(total, 32);
  const table = new DataView(new ArrayBuffer(seek.length * 18));
  seek.forEach(([sample, offset, n], i) => {
    table.setUint32(i * 18, Math.floor(sample / 2 ** 32)); table.setUint32(i * 18 + 4, sample);
    table.setUint32(i * 18 + 8, Math.floor(offset / 2 ** 32)); table.setUint32(i * 18 + 12, offset);
    table.setUint16(i * 18 + 16, n);
  });
  const blocks: Array<[number, Uint8Array]> = [[0, concatBytes([info.buf.subarray(0, info.len), md5.digest()])]];
  if (seek.length) blocks.push([3, new Uint8Array(table.buffer)]);
  blocks.push([4, vorbisComment(opts.tags ?? {})]);
  if (opts.tags?.cover) blocks.push([6, flacPicture(opts.tags.cover)]);
  const head = blocks.map(([type, body], i) => concatBytes([new Uint8Array([type | (i === blocks.length - 1 ? 128 : 0), body.length >> 16, (body.length >> 8) & 255, body.length & 255]), body]));
  return concatBytes([new TextEncoder().encode("fLaC"), ...head, b.buf.subarray(0, b.len)]);
}

/** Frame numbers are stored the way UTF-8 stores characters. */
function utf8Number(v: number): number[] {
  if (v < 0x80) return [v];
  const tail: number[] = [];
  let room = 0x3f;
  while (v > room) { tail.unshift(0x80 | (v & 0x3f)); v >>>= 6; room >>= 1; }
  return [((0xff << (7 - tail.length)) & 0xff) | v, ...tail];
}

const K = Int32Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32));
const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];

/** Players use it to prove the audio is untouched. */
export class Md5 {
  private h = Int32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476);
  private block = new Uint8Array(64);
  private m = new Int32Array(this.block.buffer);
  private at = 0;
  private total = 0;
  update(data: Uint8Array): void {
    this.total += data.length;
    for (let i = 0; i < data.length; ) {
      const n = Math.min(64 - this.at, data.length - i);
      this.block.set(data.subarray(i, i + n), this.at);
      this.at += n; i += n;
      if (this.at === 64) { this.round(); this.at = 0; }
    }
  }
  private round(): void {
    const m = this.m, h = this.h;
    let a = h[0]!, b = h[1]!, c = h[2]!, d = h[3]!;
    for (let i = 0; i < 64; i++) {
      let f: number, g: number;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      f = (f + a + K[i]! + m[g]!) | 0;
      a = d; d = c; c = b;
      const s = S[(i >> 4) * 4 + (i & 3)]!;
      b = (b + ((f << s) | (f >>> (32 - s)))) | 0;
    }
    h[0]! += a; h[1]! += b; h[2]! += c; h[3]! += d;
  }
  digest(): Uint8Array {
    const bits = this.total * 8;
    this.update(new Uint8Array([0x80, ...new Array((((55 - this.total) % 64) + 64) % 64).fill(0)]));
    const len = new DataView(new ArrayBuffer(8));
    len.setUint32(0, bits, true); len.setUint32(4, Math.floor(bits / 2 ** 32), true);
    this.update(new Uint8Array(len.buffer));
    return new Uint8Array(this.h.buffer.slice(0));
  }
}
