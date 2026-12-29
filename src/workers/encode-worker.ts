/// <reference lib="webworker" />
/** Loudness, encoding and zipping off the page's thread. One worker per job; cancelling ends the worker. */
import { runEncode, runZip, type EncodeJob, type ZipJob } from "../audio/encode";

const post = (message: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(message, transfer);

self.onmessage = (e: MessageEvent<EncodeJob | ZipJob>) => {
  try {
    if (e.data.kind === "zip") { const result = runZip(e.data); return post({ result }, [result]); }
    const result = runEncode(e.data, (stage, done) => post({ stage, done }));
    post({ result }, result.files.map((f) => f.data));
  } catch (err) {
    post({ error: err instanceof Error ? err.message : String(err) });
  }
};
