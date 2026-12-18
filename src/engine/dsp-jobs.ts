/** Heavy one-off audio work (stretching, splitting), run in a worker so the studio keeps playing. */
import type { SplitStems } from "./stem-split";
import { runJob, type DspJob } from "./dsp-work";

/** Runs the job; aborting stops the work itself. Falls back to this thread where workers are blocked. */
export function runDsp<T extends Float32Array[] | SplitStems>(job: DspJob, opts: { onProgress?: (p: number) => void; signal?: AbortSignal } = {}): Promise<T> {
  let worker: Worker;
  try {
    worker = new Worker(new URL("./dsp.worker.ts", import.meta.url), { type: "module" });
  } catch {
    return Promise.resolve().then(() => runJob(job, opts.onProgress) as T);
  }
  return new Promise<T>((resolve, reject) => {
    const end = (fn: () => void) => { worker.terminate(); opts.signal?.removeEventListener("abort", abort); fn(); };
    const abort = () => end(() => reject(new DOMException("Cancelled", "AbortError")));
    if (opts.signal?.aborted) return abort();
    opts.signal?.addEventListener("abort", abort);
    let alive = false;
    worker.onmessage = (e: MessageEvent<{ progress?: number; result?: T; error?: string }>) => {
      alive = true;
      if (e.data.result) end(() => resolve(e.data.result!));
      else if (e.data.error) end(() => reject(new Error(e.data.error)));
      else opts.onProgress?.(e.data.progress ?? 0);
    };
    // never started (a page that forbids workers): do it here. Died part-way: say so
    worker.onerror = (e) => end(() => (alive ? reject(new Error(e.message || "The audio worker stopped")) : resolve(Promise.resolve().then(() => runJob(job, opts.onProgress) as T))));
    worker.postMessage(job);
  });
}
