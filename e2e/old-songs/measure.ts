/**
 * Measures a song's mix and every part of it. Runs in the page and needs nothing of the app but renderProject, so the same
 * code ran in the version these songs were made with (3921d33) to give the numbers in then.json.
 */
export interface Sound { /** BS.1770 loudness, not gated */ lufs: number; peak: number; /** dB: under 120 Hz, to 500, to 2k, to 6k, above */ bands: number[] }

export async function measureSong(project: any): Promise<{ mix: Sound; parts: Record<string, Sound> }> {
  const pf = (window as any).__pulseforge, RATE = 48000, N = 4096, EDGES = [120, 500, 2000, 6000];
  const db = (x: number) => (x > 1e-14 ? +(10 * Math.log10(x)).toFixed(1) : -140);
  const fft = (re: Float64Array, im: Float64Array) => {
    for (let i = 1, j = 0; i < N; i++) { let b = N >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; [im[i], im[j]] = [im[j]!, im[i]!]; } }
    for (let len = 2; len <= N; len <<= 1) for (let k = 0; k < len / 2; k++) {
      const c = Math.cos((-2 * Math.PI * k) / len), s = Math.sin((-2 * Math.PI * k) / len);
      for (let i = k; i < N; i += len) { const q = i + len / 2, tr = re[q]! * c - im[q]! * s, ti = re[q]! * s + im[q]! * c; re[q] = re[i]! - tr; im[q] = im[i]! - ti; re[i] = re[i]! + tr; im[i] = im[i]! + ti; }
    }
  };
  /** the ear's weighting, at 48 kHz */
  const weighted = (x: Float32Array) => {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0, sum = 0;
    for (let i = 0; i < x.length; i++) {
      const v = x[i]!, y = 1.53512485958697 * v - 2.69169618940638 * x1 + 1.19839281085285 * x2 + 1.69065929318241 * y1 - 0.73248077421585 * y2;
      const z = y - 2 * y1 + y2 + 1.99004745483398 * z1 - 0.99007225036621 * z2;
      x2 = x1; x1 = v; y2 = y1; y1 = y; z2 = z1; z1 = z; sum += z * z;
    }
    return sum / x.length;
  };
  const sound = async (p: any, only?: string): Promise<Sound> => {
    const r = await pf.renderProject(p, () => null, { sampleRate: RATE, tailSec: 0, ...(only ? { onlySources: new Set([only]) } : {}) }, "old-songs");
    const [a, b] = r.channelData as [Float32Array, Float32Array], bands = [0, 0, 0, 0, 0];
    let peak = 0, frames = 0;
    for (const x of [a, b]) for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]!));
    for (let at = 0; at + N <= a.length; at += N, frames++) {
      const re = new Float64Array(N), im = new Float64Array(N);
      for (let i = 0; i < N; i++) { const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N); re[i] = a[at + i]! * w; im[i] = b[at + i]! * w; }
      fft(re, im);
      for (let k = 1; k < N / 2; k++) { const e = EDGES.findIndex((hz) => (k * RATE) / N < hz); bands[e < 0 ? 4 : e]! += re[k]! ** 2 + im[k]! ** 2 + re[N - k]! ** 2 + im[N - k]! ** 2; }
    }
    return { lufs: +(db(weighted(a) + weighted(b)) - 0.7).toFixed(1), peak: db(peak * peak), bands: bands.map((e) => db(e / frames / N / N)) };
  };
  const mix = await sound(project), bare = structuredClone(project), parts: Record<string, Sound> = {};
  for (const m of bare.mixer.channels) if (m.kind === "master") m.effects = [];
  for (const c of bare.channels) { const s = await sound(bare, c.id); if (s.lufs > -60) parts[c.name] = s; }
  return { mix, parts };
}
