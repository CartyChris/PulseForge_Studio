/**
 * Mastering for export: a look-ahead true-peak limiter and "make this song exactly N LUFS".
 * Works on whole buffers (offline), so it sees every peak coming and turns down smoothly before it.
 */
import { TP_BOUND, TP_FIR, TP_TAPS, measureLoudness, type Loudness } from "./loudness";

const LOOK_SEC = 0.003;
const HOLD_SEC = 0.01; // stay down between the peaks of a bass note, so it isn't bent out of shape
const RELEASE_SEC = 0.06;
const dbToGain = (d: number) => 10 ** (d / 20);

/** For each sample, the loudest level at or right beside it, in-between points included. Stretches that stay under `floor` read 0. */
function peaks(data: Float32Array[], floor: number): Float32Array {
  const n = data[0]!.length, out = new Float32Array(n), B = 512, half = TP_TAPS / 2;
  const [f1, f2, f3] = TP_FIR as [Float64Array, Float64Array, Float64Array];
  const buf = new Float64Array(B + TP_TAPS);
  for (const x of data) {
    for (let from = 0; from < n; from += B) {
      const len = Math.min(B, n - from);
      let around = 0;
      for (let i = 0; i < len + TP_TAPS; i++) {
        const v = x[from + i - half + 1] ?? 0, a = v < 0 ? -v : v;
        buf[i] = v;
        if (a > around) around = a;
      }
      if (around * TP_BOUND <= floor) continue;
      for (let i = 0; i < len; i++) {
        let a = 0, b = 0, c = 0;
        for (let t = 0; t < TP_TAPS; t++) { const v = buf[i + t]!; a += f1[t]! * v; b += f2[t]! * v; c += f3[t]! * v; }
        const next = Math.max(Math.abs(a), Math.abs(b), Math.abs(c)), here = Math.max(next, Math.abs(buf[i + half - 1]!)), at = from + i;
        if (here > out[at]!) out[at] = here;
        if (at + 1 < n && next > out[at + 1]!) out[at + 1] = next;
      }
    }
  }
  return out;
}

/** Minimum over [i - back, i + ahead] for every i. */
function slidingMin(x: Float32Array, back: number, ahead: number): Float32Array {
  const n = x.length, out = new Float32Array(n), q = new Int32Array(n);
  let head = 0, tail = 0;
  for (let i = 0; i < n + ahead; i++) {
    if (i < n) { while (tail > head && x[q[tail - 1]!]! >= x[i]!) tail--; q[tail++] = i; }
    const at = i - ahead;
    if (at < 0) continue;
    while (q[head]! < at - back) head++;
    out[at] = x[q[head]!]!;
  }
  return out;
}

/** Moving average over [i - half, i + half]; the ends repeat. */
function smooth(x: Float32Array, half: number): Float32Array {
  const n = x.length, out = new Float32Array(n), w = 2 * half + 1;
  const at = (i: number) => x[i < 0 ? 0 : i >= n ? n - 1 : i]!;
  let sum = 0;
  for (let i = -half; i <= half; i++) sum += at(i);
  for (let i = 0; i < n; i++) { out[i] = sum / w; sum += at(i + half + 1) - at(i - half); }
  return out;
}

export interface Limited { data: Float32Array[]; /** the most it ever turned down, dB */ reductionDb: number }

const finite = (data: Float32Array[]) => data.map((x) => (x.every(Number.isFinite) ? x : x.map((v) => (Number.isFinite(v) ? v : 0))));

/** The gain that keeps `pk` (from peaks()) times `gain` under `ceiling`: down in time for each peak, up slowly after it. */
function limiterCurve(pk: Float32Array, sampleRate: number, gain: number, ceiling: number): { env: Float32Array | null; lowest: number } {
  const n = pk.length, g = new Float32Array(n);
  let lowest = 1;
  for (let i = 0; i < n; i++) { const p = pk[i]! * gain, v = p > ceiling ? ceiling / p : 1; g[i] = v; if (v < lowest) lowest = v; }
  if (lowest === 1) return { env: null, lowest };
  const half = Math.max(1, Math.round((LOOK_SEC * sampleRate) / 2)), look = half * 2;
  const env = slidingMin(g, look + Math.round(HOLD_SEC * sampleRate), look);
  const release = 1 - Math.exp(-1 / (RELEASE_SEC * sampleRate));
  let e = 1;
  for (let i = 0; i < n; i++) { const t = env[i]!; e = t < e ? t : e + (t - e) * release; env[i] = e; }
  return { env: smooth(smooth(env, half), half), lowest };
}

