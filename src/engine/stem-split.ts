/**
 * Free stem split that runs on the device: no model, no upload.
 *
 * Works on the spectrum. Hits show up as vertical lines and held notes as horizontal ones, so a median
 * filter along each axis tells drums from everything else (Fitzgerald 2010). What is held is then cut
 * by register (bass) and by where it sits between the speakers: lead vocals are nearly always dead
 * centre. The four masks add up to 1 in every cell, so the four stems add back up to the song.
 *
 * This is a useful split, not a studio one: expect bleed. A model (Demucs, ElevenLabs) does better.
 */
export interface SplitStems { vocals: Float32Array[]; drums: Float32Array[]; bass: Float32Array[]; other: Float32Array[] }
export const STEM_NAMES = ["vocals", "drums", "bass", "other"] as const;

const N = 2048, HOP = N / 4, BINS = N / 2 + 1, MED = 17;

const COS = Float64Array.from({ length: N / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / N));
const SIN = Float64Array.from({ length: N / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / N));
const REV = Uint16Array.from({ length: N }, (_, i) => { let r = 0; for (let b = N >> 1, x = i; b; b >>= 1, x >>= 1) if (x & 1) r |= b; return r; });
/** square-root Hann on the way in and out: frames overlap-add back to the input */
const WIN = Float64Array.from({ length: N }, (_, i) => Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)));

/** In-place complex FFT. Two real signals fit in one pass (left as the real part, right as the imaginary). */
function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  for (let i = 0; i < N; i++) { const j = REV[i]!; if (j > i) { const a = re[i]!, b = im[i]!; re[i] = re[j]!; im[i] = im[j]!; re[j] = a; im[j] = b; } }
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1, step = N / size;
    for (let s = 0; s < N; s += size) {
      for (let k = 0; k < half; k++) {
        const wr = COS[k * step]!, wi = inverse ? SIN[k * step]! : -SIN[k * step]!;
        const p = s + k, q = p + half;
        const xr = re[q]! * wr - im[q]! * wi, xi = re[q]! * wi + im[q]! * wr;
        re[q] = re[p]! - xr; im[q] = im[p]! - xi; re[p] = re[p]! + xr; im[p] = im[p]! + xi;
      }
    }
  }
  if (inverse) for (let i = 0; i < N; i++) { re[i] = re[i]! / N; im[i] = im[i]! / N; }
}

/** Running median over a line of values (edges repeat). */
function medianLine(src: Float32Array, start: number, stride: number, count: number, out: Float32Array): void {
  const half = MED >> 1;
  const win: number[] = [];
  const at = (i: number) => src[start + Math.min(count - 1, Math.max(0, i)) * stride]!;
  const insert = (v: number) => { let lo = 0, hi = win.length; while (lo < hi) { const m = (lo + hi) >> 1; if (win[m]! < v) lo = m + 1; else hi = m; } win.splice(lo, 0, v); };
  const remove = (v: number) => { let lo = 0, hi = win.length; while (lo < hi) { const m = (lo + hi) >> 1; if (win[m]! < v) lo = m + 1; else hi = m; } win.splice(lo, 1); };
  for (let i = -half; i <= half; i++) insert(at(i));
  for (let i = 0; i < count; i++) {
    out[start + i * stride] = win[half]!;
    remove(at(i - half));
    insert(at(i + half + 1));
  }
}

const ease = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

