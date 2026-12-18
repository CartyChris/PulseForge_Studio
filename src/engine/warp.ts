/**
 * Finished copies of stretched or re-pitched clips. Length and pitch are independent: WSOLA sets the
 * length, then reading faster or slower sets the pitch. Made off the main thread and kept per sample;
 * playback uses live grains until a copy is ready, exports wait for it.
 */
import { isGranular, type EventList } from "./events";
import { runDsp } from "./dsp-jobs";

const KEEP = 3; // versions per sample: dragging a slider must not pile up copies of a song
const copies = new WeakMap<AudioBuffer, Map<string, AudioBuffer>>();
const pending = new WeakMap<AudioBuffer, Map<string, Promise<void>>>();
const keyOf = (stretch: number, semitones: number) => `${stretch}|${semitones}`;

export function warpedBuffer(buffer: AudioBuffer, stretch: number, semitones: number): AudioBuffer | null {
  return copies.get(buffer)?.get(keyOf(stretch, semitones)) ?? null;
}

function makeCopy(buffer: AudioBuffer, stretch: number, semitones: number): Promise<void> {
  const key = keyOf(stretch, semitones);
  if (copies.get(buffer)?.has(key)) return Promise.resolve();
  const jobs = pending.get(buffer) ?? new Map<string, Promise<void>>();
  pending.set(buffer, jobs);
  const running = jobs.get(key);
  if (running) return running;
  const chans = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c).slice());
  const job = runDsp<Float32Array[]>({ op: "warp", channels: chans, rate: buffer.sampleRate, stretch, semitones }).then((data) => {
    const made = new AudioBuffer({ length: data[0]!.length, numberOfChannels: data.length, sampleRate: buffer.sampleRate });
    data.forEach((d, c) => made.getChannelData(c).set(d));
    const map = copies.get(buffer) ?? new Map<string, AudioBuffer>();
    map.set(key, made);
    while (map.size > KEEP) map.delete(map.keys().next().value!);
    copies.set(buffer, map);
  }).finally(() => jobs.delete(key));
  jobs.set(key, job);
  return job;
}

/** Make every copy a list of events needs. A clip whose copy fails still plays, as grains. */
export async function prepareWarps(events: EventList, resolve: (assetId: string) => AudioBuffer | null): Promise<void> {
  const jobs: Promise<void>[] = [];
  for (const ev of events.audio) {
    const buffer = isGranular(ev) ? resolve(ev.assetId) : null;
    if (buffer) jobs.push(makeCopy(buffer, ev.stretch, ev.pitchSemitones).catch(() => {}));
  }
  await Promise.all(jobs);
}
