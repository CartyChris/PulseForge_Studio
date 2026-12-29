/**
 * Float audio to whole numbers. Rounding alone turns quiet tails into a buzz that follows the music;
 * a pinch of triangular noise (TPDF dither) turns that into a steady hiss far below it. Noise shaping
 * moves the hiss up to where ears are least sensitive.
 */
export type Dither = "off" | "tpdf" | "shaped";

/** Error feedback (Lipshitz et al., 5 taps, made for 44.1 kHz): about 10 dB quieter to the ear, a few dB more in total. */
const SHAPE = [2.033, -2.165, 1.959, -1.59, 0.6149];

/** Small fast noise source; seeded, so the same song always gives the same file. */
function noise(seed: number): () => number {
  let s = seed | 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
}

/** One channel at `bits` per sample. Full scale is 2^(bits-1), the same as every reader assumes; over-range is clipped. */
export function quantize(x: ArrayLike<number>, bits: number, dither: Dither = "tpdf", seed = 1): Int32Array {
  const scale = 2 ** (bits - 1), top = scale - 1, n = x.length, out = new Int32Array(n);
  const rnd = noise(seed * 0x9e3779b1), shaped = dither === "shaped", err = new Float64Array(5);
  for (let i = 0; i < n; i++) {
    let v = x[i]! * scale;
    if (v !== v) v = 0;
    if (shaped) for (let k = 0; k < 5; k++) v -= SHAPE[k]! * err[k]!;
    let q = Math.round(dither === "off" ? v : v + rnd() - rnd());
    if (q > top) q = top; else if (q < -scale) q = -scale;
    if (shaped) {
      err.copyWithin(1, 0, 4);
      err[0] = Math.max(-2, Math.min(2, q - v)); // clipping must not wind the feedback up
    }
    out[i] = q;
  }
  return out;
}

export const quantizeAll = (data: ArrayLike<number>[], bits: number, dither: Dither = "tpdf"): Int32Array[] => data.map((x, c) => quantize(x, bits, dither, c + 1));
