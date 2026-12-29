/**
 * Offline rendering — the same graph + scheduling code as live playback, run inside
 * Tone.Offline. Produces Float32 channel data, encoded to WAV by shared/wav.ts.
 */
import * as Tone from "tone";
import type { Project } from "../../shared/project";
import { PPQ, ticksToSeconds } from "../../shared/time";
import { buildEventList, type EventList } from "./events";
import { mulberry32 } from "./dsp";
import { buildGraph, scheduleEvents, bufferResolverRef, type BufferResolver } from "./graph";
import { regionEvents } from "./playback-plan";
import { encodeWav, type BitDepth } from "../../shared/wav";
import { ensureSampledInstrumentsLoaded } from "./sampled";
import { prepareWarps } from "./warp";
import { loadDuckFollower } from "./duck";
import { loadOtt, usesOtt } from "./fx/ott";
import { measureLatency } from "./fx/latency";
import { syncEffects } from "./fx/slot";
import { loadForge, usesForge } from "./forge";

export interface RenderOptions {
  sampleRate?: number;
  bitDepth?: BitDepth;
  fromTick?: number;
  toTick?: number;
  tailSec?: number;
  normalize?: boolean;
  /** render only these mixer channels (stem export); null = full mix */
  onlyMixerChannelIds?: string[] | null;
  /** stem export: only these rack channels and tracks play */
  onlySources?: Set<string> | null;
}

/** Roll the dice for "maybe" hits once, then pick a stem's parts: the mix and every stem agree on which hits land. */
export function eventsToRender(project: Project, only?: Set<string> | null): EventList {
  const all = buildEventList(project);
  const rng = mulberry32(987654);
  const lands = (e: { probability: number }) => e.probability >= 1 || rng() <= e.probability;
  const sure = <T extends { probability: number; channelId: string }>(list: T[]): T[] =>
    list.filter(lands).filter((e) => !only || only.has(e.channelId)).map((e) => (e.probability >= 1 ? e : { ...e, probability: 1 }));
  const trackOf = new Map(project.clips.map((c) => [c.id, c.trackId]));
  return {
    ...all,
    drums: sure(all.drums),
    notes: sure(all.notes),
    audio: only ? all.audio.filter((e) => only.has(trackOf.get(e.clipId) ?? "")) : all.audio,
  };
}

export interface RenderResult {
  channelData: Float32Array[];
  sampleRate: number;
  durationSec: number;
  peak: number;
  clipped: boolean;
}

const cancelFlags = new Map<string, boolean>();
export function cancelRender(renderId: string): void {
  cancelFlags.set(renderId, true);
}

export async function renderProject(project: Project, resolveBuffer: BufferResolver, opts: RenderOptions = {}, renderId = "default"): Promise<RenderResult | null> {
  cancelFlags.set(renderId, false);
  const sampleRate = opts.sampleRate ?? 44100;
  const tail = opts.tailSec ?? 2;
  const events = eventsToRender(project, opts.onlySources);
  const from = opts.fromTick ?? 0;
  const to = opts.toTick ?? events.endTick;
  const durationSec = Math.max(0.5, ticksToSeconds(Math.max(1, to - from), project.bpm) + tail);

  // stem isolation: solo requested channels in a project copy
  let renderedProject = project;
  if (opts.onlyMixerChannelIds?.length) {
    const keep = new Set(opts.onlyMixerChannelIds);
    renderedProject = {
      ...project,
      mixer: {
        channels: project.mixer.channels.map((c) => ({
          ...c,
          soloed: keep.has(c.id),
          muted: c.muted && !keep.has(c.id),
        })),
      },
    };
  }

  // every export / region render goes through here: sampled sets must be decoded BEFORE the offline
  // graph is built, or those notes would be silent in the file
  await ensureSampledInstrumentsLoaded(renderedProject);
  await prepareWarps(events, resolveBuffer);
  await measureLatency(sampleRate);
  const ducks = renderedProject.mixer.channels.some((c) => c.sidechainFromId && c.sidechainAttack !== undefined);

  const buffer = await Tone.Offline(
    async () => {
      const transport = Tone.getTransport();
      transport.PPQ = PPQ;
      transport.bpm.value = renderedProject.bpm;
      transport.timeSignature = [renderedProject.timeSignature.num, renderedProject.timeSignature.den];
      bufferResolverRef.current = resolveBuffer;
      if (ducks) await loadDuckFollower();
      if (usesOtt(renderedProject)) await loadOtt();
      if (usesForge(renderedProject)) await loadForge();
      const graph = buildGraph(renderedProject, Tone.getDestination() as unknown as Tone.ToneAudioNode, false);
      const shifted = from > 0 || opts.toTick !== undefined ? regionEvents(events, from, to, project.bpm) : events;
      scheduleEvents(renderedProject, shifted, graph, resolveBuffer, { seed: 987654 });
      syncEffects(graph.mixer, renderedProject, from, 0);
      transport.start(0);
    },
    durationSec,
    2,
    sampleRate,
  );

  if (cancelFlags.get(renderId)) return null;

  const channelData = [buffer.getChannelData(0).slice(), buffer.getChannelData(1).slice()] as Float32Array[];
  let peak = 0;
  for (const ch of channelData) for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]!));
  const clipped = peak > 0.999;
  if (opts.normalize && peak > 0) {
    const g = 0.98 / peak;
    for (const ch of channelData) for (let i = 0; i < ch.length; i++) ch[i]! *= g;
    peak = 0.98;
  }
  return { channelData, sampleRate, durationSec, peak, clipped };
}

export async function renderProjectToWav(project: Project, resolveBuffer: BufferResolver, opts: RenderOptions = {}, renderId = "default"): Promise<{ wav: ArrayBuffer; result: RenderResult } | null> {
  const result = await renderProject(project, resolveBuffer, opts, renderId);
  if (!result) return null;
  return { wav: encodeWav(result.channelData, result.sampleRate, opts.bitDepth ?? 16), result };
}