function applyGain(data: Float32Array[], gain: number, env: Float32Array | null): Float32Array[] {
  return data.map((x) => {
    const y = new Float32Array(x.length);
    if (env) for (let i = 0; i < y.length; i++) y[i] = x[i]! * gain * env[i]!;
    else for (let i = 0; i < y.length; i++) y[i] = x[i]! * gain;
    return y;
  });
}

/** Turn up by `gainDb`, then hold every peak (between samples too) under `ceilingDb`. */
export function limitTruePeak(data: Float32Array[], sampleRate: number, ceilingDb: number, gainDb = 0): Limited {
  if (!data[0]?.length) return { data, reductionDb: 0 };
  const safe = finite(data), gain = dbToGain(gainDb), ceiling = dbToGain(ceilingDb) * MARGIN;
  const { env, lowest } = limiterCurve(peaks(safe, ceiling / gain), sampleRate, gain, ceiling);
  return { data: trim(applyGain(safe, gain, env), sampleRate, ceilingDb).data, reductionDb: reduction(lowest) };
}

const MARGIN = 0.9995;
const reduction = (lowest: number) => (lowest < 1 ? -20 * Math.log10(lowest) : 0);

/** A moving gain can nudge an in-between point over by a hair: measure, and take off whatever is left. */
function trim(data: Float32Array[], sampleRate: number, ceilingDb: number): { data: Float32Array[]; loudness: Loudness } {
  let loudness = measureLoudness(data, sampleRate);
  if (loudness.truePeak > ceilingDb) {
    const off = ceilingDb - loudness.truePeak - 0.001, t = dbToGain(off);
    for (const y of data) for (let i = 0; i < y.length; i++) y[i]! *= t;
    loudness = shift(loudness, off);
  }
  return { data, loudness };
}

const shift = (l: Loudness, by: number): Loudness => ({
  integrated: l.integrated + by, momentaryMax: l.momentaryMax + by, shortTermMax: l.shortTermMax + by,
  range: l.range, truePeak: l.truePeak + by, samplePeak: l.samplePeak + by,
});

export interface Mastered extends Limited { before: Loudness; after: Loudness; gainDb: number }
/** More than this much limiting starts to be audible as flattened drums. */
export const HEAVY_LIMITING_DB = 4;
const MAX_GAIN_DB = 40;
const MAX_DRIVE_DB = 15;

/** Bring the audio to `lufs` with peaks under `ceilingDb`. Turning up into the limiter costs loudness, so it checks and corrects. */
export function masterTo(input: Float32Array[], sampleRate: number, lufs: number, ceilingDb: number, onStep?: (done: number) => void): Mastered {
  const data = finite(input), before = measureLoudness(data, sampleRate), ceiling = dbToGain(ceilingDb) * MARGIN;
  if (!Number.isFinite(before.integrated)) return { data, reductionDb: 0, before, after: before, gainDb: 0 };
  const cap = Math.min(MAX_GAIN_DB, lufs - before.integrated + MAX_DRIVE_DB); // squashed flat: stop, and report what was reached
  let gainDb = Math.min(cap, lufs - before.integrated);
  if (before.truePeak + gainDb <= ceilingDb) return { data: applyGain(data, dbToGain(gainDb), null), reductionDb: 0, before, after: shift(before, gainDb), gainDb };
  const pk = peaks(data, ceiling / dbToGain(cap));
  const tryGain = (d: number) => {
    const { env, lowest } = limiterCurve(pk, sampleRate, dbToGain(d), ceiling);
    const out = applyGain(data, dbToGain(d), env);
    return { out, lowest, got: measureLoudness(out, sampleRate, false).integrated };
  };
  let now = tryGain(gainDb), slope = 1;
  for (let i = 0; i < 8 && Math.abs(lufs - now.got) > 0.04; i++) {
    onStep?.(i / 8);
    const next = Math.min(cap, gainDb + (lufs - now.got) / slope);
    if (next === gainDb) break;
    const then = tryGain(next);
    slope = Math.min(1, Math.max(0.15, (then.got - now.got) / (next - gainDb)));
    gainDb = next;
    now = then;
  }
  const { data: out, loudness } = trim(now.out, sampleRate, ceilingDb);
  return { data: out, reductionDb: reduction(now.lowest), before, after: loudness, gainDb };
}

/** Plain "as loud as possible without limiting": the loudest peak lands on `peakDb`. */
export function normalizePeak(data: Float32Array[], sampleRate: number, peakDb: number): Mastered {
  const before = measureLoudness(data, sampleRate);
  if (!Number.isFinite(before.truePeak)) return { data, reductionDb: 0, before, after: before, gainDb: 0 };
  const gainDb = peakDb - before.truePeak;
  return { data: applyGain(data, dbToGain(gainDb), null), reductionDb: 0, before, gainDb, after: shift(before, gainDb) };
}
