/**
 * From rendered audio to finished files: loudness, then WAV / FLAC / MP3. Pure, so it runs in the
 * encoding worker (src/workers/encode-worker.ts), in tests, and on the page if workers are blocked.
 */
import { zipSync } from "fflate";
import type { AudioTags } from "../../shared/audio-tags";
import { quantizeAll, type Dither } from "../../shared/dither";
import { encodeFlac } from "../../shared/flac";
import { masterTo, normalizePeak, type Mastered } from "../../shared/limiter";
import { measureLoudness, type Loudness } from "../../shared/loudness";
import { encodeMp3 } from "../../shared/mp3";
import { encodeWav, type BitDepth, type WavExtras } from "../../shared/wav";

export type AudioFormat = "wav" | "flac" | "mp3";
export type LoudnessGoal = { kind: "off" } | { kind: "peak"; peakDb: number } | { kind: "lufs"; lufs: number; ceilingDb: number };

export interface EncodeJob {
  kind: "encode";
  data: Float32Array[];
  sampleRate: number;
  formats: AudioFormat[];
  /** WAV; FLAC has no float, so 32 becomes 24 there */
  bitDepth: BitDepth;
  mp3Kbps: number;
  dither: Dither;
  loudness: LoudnessGoal;
  tags: AudioTags;
  markers?: WavExtras["markers"];
  loop?: WavExtras["loop"];
  /** the end runs straight into the start: the limiter must see it that way too */
  seamless?: boolean;
}
export interface ZipJob { kind: "zip"; files: Array<{ name: string; data: ArrayBuffer }> }

export interface EncodedFile { format: AudioFormat; mime: string; data: ArrayBuffer }
export interface EncodeResult {
  files: EncodedFile[];
  before: Loudness;
  after: Loudness;
  /** the most the limiter ever turned down */
  limitedDb: number;
  /** peaks over full scale were cut off in a file that can't hold them */
  clipped: boolean;
}
export type EncodeProgress = (stage: string, done: number) => void;

export const MIME: Record<AudioFormat, string> = { wav: "audio/wav", flac: "audio/flac", mp3: "audio/mpeg" };
const buffer = (b: Uint8Array): ArrayBuffer => (b.byteLength === b.buffer.byteLength ? b.buffer : b.slice().buffer) as ArrayBuffer;

export function runEncode(job: EncodeJob, onProgress: EncodeProgress = () => {}): EncodeResult {
  const { sampleRate, tags } = job;
  onProgress(job.loudness.kind === "off" ? "Measuring loudness" : "Setting loudness", 0);
  const m = master(job, (d) => onProgress("Setting loudness", d));
  const files: EncodedFile[] = [];
  for (const format of job.formats) {
    const step = (d: number) => onProgress(`Writing ${format.toUpperCase()}`, d);
    step(0);
    let data: ArrayBuffer;
    if (format === "wav") {
      data = encodeWav(m.data, sampleRate, job.bitDepth, { dither: job.dither, tags, markers: job.markers, loop: job.loop });
    } else if (format === "flac") {
      const bitDepth = job.bitDepth === 16 ? 16 : 24;
      data = buffer(encodeFlac(quantizeAll(m.data, bitDepth, job.dither), { sampleRate, bitDepth, tags, onProgress: step }));
    } else {
      const half = sampleRate > 48000;
      data = buffer(encodeMp3(half ? m.data.map(halveRate) : m.data, { sampleRate: half ? sampleRate / 2 : sampleRate, bitrate: job.mp3Kbps, tags, onProgress: step }));
    }
    files.push({ format, mime: MIME[format], data });
  }
  const over = m.after.samplePeak > 0.0005;
  return { files, before: m.before, after: m.after, limitedDb: m.reductionDb, clipped: over && job.formats.some((f) => f !== "wav" || job.bitDepth !== 32) };
}

function master(job: EncodeJob, onStep: (d: number) => void): Mastered {
  const { data, sampleRate, loudness: goal } = job, n = data[0]?.length ?? 0;
  if (goal.kind === "off" || !n) { const l = measureLoudness(data, sampleRate); return { data, before: l, after: l, reductionDb: 0, gainDb: 0 }; }
  if (goal.kind === "peak") return normalizePeak(data, sampleRate, goal.peakDb);
  if (!job.seamless) return masterTo(data, sampleRate, goal.lufs, goal.ceilingDb, onStep);
  // let the limiter hear the loop come round: a lap (or a few seconds) before and after, then keep the middle
  const lap = Math.min(n, sampleRate * 30);
  const round = data.map((x) => { const y = new Float32Array(n + 2 * lap); y.set(x.subarray(n - lap)); y.set(x, lap); y.set(x.subarray(0, lap), lap + n); return y; });
  const m = masterTo(round, sampleRate, goal.lufs, goal.ceilingDb, onStep);
  const kept = m.data.map((x) => x.slice(lap, lap + n));
  return { ...m, data: kept, before: measureLoudness(data, sampleRate), after: measureLoudness(kept, sampleRate) };
}

const HALF: Float64Array = (() => { // half-band low-pass, 127 taps: flat to 20 kHz when halving 88.2 or 96 kHz
  const h = new Float64Array(127);
  let sum = 0;
  for (let i = 0; i < 127; i++) {
    const t = i - 63, s = t ? Math.sin((Math.PI * t) / 2) / (Math.PI * t) : 0.5, w = 0.42 + 0.5 * Math.cos((Math.PI * t) / 64) + 0.08 * Math.cos((2 * Math.PI * t) / 64);
    sum += h[i] = s * w;
  }
  return h.map((v) => v / sum);
})();

export function halveRate(x: Float32Array): Float32Array {
  const out = new Float32Array(Math.ceil(x.length / 2));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    for (let k = 0; k < 127; k++) s += HALF[k]! * (x[i * 2 + k - 63] ?? 0);
    out[i] = s;
  }
  return out;
}

/** Audio doesn't get smaller in a zip, so it is stored as it is: fast, and nothing to go wrong. */
export const runZip = (job: ZipJob): ArrayBuffer => buffer(zipSync(Object.fromEntries(job.files.map((f) => [f.name, new Uint8Array(f.data)])), { level: 0 }));

/** Bytes a file will take; FLAC is a typical figure, the others are exact but for the tags. */
export function estimateSize(format: AudioFormat, seconds: number, o: { sampleRate: number; bitDepth: BitDepth; mp3Kbps: number }): number {
  if (format === "mp3") return seconds * o.mp3Kbps * 125;
  const wav = (bits: number) => (seconds * o.sampleRate * 2 * bits) / 8;
  return format === "wav" ? wav(o.bitDepth) : wav(o.bitDepth === 16 ? 16 : 24) * 0.62;
}
