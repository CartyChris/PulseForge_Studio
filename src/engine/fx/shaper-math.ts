/** The volume shaper's curves as numbers: one cycle of gain, 0–1, and how long that cycle is. */
export const SHAPES = ["Pump", "Soft pump", "Gate 1/8", "Gate 1/16", "Trance gate", "Half-time", "Draw your own"] as const;
export const CUSTOM_SHAPE = 6;
export const SHAPER_POINTS = 16;

/** Choices for the cycle length, in ticks (96 = a quarter note). 0 = each shape's natural length; -1 = one bar, whatever the time signature. */
export const SHAPER_RATES: ReadonlyArray<{ label: string; ticks: number }> = [
  { label: "Natural", ticks: 0 }, { label: "1/32", ticks: 12 }, { label: "1/16", ticks: 24 }, { label: "1/8 triplet", ticks: 32 }, { label: "1/8", ticks: 48 },
  { label: "1/4 triplet", ticks: 64 }, { label: "1/8 dotted", ticks: 72 }, { label: "1/4", ticks: 96 }, { label: "1/2", ticks: 192 }, { label: "1 bar", ticks: -1 }, { label: "2 bars", ticks: -2 },
];
const NATURAL = [96, 96, 48, 24, -1, 192, -1];

export function cycleTicks(params: Record<string, number>, barTicks: number): number {
  const rate = SHAPER_RATES[Math.round(params.rate ?? 0)]?.ticks ?? 0;
  const ticks = rate || (NATURAL[Math.round(params.shape ?? 0)] ?? 96);
  return ticks < 0 ? -ticks * barTicks : ticks;
}

const TRANCE = [1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 1, 0];
const ease = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

/** How open the shape is at `x` (0–1 through the cycle), before depth and smoothing. */
export function shapeAt(params: Record<string, number>, x: number): number {
  switch (Math.round(params.shape ?? 0)) {
    case 0: return ease(x / 0.7);
    case 1: return 0.35 + 0.65 * Math.sin((Math.PI / 2) * Math.min(1, x / 0.85));
    case 2: case 3: return x < 0.5 ? 1 : 0;
    case 4: return TRANCE[Math.floor(x * 16) % 16]!;
    case 5: return ease(x / 0.5);
    default: {
      const p = (i: number) => Math.min(1, Math.max(0, params[`p${(i % SHAPER_POINTS) + 1}`] ?? 1));
      const at = x * SHAPER_POINTS, i = Math.min(SHAPER_POINTS - 1, Math.floor(at));
      return (params.join ?? 0) >= 0.5 ? p(i) + (p(i + 1) - p(i)) * (at - i) : p(i);
    }
  }
}

/** One cycle as `n` gain values: the shape, scaled by depth, edges rounded over `smooth` milliseconds (round the loop, so it never clicks). */
export function shaperCurve(params: Record<string, number>, cycleSec: number, n: number): Float32Array {
  const depth = Math.min(1, Math.max(0, params.depth ?? 1));
  let curve = new Float32Array(n);
  for (let i = 0; i < n; i++) curve[i] = 1 - depth * (1 - shapeAt(params, i / n));
  const width = Math.min(n >> 2, Math.max(1, Math.round((Math.max(1, params.smooth ?? 6) / 1000 / cycleSec) * n * 0.5)));
  for (let pass = 0; pass < 2; pass++) { // two running averages that look ahead, so every edge has landed by the time its beat does
    const out = new Float32Array(n);
    let sum = 0;
    for (let k = 0; k < width; k++) sum += curve[k % n]!;
    for (let i = 0; i < n; i++) {
      out[i] = sum / width;
      sum += curve[(i + width) % n]! - curve[i]!;
    }
    curve = out;
  }
  return curve;
}
