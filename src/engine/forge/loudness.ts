/** Loudness of the loudest 0.4 s in LUFS (K-weighting of ITU BS.1770, filter figures for 48 kHz). */
export function loudness(L: Float32Array, R: Float32Array, sampleRate = 48000): number {
  const w = Math.round(0.4 * sampleRate), hop = w >> 3;
  const energy = new Float64Array(Math.max(1, Math.ceil(L.length / hop)));
  for (const x of [L, R]) {
    let a1 = 0, a2 = 0, b1 = 0, b2 = 0, c1 = 0, c2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = x[i]!, y = 1.53512485958697 * v - 2.69169618940638 * a1 + 1.19839281085285 * a2 + 1.69065929318241 * b1 - 0.73248077421585 * b2;
      const z = y - 2 * b1 + b2 + 1.99004745483398 * c1 - 0.99007225036621 * c2;
      a2 = a1; a1 = v; b2 = b1; b1 = y; c2 = c1; c1 = z;
      energy[(i / hop) | 0]! += z * z;
    }
  }
  let best = 0;
  for (let i = 0; i + 8 <= Math.floor(L.length / hop); i++) { let s = 0; for (let k = 0; k < 8; k++) s += energy[i + k]!; best = Math.max(best, s / w); }
  return -0.691 + 10 * Math.log10(best || 1e-12);
}
