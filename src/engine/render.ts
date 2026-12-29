/**
 * Offline rendering — the same graph + scheduling code as live playback, run in an
 * offline context. Produces Float32 channel data, encoded to WAV by shared/wav.ts.
 */
import * as Tone from "tone";
import type { Project } from "../../shared/project";
import { bpmAt, secBetween, tempoFrom, tempoOf } from "../../shared/tempo";
import { buildEventList, type EventList, type Maybe } from "./events";
import { buildGraph, bufferResolverRef, soundsIn, type BufferResolver } from "./graph";
import { playThrough } from "./scheduler";
import { regionEvents } from "./playback-plan";
import { encodeWav, type BitDepth } from "../../shared/wav";
import { ensureSampledInstrumentsLoaded } from "./sampled";
import { prepareWarps } from "./warp";
import { loadDuckFollower } from "./duck";
import { withListener } from "./listener";
import { loadOtt, usesOtt } from "./fx/ott";
import { measureLatency } from "./fx/latency";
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

/** A stem's part of the song. Channels left out that share a choke group with one that plays stay as silent hits: they still cut it. */
export function eventsToRender(project: Project, only?: Set<string> | null): EventList {
  const all = buildEventList(project);
  if (!only) return all;
  const cutting = new Set(project.channels.filter((c) => only.has(c.id) && c.chokeGroup).map((c) => c.chokeGroup));
  const cuts = new Set(project.channels.filter((c) => !only.has(c.id) && c.chokeGroup && cutting.has(c.chokeGroup)).map((c) => c.id));
  const part = <T extends Maybe & { channelId: string }>(list: T[]): T[] =>
    list.flatMap((e) => (only.has(e.channelId) ? [e] : cuts.has(e.channelId) ? [{ ...e, silent: true }] : []));
  const trackOf = new Map(project.clips.map((c) => [c.id, c.trackId]));
  return { ...all, drums: part(all.drums), notes: part(all.notes), audio: all.audio.filter((e) => only.has(trackOf.get(e.clipId) ?? "")) };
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
  const whole = eventsToRender(project, opts.onlySources);
  const from = opts.fromTick ?? 0;
  const to = opts.toTick ?? whole.endTick;
  const tempo = tempoOf(project);
  const durationSec = Math.max(0.5, secBetween(tempo, from, Math.max(from + 1, to)) + tail);
  const events = from > 0 || opts.toTick !== undefined ? regionEvents(whole, from, to, tempo) : whole;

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
  const warps = prepareWarps(events, resolveBuffer);
  await Promise.all([warps.ready, measureLatency(sampleRate)]);

  // The browser's own offline context, not Tone's wrapper around it, and no transport to tick through the song:
  // the events already know their times. That is a good part of what a render used to take.
  const raw = withListener(new OfflineAudioContext(2, Math.ceil(durationSec * sampleRate), sampleRate));
  const context = new Tone.OfflineContext(raw as never);
  /** the render's context is the current one only while something is built, never across a wait: the studio may be playing */
  const here = <T>(fn: () => T): T => {
    const live = Tone.getContext(), resolver = bufferResolverRef.current;
    Tone.setContext(context);
    bufferResolverRef.current = resolveBuffer;
    try { return fn(); } finally { Tone.setContext(live); bufferResolverRef.current = resolver; }
  };
  let buffer: AudioBuffer;
  try {
    await here(() => Promise.all([
      renderedProject.mixer.channels.some((c) => c.sidechainFromId && c.sidechainAttack !== undefined) && loadDuckFollower(),
      usesOtt(renderedProject) && loadOtt(),
      usesForge(renderedProject) && loadForge(),
    ]));
    if (cancelFlags.get(renderId)) return null;
    const play = here(() => {
      Tone.getTransport().bpm.value = bpmAt(tempo, from);
      const graph = buildGraph(renderedProject, Tone.getDestination() as unknown as Tone.ToneAudioNode, false, soundsIn(renderedProject, events));
      return playThrough(events, graph, resolveBuffer, { project: () => renderedProject, tempo: tempoFrom(tempo, from) }, from);
    });
    while (!here(() => play(25))) { // a breath now and then: the page keeps drawing, and a cancel gets through
      await new Promise((r) => setTimeout(r));
      if (cancelFlags.get(renderId)) return null;
    }
    // effects that need a worklet of Tone's (bit crusher) are built once it has loaded
    await (context as unknown as { workletsAreReady(): Promise<void> }).workletsAreReady();
    buffer = await raw.startRendering();
  } finally {
    warps.release();
  }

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
