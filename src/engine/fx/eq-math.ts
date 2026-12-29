/** The EQ 8 as numbers: which filters each band is made of, and the exact curve they add up to. No audio nodes in here. */
export const EQ_BANDS = 8;
export const EQ_TYPES = ["Bell", "Low shelf", "High shelf", "Low cut", "High cut", "Notch"] as const;
export const EQ_SLOPES = [12, 24, 48] as const;
export interface EqBand { on: boolean; type: number; slope: number; freq: number; gain: number; q: number }
export interface Stage { type: BiquadFilterType; freq: number; gain: number; q: number }

export const isCut = (type: number) => type === 3 || type === 4;
export const hasGain = (type: number) => type < 3;
/** Web Audio's shelves have a fixed slope, so Q does nothing on them. */
export const hasQ = (type: number) => type !== 1 && type !== 2;
const FLAT_Q = Math.SQRT1_2;

export const EQ_DEFAULTS: readonly EqBand[] = [
  { on: false, type: 3, slope: 24, freq: 30, gain: 0, q: 0.71 },
  { on: true, type: 1, slope: 24, freq: 90, gain: 0, q: 0.71 },
  { on: true, type: 0, slope: 24, freq: 250, gain: 0, q: 1 },
  { on: true, type: 0, slope: 24, freq: 700, gain: 0, q: 1 },
  { on: true, type: 0, slope: 24, freq: 2000, gain: 0, q: 1 },
  { on: true, type: 0, slope: 24, freq: 5000, gain: 0, q: 1 },
  { on: true, type: 2, slope: 24, freq: 10000, gain: 0, q: 0.71 },
  { on: false, type: 4, slope: 24, freq: 18000, gain: 0, q: 0.71 },
];

export function eqBand(params: Record<string, number>, i: number): EqBand {
  const d = EQ_DEFAULTS[i]!, n = i + 1;
  return {
    on: (params[`b${n}on`] ?? (d.on ? 1 : 0)) >= 0.5,
    type: Math.min(5, Math.max(0, Math.round(params[`b${n}type`] ?? d.type))),
    slope: params[`b${n}slope`] ?? d.slope,
    freq: params[`b${n}freq`] ?? d.freq,
    gain: params[`b${n}gain`] ?? d.gain,
    q: params[`b${n}q`] ?? d.q,
  };
}
export const eqBands = (params: Record<string, number>): EqBand[] => EQ_DEFAULTS.map((_, i) => eqBand(params, i));

/** The biquads one band needs (none when it is off). Q is in the units Web Audio wants: dB on the cuts, plain elsewhere. */
export function bandStages(b: EqBand): Stage[] {
  if (!b.on) return [];
  const { freq } = b, q = Math.min(18, Math.max(0.1, b.q));
  if (isCut(b.type)) {
    const order = b.slope < 18 ? 2 : b.slope < 36 ? 4 : 8;
    // Butterworth sections: flat up to the corner at Q 0.71; a higher Q lifts the sharpest one into a resonance
    return Array.from({ length: order / 2 }, (_, k) => {
      const flat = 1 / (2 * Math.cos((Math.PI * (2 * k + 1)) / (2 * order)));
      return { type: b.type === 3 ? "highpass" : "lowpass", freq, gain: 0, q: 20 * Math.log10(k === order / 2 - 1 ? (flat * q) / FLAT_Q : flat) } as Stage;
    });
  }
  if (b.type === 5) return [{ type: "notch", freq, gain: 0, q }];
  return [{ type: b.type === 1 ? "lowshelf" : b.type === 2 ? "highshelf" : "peaking", freq, gain: b.gain, q }];
}

/** Gain in dB of one Web Audio biquad at frequency f (the formulas of the Web Audio specification). */
export function stageDb(s: Stage, f: number, rate: number): number {
  const w0 = (2 * Math.PI * Math.min(s.freq, rate * 0.49)) / rate, cos = Math.cos(w0), sin = Math.sin(w0);
  const A = 10 ** (s.gain / 40);
  const aQ = sin / (2 * s.q), aQdB = sin / (2 * 10 ** (s.q / 20)), aS = (sin / 2) * Math.SQRT2, r = 2 * Math.sqrt(A);
  let b: [number, number, number], a: [number, number, number];
  switch (s.type) {
    case "lowpass": b = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2]; a = [1 + aQdB, -2 * cos, 1 - aQdB]; break;
    case "highpass": b = [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2]; a = [1 + aQdB, -2 * cos, 1 - aQdB]; break;
    case "notch": b = [1, -2 * cos, 1]; a = [1 + aQ, -2 * cos, 1 - aQ]; break;
    case "peaking": b = [1 + aQ * A, -2 * cos, 1 - aQ * A]; a = [1 + aQ / A, -2 * cos, 1 - aQ / A]; break;
    case "lowshelf":
      b = [A * (A + 1 - (A - 1) * cos + r * aS), 2 * A * (A - 1 - (A + 1) * cos), A * (A + 1 - (A - 1) * cos - r * aS)];
      a = [A + 1 + (A - 1) * cos + r * aS, -2 * (A - 1 + (A + 1) * cos), A + 1 + (A - 1) * cos - r * aS]; break;
    case "highshelf":
      b = [A * (A + 1 + (A - 1) * cos + r * aS), -2 * A * (A - 1 + (A + 1) * cos), A * (A + 1 + (A - 1) * cos - r * aS)];
      a = [A + 1 - (A - 1) * cos + r * aS, 2 * (A - 1 - (A + 1) * cos), A + 1 - (A - 1) * cos - r * aS]; break;
    default: return 0;
  }
  const w = (2 * Math.PI * f) / rate;
  const mag2 = ([x0, x1, x2]: [number, number, number]) => (x0 + x1 * Math.cos(w) + x2 * Math.cos(2 * w)) ** 2 + (x1 * Math.sin(w) + x2 * Math.sin(2 * w)) ** 2;
  return 10 * Math.log10(Math.max(1e-12, mag2(b) / mag2(a)));
}

export const bandDb = (b: EqBand, f: number, rate = 48000): number => bandStages(b).reduce((sum, s) => sum + stageDb(s, f, rate), 0);
/** The whole EQ at one frequency, output gain included. */
export const eqDb = (params: Record<string, number>, f: number, rate = 48000): number => eqBands(params).reduce((sum, b) => sum + bandDb(b, f, rate), params.out ?? 0);
