/**
 * Beat Brain — heuristic, seeded beat & melody generation.
 *
 * The core lives in Rust (wasm/beat-brain, compiled to public/wasm/beat-brain.wasm, 24 KB). This file
 * is its line-for-line TypeScript mirror, used when WebAssembly is unavailable and as the reference
 * the parity test (beat-brain.test.ts) checks the WASM build against: same seed ⇒ identical output.
 * Integer-only arithmetic on both sides (Rust `/` truncates → Math.trunc here).
 *
 * Each call samples `candidates` beats/melodies from style priors and keeps the one that scores best
 * on musical heuristics — random, but curated.
 */
export const ROLES = 6; // kick, snare, hat-closed, hat-open, perc, clap
export const ROLE_NAMES = ["kick", "snare", "hat-closed", "hat-open", "perc", "clap"] as const;
export const MAX_STEPS = 64;
export const MAX_NOTES = 256;
export const BRAIN_STYLES = ["trap", "boom-bap", "house", "drill", "lofi", "dnb", "afrobeats", "techno"] as const;
export type BrainStyle = (typeof BRAIN_STYLES)[number];

const td = Math.trunc;

export class Rng {
  private s: number;
  constructor(seed: number) {
    const s = ((seed >>> 0) ^ 0x9e3779b9) >>> 0;
    this.s = s === 0 ? 1 : s;
  }
  next(): number {
    let x = this.s;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.s = x >>> 0;
    return this.s;
  }
  /** uniform in 0..n, high bits of a 32×20-bit product (exact in doubles) */
  below(n: number): number {
    return Math.floor((this.next() * n) / 4294967296);
  }
}

