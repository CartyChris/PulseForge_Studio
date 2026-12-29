/** Runs an encoding job in its worker. Aborting stops the work at once. */
import type { EncodeJob, EncodeProgress, EncodeResult, ZipJob } from "../audio/encode";

interface Options { onProgress?: EncodeProgress; signal?: AbortSignal }

function run<T>(job: EncodeJob | ZipJob, here: () => Promise<T>, opts: Options): Promise<T> {
  let worker: Worker;
  try {
    worker = new Worker(new URL("./encode-worker.ts", import.meta.url), { type: "module" });
  } catch {
    return here(); // a page that forbids workers
  }
  return new Promise<T>((resolve, reject) => {
    const end = (fn: () => void) => { worker.terminate(); opts.signal?.removeEventListener("abort", abort); fn(); };
    const abort = () => end(() => reject(new DOMException("Cancelled", "AbortError")));
    if (opts.signal?.aborted) return abort();
    opts.signal?.addEventListener("abort", abort);
    let alive = false;
    worker.onmessage = (e: MessageEvent<{ stage?: string; done?: number; result?: T; error?: string }>) => {
      alive = true;
      const { stage, done, result, error } = e.data;
      if (error !== undefined) end(() => reject(new Error(error)));
      else if (result !== undefined) end(() => resolve(result));
      else opts.onProgress?.(stage ?? "", done ?? 0);
    };
    worker.onerror = (e) => end(() => (alive ? reject(new Error(e.message || "The export worker stopped")) : resolve(here())));
    worker.postMessage(job); // copied, not transferred: if the worker can't start, the audio is still here
  });
}

export const encodeInWorker = (job: EncodeJob, opts: Options = {}): Promise<EncodeResult> => run(job, async () => (await import("../audio/encode")).runEncode(job, opts.onProgress), opts);
export const zipInWorker = (job: ZipJob, opts: Options = {}): Promise<ArrayBuffer> => run(job, async () => (await import("../audio/encode")).runZip(job), opts);
