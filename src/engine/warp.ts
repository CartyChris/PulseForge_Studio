/**
 * Finished copies of stretched or re-pitched clips. Length and pitch are independent: WSOLA sets the
 * length, then reading faster or slower sets the pitch. Made off the main thread and kept per sample;
 * playback uses live grains until a copy is ready, exports wait for it.
 */
import { isGranular, type EventList } from "./events";
import { runDsp } from "./dsp-jobs";

const KEEP = 3; // versions per sample: dragging a slider must not pile up copies of a song
const copies = new WeakMap<AudioBuffer, Map<string, AudioBuffer>>();
const pending = new WeakMap<AudioBuffer, Map<string, { job: Promise<void>; stop: AbortController }>>();
/** versions something is playing or rendering from, and how many of those there are: these stay */
const pinned = new WeakMap<AudioBuffer, Map<string, number>>();
const keyOf = (stretch: number, semitones: number) => `${stretch}|${semitones}`;

export function warpedBuffer(buffer: AudioBuffer, stretch: number, semitones: number): AudioBuffer | null {
  return copies.get(buffer)?.get(keyOf(stretch, semitones)) ?? null;
}

/** Drop the oldest versions nobody holds. */
function tidy(buffer: AudioBuffer): void {
  const map = copies.get(buffer), held = pinned.get(buffer);
  for (const key of [...(map?.keys() ?? [])]) if (map!.size > KEEP && !held?.get(key)) map!.delete(key);
}
function pin(buffer: AudioBuffer, key: string, by: 1 | -1): void {
  const held = pinned.get(buffer) ?? new Map<string, number>();
  held.set(key, (held.get(key) ?? 0) + by);
  pinned.set(buffer, held);
}

function makeCopy(buffer: AudioBuffer, stretch: number, semitones: number): Promise<void> {
  const key = keyOf(stretch, semitones);
  if (copies.get(buffer)?.has(key)) return Promise.resolve();
  const jobs = pending.get(buffer) ?? new Map<string, { job: Promise<void>; stop: AbortController }>();
  pending.set(buffer, jobs);
  const running = jobs.get(key);
  if (running) return running.job;
  const stop = new AbortController();
  const chans = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c).slice());
  const job = runDsp<Float32Array[]>({ op: "warp", channels: chans, rate: buffer.sampleRate, stretch, semitones }, { signal: stop.signal }).then((data) => {
    const made = new AudioBuffer({ length: data[0]!.length, numberOfChannels: data.length, sampleRate: buffer.sampleRate });
    data.forEach((d, c) => made.getChannelData(c).set(d));
    const map = copies.get(buffer) ?? new Map<string, AudioBuffer>();
    map.set(key, made);
    copies.set(buffer, map);
    tidy(buffer);
  }).finally(() => jobs.delete(key));
  jobs.set(key, { job, stop });
  return job;
}

/**
 * After a release: drop spare copies and stop jobs nobody waits for any more (a slider dragged through
 * twenty values must not leave twenty workers stretching the whole song). Runs a moment later, so a
 * reschedule (release, then prepare) re-pins what it still needs first.
 */
function settle(buffer: AudioBuffer): void {
  setTimeout(() => {
    tidy(buffer);
    const held = pinned.get(buffer);
    for (const [key, { stop }] of pending.get(buffer) ?? []) if (!held?.get(key)) stop.abort();
  }, 0);
}

/** Make every copy a list of events needs, and keep them all until `release`. A clip whose copy fails still plays, as grains. */
export function prepareWarps(events: EventList, resolve: (assetId: string) => AudioBuffer | null): { ready: Promise<void>; release(): void } {
  const jobs: Promise<void>[] = [], held: [AudioBuffer, string][] = [];
  for (const ev of events.audio) {
    const buffer = isGranular(ev) ? resolve(ev.assetId) : null;
    if (!buffer) continue;
    const key = keyOf(ev.stretch, ev.pitchSemitones);
    pin(buffer, key, 1);
    held.push([buffer, key]);
    jobs.push(makeCopy(buffer, ev.stretch, ev.pitchSemitones).catch(() => {}));
  }
  return {
    ready: Promise.all(jobs).then(() => {}),
    release: () => { for (const [buffer, key] of held.splice(0)) { pin(buffer, key, -1); settle(buffer); } },
  };
}
