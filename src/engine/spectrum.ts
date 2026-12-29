/** Tone balance: sixth-octave levels of a whole recording or a live analyser, and comparing two of them. */

export const BAND_COUNT = 60;
const EDGE = 2 ** (1 / 12);
/** centre of each band, 20 Hz to 18 kHz */
export const BAND_HZ = Array.from({ length: BAND_COUNT }, (_, i) => 20 * 2 ** (i / 6));

/** Power per FFT bin → dB per band. Bins count for the share of them inside the band, so narrow low bands work too. */
export function bandLevels(power: ArrayLike<number>, binHz: number, out: Float32Array = new Float32Array(BAND_COUNT)): Float32Array {
  for (let b = 0; b < BAND_COUNT; b++) {
    const lo = BAND_HZ[b]! / EDGE / binHz + 0.5, hi = (BAND_HZ[b]! * EDGE) / binHz + 0.5; // bin k covers k-0.5 … k+0.5
    let sum = 0;
    for (let k = Math.floor(lo); k < hi && k < power.length; k++) sum += power[k]! * (Math.min(hi, k + 1) - Math.max(lo, k));
    out[b] = 10 * Math.log10(sum + 1e-14);
  }
  return out;
}

const N = 8192;
/** in-place radix-2 FFT of N points */
function fft(re: Float64Array, im: Float64Array): void {
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; [im[i], im[j]] = [im[j]!, im[i]!]; }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const half = len >> 1;
    for (let k = 0; k < half; k++) {
      const c = Math.cos((-2 * Math.PI * k) / len), s = Math.sin((-2 * Math.PI * k) / len);
      for (let i = k; i < N; i += len) {
        const q = i + half, r = re[q]! * c - im[q]! * s, m = re[q]! * s + im[q]! * c;
        re[q] = re[i]! - r; im[q] = im[i]! - m; re[i] = re[i]! + r; im[i] = im[i]! + m;
      }
    }
  }
}

/** Average band levels of a recording, from up to `frames` windows spread over it. */
export async function averageBands(channels: readonly Float32Array[], rate: number, frames = 160): Promise<Float32Array> {
  const left = channels[0]!, right = channels[1] ?? left, power = new Float64Array(N / 2);
  const re = new Float64Array(N), im = new Float64Array(N);
  const count = Math.max(1, Math.min(frames, Math.floor(left.length / (N / 2)) - 1));
  for (let f = 0; f < count; f++) {
    const at = count === 1 ? 0 : Math.floor((f * Math.max(0, left.length - N)) / (count - 1));
    for (let i = 0; i < N; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
      re[i] = (left[at + i] ?? 0) * w; im[i] = (right[at + i] ?? 0) * w; // both sides in one go
    }
    fft(re, im);
    for (let k = 1; k < N / 2; k++) power[k]! += (re[k]! ** 2 + im[k]! ** 2 + re[N - k]! ** 2 + im[N - k]! ** 2) / count;
    if (f % 8 === 7) await new Promise((r) => setTimeout(r, 0));
  }
  return bandLevels(power, rate / N);
}

/** mean level of the bands between two frequencies */
export function levelBetween(bands: ArrayLike<number>, from: number, to: number): number {
  let sum = 0, n = 0;
  for (let b = 0; b < BAND_COUNT; b++) if (BAND_HZ[b]! >= from && BAND_HZ[b]! < to) { sum += bands[b]!; n++; }
  return n ? sum / n : -140;
}

export const REGIONS = [
  { name: "deep bass", from: 30, to: 60 }, { name: "bass", from: 60, to: 150 }, { name: "low mids", from: 150, to: 400 },
  { name: "mids", from: 400, to: 2000 }, { name: "presence", from: 2000, to: 5000 }, { name: "highs", from: 5000, to: 10000 }, { name: "air", from: 10000, to: 18000 },
] as const;
const hz = (f: number) => (f >= 1000 ? `${f / 1000} kHz` : `${f} Hz`);

export interface EqMove { region: string; differenceDb: number; text: string }
export interface EqMatch { moves: EqMove[]; /** gentle low/mid/high changes for the three-band master EQ, dB */ eq3: { low: number; mid: number; high: number } }

/** How the song's tone differs from the reference's, loudness aside, and what to do about it. */
export function matchEq(song: ArrayLike<number>, ref: ArrayLike<number>, lowFreq = 400, highFreq = 2500): EqMatch {
  const each = REGIONS.map((r) => levelBetween(ref, r.from, r.to) - levelBetween(song, r.from, r.to));
  const sorted = [...each].sort((a, b) => a - b), overall = sorted[3]!; // the middle one: one odd region can't tilt the rest
  const moves = REGIONS.flatMap((r, i) => {
    const d = each[i]! - overall;
    if (Math.abs(d) < 1.5) return [];
    const by = Math.min(6, Math.abs(d) / 2);
    return [{ region: r.name, differenceDb: d, text: `Turn the ${r.name} (${hz(r.from)} to ${hz(r.to)}) ${d > 0 ? "up" : "down"} about ${by.toFixed(by < 2 ? 1 : 0)} dB` }];
  }).sort((a, b) => Math.abs(b.differenceDb) - Math.abs(a.differenceDb));
  const gentle = (from: number, to: number) => {
    const d = levelBetween(ref, from, to) - levelBetween(song, from, to) - overall;
    return Math.max(-3, Math.min(3, Math.round(d) / 2)); // half the difference, never more than 3 dB
  };
  return { moves, eq3: { low: gentle(30, lowFreq), mid: gentle(lowFreq, highFreq), high: gentle(highFreq, 16000) } };
}
