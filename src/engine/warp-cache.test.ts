import { afterEach, describe, expect, it, vi } from "vitest";

const signals: AbortSignal[] = [];
vi.mock("./dsp-jobs", () => ({
  runDsp: (job: { channels: Float32Array[]; stretch: number }, opts: { signal?: AbortSignal }) => {
    if (opts.signal) signals.push(opts.signal);
    return new Promise((resolve, reject) => {
      opts.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      setTimeout(() => resolve(job.channels.map((c) => new Float32Array(Math.round(c.length * job.stretch)))), 5);
    });
  },
}));
class FakeBuffer {
  numberOfChannels: number; sampleRate: number; length: number; private data: Float32Array[];
  constructor(o: { length: number; numberOfChannels: number; sampleRate: number }) { this.length = o.length; this.numberOfChannels = o.numberOfChannels; this.sampleRate = o.sampleRate; this.data = Array.from({ length: o.numberOfChannels }, () => new Float32Array(o.length)); }
  getChannelData(c: number) { return this.data[c]!; }
}
(globalThis as { AudioBuffer?: unknown }).AudioBuffer = FakeBuffer;
const { prepareWarps, warpedBuffer } = await import("./warp");

const src = new FakeBuffer({ length: 1000, numberOfChannels: 1, sampleRate: 1000 }) as unknown as AudioBuffer;
const events = (stretches: number[]) => ({ audio: stretches.map((stretch) => ({ assetId: "a", stretch, pitchSemitones: 0, keepLength: false })) }) as never;
const tick = () => new Promise((r) => setTimeout(r, 20));
afterEach(() => { signals.length = 0; });

describe("stretched copies", () => {
  it("a reschedule (release, then prepare the same clips) keeps every copy, even with more versions than the cache keeps", async () => {
    const stretches = [1.25, 1.5, 1.75, 2];
    const first = prepareWarps(events(stretches), () => src);
    await first.ready;
    first.release();
    const again = prepareWarps(events(stretches), () => src);
    await tick();
    expect(stretches.map((s) => !!warpedBuffer(src, s, 0))).toEqual([true, true, true, true]);
    again.release();
  });
  it("a job nobody waits for any more is stopped; one still wanted carries on", async () => {
    const dragged = prepareWarps(events([1.11]), () => src);
    dragged.release(); // the slider moved on before the copy was made
    const kept = prepareWarps(events([1.22]), () => src);
    const keptSignal = signals.at(-1)!;
    kept.release();
    const stillWanted = prepareWarps(events([1.22]), () => src); // rescheduled at once: same clip
    await tick();
    expect(signals[0]!.aborted).toBe(true);
    expect(keptSignal.aborted).toBe(false);
    expect(warpedBuffer(src, 1.22, 0)).not.toBeNull();
    stillWanted.release();
  });
});
