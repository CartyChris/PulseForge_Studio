import { runJob, type DspJob } from "./dsp-work";

self.onmessage = (e: MessageEvent<DspJob>) => {
  try {
    const result = runJob(e.data, (progress) => self.postMessage({ progress }));
    const channels = (Array.isArray(result) ? result : Object.values(result).flat()) as Float32Array[];
    self.postMessage({ result }, { transfer: channels.map((c) => c.buffer as ArrayBuffer) });
  } catch (err) {
    self.postMessage({ error: String(err instanceof Error ? err.message : err) });
  }
};
