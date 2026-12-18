/** What the audio worker can do. Kept apart from dsp-jobs.ts so the worker never bundles the code that starts it. */
import { splitStems, type SplitStems } from "./stem-split";
import { warp } from "./chop";

export type DspJob =
  | { op: "warp"; channels: Float32Array[]; rate: number; stretch: number; semitones: number }
  | { op: "split"; channels: Float32Array[]; rate: number };

export function runJob(job: DspJob, onProgress?: (p: number) => void): Float32Array[] | SplitStems {
  return job.op === "warp" ? warp(job.channels, job.rate, job.stretch, job.semitones) : splitStems(job.channels, job.rate, onProgress);
}
