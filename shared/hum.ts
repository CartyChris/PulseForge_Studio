/**
 * Hum-to-melody: YIN pitch tracking + note segmentation, pure functions (no Web Audio here, so
 * they run in tests). The UI records the mic into a Float32Array and calls `humToNotes`.
 *
 * YIN (de Cheveigné & Kawahara 2002): difference function, cumulative-mean normalisation, first
 * dip under the threshold, parabolic interpolation. Range 70–1000 Hz covers hummed and sung voice.
 */
import { SCALES, NOTE_NAMES, TICKS_PER_STEP } from "./time";

export interface HumNote { pitch: number; startTick: number; lengthTicks: number; velocity: number }

/** Fundamental frequency of one frame in Hz, or 0 when unvoiced / too quiet. */
export function yinPitch(frame: Float32Array, sampleRate: number, threshold = 0.15, minHz = 70, maxHz = 1000): number {
  const n = frame.length;
  let energy = 0;
  for (let i = 0; i < n; i++) energy += frame[i]! * frame[i]!;
  if (Math.sqrt(energy / n) < 0.01) return 0; // silence gate (RMS ≈ -40 dBFS)
  const maxTau = Math.min(Math.floor(sampleRate / minHz), Math.floor(n / 2));
  const minTau = Math.max(2, Math.floor(sampleRate / maxHz));
  const d = new Float32Array(maxTau + 1);
  for (let tau = 1; tau <= maxTau; tau++) {
    let sum = 0;
    for (let i = 0; i < n - maxTau; i++) {
      const diff = frame[i]! - frame[i + tau]!;
      sum += diff * diff;
    }
    d[tau] = sum;
  }
  // cumulative mean normalised difference
  let running = 0;
  const cmnd = new Float32Array(maxTau + 1);
  cmnd[0] = 1;
  for (let tau = 1; tau <= maxTau; tau++) {
    running += d[tau]!;
    cmnd[tau] = running > 0 ? (d[tau]! * tau) / running : 1;
  }
  let tau = -1;
  for (let t = minTau; t <= maxTau; t++) {
    if (cmnd[t]! < threshold) {
      while (t + 1 <= maxTau && cmnd[t + 1]! < cmnd[t]!) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) return 0;
  // parabolic interpolation for sub-sample accuracy
  const x0 = tau > 1 ? cmnd[tau - 1]! : cmnd[tau]!;
  const x2 = tau < maxTau ? cmnd[tau + 1]! : cmnd[tau]!;
  const denom = 2 * (2 * cmnd[tau]! - x2 - x0);
  const better = denom !== 0 ? tau + (x2 - x0) / denom : tau;
  return sampleRate / better;
}

export const hzToMidi = (hz: number) => 69 + 12 * Math.log2(hz / 440);

/** Snap a (fractional) MIDI pitch to the nearest note of key/scale. */
export function snapMidi(midi: number, key: string, scale: string): number {
  const root = Math.max(0, NOTE_NAMES.indexOf(key as (typeof NOTE_NAMES)[number]));
  const steps = SCALES[scale] ?? SCALES["minor"]!;
  const r = Math.round(midi);
  let best = r;
  let bestDist = Infinity;
  for (let c = r - 6; c <= r + 6; c++) {
    if (!steps.includes((((c - root) % 12) + 12) % 12)) continue;
    const dist = Math.abs(c - midi);
    if (dist < bestDist) { bestDist = dist; best = c; }
  }
  return best;
}

/** Pitch track for a whole recording: one value (fractional MIDI, or NaN when unvoiced) per hop. */
export function pitchTrack(samples: Float32Array, sampleRate: number, frameSize = 2048, hop = 512): number[] {
  const out: number[] = [];
  for (let start = 0; start + frameSize <= samples.length; start += hop) {
    const hz = yinPitch(samples.subarray(start, start + frameSize), sampleRate);
    out.push(hz > 0 ? hzToMidi(hz) : NaN);
  }
  // 5-point median over voiced frames kills octave blips without smearing note changes
  return out.map((v, i) => {
    if (Number.isNaN(v)) return v;
    const win = out.slice(Math.max(0, i - 2), i + 3).filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
    return win[Math.floor(win.length / 2)]!;
  });
}

/**
 * Turn a pitch track into quantized notes on the step grid, snapped to key/scale. Notes shorter
 * than a 16th are dropped (breaths, consonants); repeated same-pitch notes split only at gaps.
 */
export function trackToNotes(track: number[], hopSec: number, bpm: number, key: string, scale: string, maxSteps = 64): HumNote[] {
  const secPerStep = 60 / bpm / 4;
  const notes: HumNote[] = [];
  let cur: { pitch: number; from: number; to: number; sum: number; n: number } | null = null;
  const flush = () => {
    if (!cur) return;
    const startStep = Math.round((cur.from * hopSec) / secPerStep);
    const endStep = Math.round(((cur.to + 1) * hopSec) / secPerStep);
    const len = endStep - startStep;
    if (len >= 1 && startStep < maxSteps) {
      notes.push({ pitch: snapMidi(cur.sum / cur.n, key, scale), startTick: startStep * TICKS_PER_STEP, lengthTicks: Math.min(len, maxSteps - startStep) * TICKS_PER_STEP, velocity: 0.8 });
    }
    cur = null;
  };
  track.forEach((m, i) => {
    if (Number.isNaN(m)) return flush();
    if (cur && Math.abs(m - cur.sum / cur.n) < 0.7) { cur.to = i; cur.sum += m; cur.n++; return; }
    flush();
    cur = { pitch: m, from: i, to: i, sum: m, n: 1 };
  });
  flush();
  // merge notes that quantized onto the same start (keep the longer)
  const byStart = new Map<number, HumNote>();
  for (const n of notes) {
    const had = byStart.get(n.startTick);
    if (!had || n.lengthTicks > had.lengthTicks) byStart.set(n.startTick, n);
  }
  const out = [...byStart.values()].sort((a, b) => a.startTick - b.startTick);
  for (let i = 0; i < out.length - 1; i++) {
    const next = out[i + 1]!;
    if (out[i]!.startTick + out[i]!.lengthTicks > next.startTick) out[i]!.lengthTicks = Math.max(TICKS_PER_STEP, next.startTick - out[i]!.startTick);
  }
  return out;
}

export function humToNotes(samples: Float32Array, sampleRate: number, bpm: number, key: string, scale: string, maxSteps = 64): HumNote[] {
  const hop = 512;
  return trackToNotes(pitchTrack(samples, sampleRate, 2048, hop), hop / sampleRate, bpm, key, scale, maxSteps);
}
