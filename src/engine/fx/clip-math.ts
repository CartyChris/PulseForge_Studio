/** Clipper transfer curve for a WaveShaper fed with signal/CLIP_RANGE: straight up to a knee, then rounded into the ceiling (softness 0 = a hard corner). */
export const CLIP_RANGE = 32; // +30 dB of drive before the shaper's own ends are reached

export function clipCurve(ceilingDb: number, softness: number, n = 16385): Float32Array {
  const c = 10 ** (Math.min(0, ceilingDb) / 20);
  const k = c * (1 - 0.9 * Math.min(1, Math.max(0, softness)));
  const curve = new Float32Array(n); // odd length: silence stays exactly silent
  for (let i = 0; i < n; i++) {
    const x = ((i / (n - 1)) * 2 - 1) * CLIP_RANGE, a = Math.abs(x);
    const y = a <= k ? a : k < c ? k + (c - k) * Math.tanh((a - k) / (c - k)) : c;
    curve[i] = Math.sign(x) * Math.min(y, c);
  }
  return curve;
}