/** One block of audio → its four stems (same length). */
function splitBlock(left: Float32Array, right: Float32Array, rate: number, stereo: boolean): SplitStems {
  const len = left.length;
  const frames = Math.ceil((len + N) / HOP);
  const specs = [0, 1, 2, 3].map(() => new Float32Array(frames * BINS)); // Lre Lim Rre Rim
  const mag = new Float32Array(frames * BINS);
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let f = 0; f < frames; f++) {
    const at = f * HOP - N + HOP;
    for (let i = 0; i < N; i++) { const j = at + i; const w = j >= 0 && j < len ? WIN[i]! : 0; re[i] = w ? left[j]! * w : 0; im[i] = w ? right[j]! * w : 0; }
    fft(re, im, false);
    for (let k = 0; k < BINS; k++) {
      const m = (N - k) % N, o = f * BINS + k;
      const lr = (re[k]! + re[m]!) / 2, li = (im[k]! - im[m]!) / 2, rr = (im[k]! + im[m]!) / 2, ri = (re[m]! - re[k]!) / 2;
      specs[0]![o] = lr; specs[1]![o] = li; specs[2]![o] = rr; specs[3]![o] = ri;
      mag[o] = Math.hypot(lr, li) + Math.hypot(rr, ri);
    }
  }
  const held = new Float32Array(mag.length), hits = new Float32Array(mag.length);
  for (let k = 0; k < BINS; k++) medianLine(mag, k, BINS, frames, held);
  for (let f = 0; f < frames; f++) medianLine(mag, f * BINS, 1, BINS, hits);

  const hz = rate / N;
  const low = Float32Array.from({ length: BINS }, (_, k) => 1 - ease((k * hz - 160) / 120)); // bass register
  const voice = Float32Array.from({ length: BINS }, (_, k) => ease((k * hz - 120) / 120) * (1 - ease((k * hz - 9000) / 3000)));
  const out: Float32Array[][] = STEM_NAMES.map(() => [new Float32Array(len), new Float32Array(len)]);
  const masks = STEM_NAMES.map(() => new Float32Array(BINS));
  for (let f = 0; f < frames; f++) {
    for (let k = 0; k < BINS; k++) {
      const o = f * BINS + k;
      const h = held[o]! ** 2, p = hits[o]! ** 2;
      const drum = h + p > 1e-20 ? p / (h + p) : 0;
      const bass = (1 - drum) * low[k]!;
      let centre = 0;
      if (stereo) {
        const lr = specs[0]![o]!, li = specs[1]![o]!, rr = specs[2]![o]!, ri = specs[3]![o]!;
        const power = lr * lr + li * li + rr * rr + ri * ri;
        const same = power > 1e-20 ? Math.max(0, (2 * (lr * rr + li * ri)) / power) : 0; // 1 = identical in both speakers
        centre = ease((same - 0.75) / 0.23);
      }
      const vocal = (1 - drum - bass) * voice[k]! * centre;
      masks[0]![k] = vocal; masks[1]![k] = drum; masks[2]![k] = bass; masks[3]![k] = 1 - vocal - drum - bass;
    }
    const at = f * HOP - N + HOP;
    for (let s = 0; s < STEM_NAMES.length; s++) {
      const mask = masks[s]!;
      for (let k = 0; k < BINS; k++) {
        const o = f * BINS + k, g = mask[k]!, m = (N - k) % N;
        const lr = specs[0]![o]! * g, li = specs[1]![o]! * g, rr = specs[2]![o]! * g, ri = specs[3]![o]! * g;
        re[k] = lr - ri; im[k] = li + rr;
        if (m !== k) { re[m] = lr + ri; im[m] = rr - li; }
      }
      fft(re, im, true);
      const [ol, or] = out[s]! as [Float32Array, Float32Array];
      for (let i = Math.max(0, -at); i < N && at + i < len; i++) { const w = WIN[i]! / 2; ol[at + i] = ol[at + i]! + re[i]! * w; or[at + i] = or[at + i]! + im[i]! * w; }
    }
  }
  return { vocals: out[0]!, drums: out[1]!, bass: out[2]!, other: out[3]! };
}

/** Split a whole song, a block at a time so a long track does not need a spectrum of itself in memory. */
export function splitStems(input: readonly Float32Array[], rate: number, onProgress?: (p: number) => void): SplitStems {
  const left = input[0]!, right = input[1] ?? left;
  const len = left.length;
  let differ = 0, total = 0;
  for (let i = 0; i < len; i += 7) { differ += Math.abs(left[i]! - right[i]!); total += Math.abs(left[i]!) + Math.abs(right[i]!); }
  const stereo = input.length > 1 && differ > total * 1e-3; // mono has no "centre" to find a voice in
  const block = Math.round(rate * 20), pad = Math.round(rate * 0.5); // each block hears half a second more on both sides
  const make = () => [new Float32Array(len), new Float32Array(len)];
  const out: SplitStems = { vocals: make(), drums: make(), bass: make(), other: make() };
  for (let at = 0; at < len; at += block) {
    const from = Math.max(0, at - pad), to = Math.min(len, at + block + pad);
    const part = splitBlock(left.subarray(from, to), right.subarray(from, to), rate, stereo);
    const end = Math.min(len, at + block);
    // neighbours overlap by a short crossfade so a mask change at the seam can't click
    const fade = Math.min(pad, 1024);
    for (const name of STEM_NAMES) {
      for (let c = 0; c < 2; c++) {
        const src = part[name][c]!, dst = out[name][c]!;
        for (let i = at > 0 ? at - fade : 0; i < end; i++) {
          const w = at > 0 && i < at + fade ? (i - (at - fade)) / (2 * fade) : 1;
          const fadeOut = end < len && i >= end - fade ? 1 - (i - (end - fade)) / (2 * fade) : 1;
          dst[i] = dst[i]! + src[i - from]! * Math.min(w, fadeOut);
        }
        // the second half of the fade-out lies past `end`, inside this block's padding
        if (end < len) for (let i = end; i < Math.min(to, end + fade); i++) dst[i] = dst[i]! + src[i - from]! * (1 - (i - (end - fade)) / (2 * fade));
      }
    }
    onProgress?.(end / len);
  }
  return out;
}