// prettier-ignore
export const PRIORS: number[][][] = [
  [[1000,0,120,250,0,0,350,120,0,0,550,100,0,250,120,0],[0,0,0,0,0,0,0,0,1000,0,0,0,0,0,0,60],[900,300,900,300,900,300,900,450,900,300,900,300,900,450,900,500],[0,0,0,0,0,0,0,80,0,0,0,0,0,0,0,180],[0,0,0,90,0,0,0,0,0,0,0,140,0,0,0,0],[0,0,0,0,0,0,0,0,700,0,0,0,0,0,0,0]],
  [[1000,0,80,0,0,0,0,300,0,0,800,250,0,0,150,0],[0,0,0,0,1000,0,0,120,0,0,0,0,1000,0,0,150],[800,0,800,0,800,0,800,0,800,0,800,0,800,0,800,120],[0,0,0,0,0,0,0,0,0,0,0,0,0,0,150,0],[0,0,0,0,0,0,180,0,0,0,0,0,0,0,0,200],[0,0,0,0,300,0,0,0,0,0,0,0,300,0,0,0]],
  [[1000,0,0,0,1000,0,0,0,1000,0,0,0,1000,0,0,80],[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0,0,500,0,0,0,500,0,0,0,500,0,0,0,500,0],[0,0,950,0,0,0,950,0,0,0,950,0,0,0,950,0],[0,0,0,250,0,0,0,0,0,250,0,0,0,0,0,250],[0,0,0,0,1000,0,0,0,0,0,0,0,1000,0,0,0]],
  [[1000,0,0,350,0,0,450,0,0,0,0,0,0,400,350,0],[0,0,0,0,0,0,0,0,1000,0,0,0,0,0,0,0],[900,0,700,500,900,0,750,500,900,0,700,500,900,0,750,500],[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0,0,0,450,0,0,0,0],[0,0,0,0,0,0,0,0,0,0,0,0,600,0,0,0]],
  [[1000,0,0,0,0,0,0,250,0,0,700,0,0,0,0,0],[0,0,0,0,1000,0,0,0,0,0,0,0,1000,0,0,100],[700,0,600,0,700,0,600,0,700,0,600,0,700,0,600,0],[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,200,0,0,0,0,0,0,0,200],[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],
  [[1000,0,0,0,0,0,0,0,0,0,1000,0,0,0,200,0],[0,0,0,0,1000,0,0,0,0,0,0,0,1000,0,0,200],[900,0,900,0,900,0,900,0,900,0,900,0,900,0,900,0],[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,300,0,300,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],
  [[1000,0,0,700,0,0,0,0,1000,0,0,600,0,0,0,0],[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[800,0,800,600,800,0,800,600,800,0,800,600,800,0,800,600],[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0,0,0,800,0,0,700,0,0,0,800,0,0,700,0,0],[0,0,0,0,0,0,0,0,900,0,0,0,0,0,0,0]],
  [[1000,0,0,0,1000,0,0,0,1000,0,0,0,1000,0,0,0],[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[500,0,1000,0,500,0,1000,0,500,0,1000,0,500,0,1000,0],[0,0,600,0,0,0,600,0,0,0,600,0,0,0,600,0],[0,300,0,0,0,300,0,0,0,300,0,0,0,300,0,0],[0,0,0,0,700,0,0,0,0,0,0,0,700,0,0,0]],
];

const clampI = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export function sampleBeat(style: number, steps: number, density: number, complexity: number, rng: Rng, out: Uint8Array): void {
  out.fill(0);
  const bars = td(steps / 16);
  const pri = PRIORS[style % 8]!;
  for (let bar = 0; bar < bars; bar++) {
    const last = bar + 1 === bars && bars > 1;
    for (let r = 0; r < ROLES; r++) {
      for (let s = 0; s < 16; s++) {
        const p = pri[r]![s]!;
        const i = r * steps + bar * 16 + s;
        let q = p >= 1000 ? 1000 : clampI(td((p * (50 + density)) / 100), 0, 990);
        if (p < 1000 && bar > 0) q = clampI(q + td(((complexity - 50) * q) / 400), 0, 990);
        if (last && s >= 12 && (r === 1 || r === 4) && p < 1000) q = clampI(q + complexity * 4, 0, 900);
        if (q > 0 && rng.below(1000) < q) {
          const accent = s % 4 === 0 ? 104 : s % 2 === 0 ? 88 : 70;
          const ghost = p < 250 && p < 1000;
          const v = ghost ? 38 + rng.below(18) : accent + rng.below(20);
          out[i] = clampI(v, 1, 127);
        }
      }
    }
    for (let s = 0; s < 16; s++) if (out[3 * steps + bar * 16 + s]! > 0) out[2 * steps + bar * 16 + s] = 0;
    if (style !== 2 && style !== 7) {
      for (let s = 0; s < 16; s++) {
        const k = bar * 16 + s;
        if (out[steps + k]! > 0 && pri[1]![s]! >= 1000 && pri[0]![s]! < 1000) out[k] = 0;
      }
    }
  }
}

export function scoreBeat(style: number, steps: number, density: number, complexity: number, b: Uint8Array): number {
  const bars = td(steps / 16);
  let hits = 0, sync = 0, clash = 0, pickup = 0;
  for (let i = 0; i < ROLES * steps; i++) if (b[i]! > 0) hits++;
  for (let s = 0; s < steps; s++) {
    const k = b[s]! > 0;
    const sn = b[steps + s]! > 0 || b[5 * steps + s]! > 0;
    if ((k || sn) && s % 2 === 1) sync++;
    if (k && sn && style !== 2 && style !== 7) clash++;
    if (sn && s > 0 && b[s - 1]! > 0) pickup++;
  }
  const targetHits = bars * (14 + td(density / 4) + td(complexity / 10));
  const targetSync = bars * td(complexity / 25);
  let v = 0;
  if (bars > 1) {
    for (let r = 0; r < ROLES; r++) for (let bar = 1; bar < bars; bar++) for (let s = 0; s < 16; s++) {
      if ((b[r * steps + s]! > 0) !== (b[r * steps + bar * 16 + s]! > 0)) v++;
    }
  }
  const targetVar = (bars - 1) * (1 + td(complexity / 20));
  return -(Math.abs(hits - targetHits) * 3 + Math.abs(sync - targetSync) * 4 + clash * 6 + Math.abs(v - targetVar) * 2) + Math.min(pickup, bars) * 2;
}

export function generateBeatTS(style: number, stepsIn: number, seed: number, densityIn: number, complexityIn: number, candidates: number): Uint8Array {
  const steps = clampI(td(stepsIn / 16), 1, MAX_STEPS / 16) * 16;
  const st = style % 8, density = Math.min(densityIn, 100), complexity = Math.min(complexityIn, 100);
  const rng = new Rng(seed);
  const cand = new Uint8Array(ROLES * steps);
  const best = new Uint8Array(ROLES * steps);
  let bestScore = -Infinity;
  for (let c = 0; c < clampI(candidates, 1, 512); c++) {
    sampleBeat(st, steps, density, complexity, rng, cand);
    const sc = scoreBeat(st, steps, density, complexity, cand);
    if (sc > bestScore) { bestScore = sc; best.set(cand); }
  }
  return best;
}

// ───────────── melodies ─────────────
type W = ReadonlyArray<readonly [number, number]>;
const MEL_STEP_W: W = [[0, 120], [1, 260], [-1, 300], [2, 130], [-2, 150], [3, 50], [-3, 50], [4, 25], [-4, 25]];
const BASS_DEG_W: W = [[0, 520], [4, 170], [7, 90], [2, 80], [5, 80], [-3, 60]];
function weighted(rng: Rng, w: W): number {
  let total = 0;
  for (const x of w) total += x[1];
  let r = rng.below(total);
  for (const x of w) { if (r < x[1]) return x[0]; r -= x[1]; }
  return w[0]![0];
}
export function scalePcs(mask: number): number[] {
  const pcs: number[] = [];
  for (let pc = 0; pc < 12; pc++) if (mask & (1 << pc)) pcs.push(pc);
  return pcs.length ? pcs : [0];
}
function degreeToMidi(d: number, pcs: number[], base: number): number {
  const n = pcs.length;
  const oct = d >= 0 ? td(d / n) : -td((-d + n - 1) / n);
  return base + 12 * oct + pcs[d - oct * n]!;
}
type N4 = [number, number, number, number];
function sampleMelody(mode: number, steps: number, density: number, rng: Rng): N4[] {
  const bars = Math.max(1, td(steps / 16));
  const on: boolean[] = new Array(16).fill(false);
  for (let s = 0; s < 16; s++) {
    const p = mode === 1
      ? (s % 8 === 0 ? 1000 : s % 4 === 0 ? 450 : s % 2 === 0 ? 220 : 90)
      : (s % 4 === 0 ? 720 : s % 2 === 0 ? 430 : 160);
    const q = p >= 1000 ? 1000 : clampI(td((p * (50 + density)) / 100), 0, 980);
    on[s] = rng.below(1000) < q;
  }
  on[0] = true;
  const motif = new Array(16).fill(0);
  let d = mode === 1 ? 0 : weighted(rng, [[0, 400], [2, 300], [4, 300]]);
  for (let s = 0; s < 16; s++) {
    if (!on[s]) continue;
    if (s > 0) {
      if (mode === 1) d = weighted(rng, BASS_DEG_W);
      else {
        let step = weighted(rng, MEL_STEP_W);
        if (s < 8 && step < 0 && rng.below(100) < 30) step = -step;
        if (s >= 8 && step > 0 && rng.below(100) < 30) step = -step;
        d = clampI(d + step, -3, 10);
      }
    }
    motif[s] = d;
  }
  const shift = weighted(rng, [[0, 300], [1, 250], [2, 250], [-1, 200]]);
  const notes: N4[] = [];
  for (let bar = 0; bar < bars; bar++) {
    const phase = bar % 4;
    for (let s = 0; s < 16; s++) {
      if (!on[s] || notes.length >= MAX_NOTES) continue;
      let deg = motif[s];
      if (mode === 0) {
        if (phase === 1) { deg += shift; if (s >= 12 && rng.below(100) < 50) deg += weighted(rng, MEL_STEP_W); }
        if (phase === 3 && s >= 12) deg = motif[s] >= 3 ? 4 : 2;
      } else if (phase === 3 && s >= 12 && rng.below(100) < 50) {
        deg = 4;
      }
      deg = clampI(deg, -3, 12);
      let len = 1;
      while (s + len < 16 && !on[s + len] && len < (mode === 1 ? 8 : 4)) len++;
      const vel = (s % 4 === 0 ? 100 : 80) + rng.below(20);
      notes.push([bar * 16 + s, len, deg, vel]);
    }
  }
  if (mode === 0 && notes.length) { const l = notes[notes.length - 1]!; l[2] = l[2] >= 4 ? 7 : 0; }
  return notes;
}
function scoreMelody(mode: number, steps: number, density: number, notes: N4[]): number {
  const n = notes.length;
  if (!n) return -Infinity;
  const bars = Math.max(1, td(steps / 16));
  let stepwise = 0, leaps = 0, repeats = 0, run = 0, lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) {
    lo = Math.min(lo, notes[i]![2]); hi = Math.max(hi, notes[i]![2]);
    if (i > 0) {
      const iv = Math.abs(notes[i]![2] - notes[i - 1]![2]);
      if (iv === 1 || iv === 2) stepwise++;
      if (iv >= 4) leaps++;
      if (iv === 0) { run++; if (run >= 2) repeats++; } else run = 0;
    }
  }
  const range = hi - lo;
  const targetN = bars * (mode === 1 ? 3 + td(density / 25) : 4 + td(density / 16));
  if (mode === 1) {
    // a bassline leans on the root (about 55%) but must move: maximising roots alone
    // converged on one repeated note in 98% of rolls
    const roots = notes.filter((x) => x[2] % 7 === 0).length;
    const distinct = new Set(notes.map((x) => x[2])).size;
    return -Math.abs(n - targetN) * 3 - Math.abs(roots - td((n * 55) / 100)) * 3 - leaps - Math.max(range - 7, 0) * 3 - Math.abs(distinct - 3) * 4 - repeats * 2;
  }
  const targetStep = td((n * 6) / 10);
  return -Math.abs(n - targetN) * 3 - Math.abs(stepwise - targetStep) * 2 - leaps * 3 - repeats * 4 - Math.abs(range - 7) * 2;
}
export interface BrainNote { step: number; len: number; midi: number; vel: number }
export function generateMelodyTS(mode: number, scaleMask: number, root: number, baseMidi: number, stepsIn: number, seed: number, densityIn: number, candidates: number): BrainNote[] {
  const steps = clampI(td(stepsIn / 16), 1, MAX_STEPS / 16) * 16;
  const density = Math.min(densityIn, 100);
  const pcs = scalePcs(scaleMask & 0xfff);
  const rng = new Rng((seed ^ 0x51ed270b) >>> 0);
  let best: N4[] = [];
  let bestScore = -Infinity;
  for (let c = 0; c < clampI(candidates, 1, 512); c++) {
    const cand = sampleMelody(mode, steps, density, rng);
    const sc = scoreMelody(mode, steps, density, cand);
    if (sc > bestScore) { bestScore = sc; best = cand; }
  }
  const base = baseMidi + (root % 12);
  return best.map(([step, len, deg, vel]) => ({ step, len, midi: clampI(degreeToMidi(deg, pcs, base), 0, 127), vel: clampI(vel, 1, 127) }));
}

// ───────────── WASM loader (falls back to the mirror) ─────────────
interface BrainExports {
  memory: WebAssembly.Memory;
  bb_generate_beat(style: number, steps: number, seed: number, density: number, complexity: number, candidates: number): number;
  bb_generate_melody(mode: number, mask: number, root: number, base: number, steps: number, seed: number, density: number, candidates: number): number;
  bb_notes_ptr(): number;
  bb_version(): number;
}
let wasm: BrainExports | null = null;
let loading: Promise<BrainExports | null> | null = null;

export function instantiateBrain(bytes: BufferSource): Promise<BrainExports> {
  return WebAssembly.instantiate(bytes, {}).then((r) => r.instance.exports as unknown as BrainExports);
}
/** Load the Rust/WASM core once; resolves null (→ TypeScript mirror) if WebAssembly is unavailable. */
export function loadBeatBrain(url = `${import.meta.env?.BASE_URL ?? "/"}wasm/beat-brain.wasm`): Promise<BrainExports | null> {
  if (wasm) return Promise.resolve(wasm);
  if (!loading) {
    loading = (async () => {
      try {
        if (typeof WebAssembly === "undefined") return null;
        const res = await fetch(url);
        if (!res.ok) return null;
        wasm = await instantiateBrain(await res.arrayBuffer());
        return wasm;
      } catch { return null; }
    })();
  }
  return loading;
}
export function useWasmBrain(exports: BrainExports | null): void { wasm = exports; }
export const brainBackend = (): "wasm" | "typescript" => (wasm ? "wasm" : "typescript");

export function generateBeat(style: number, steps: number, seed: number, density: number, complexity: number, candidates = 128): Uint8Array {
  const n = clampI(td(steps / 16), 1, MAX_STEPS / 16) * 16;
  if (wasm) {
    const ptr = wasm.bb_generate_beat(style, n, seed >>> 0, density, complexity, candidates);
    return new Uint8Array(wasm.memory.buffer, ptr, ROLES * n).slice();
  }
  return generateBeatTS(style, n, seed >>> 0, density, complexity, candidates);
}
export function generateMelody(mode: 0 | 1, scaleMask: number, root: number, baseMidi: number, steps: number, seed: number, density: number, candidates = 128): BrainNote[] {
  if (wasm) {
    const count = wasm.bb_generate_melody(mode, scaleMask, root, baseMidi, steps, seed >>> 0, density, candidates);
    const b = new Uint8Array(wasm.memory.buffer, wasm.bb_notes_ptr(), count * 4);
    const out: BrainNote[] = [];
    for (let i = 0; i < count; i++) out.push({ step: b[i * 4]!, len: b[i * 4 + 1]!, midi: b[i * 4 + 2]!, vel: b[i * 4 + 3]! });
    return out;
  }
  return generateMelodyTS(mode, scaleMask, root, baseMidi, steps, seed >>> 0, density, candidates);
}
export function scaleMask(pcs: readonly number[]): number {
  let m = 0;
  for (const pc of pcs) m |= 1 << (((pc % 12) + 12) % 12);
  return m;
}
