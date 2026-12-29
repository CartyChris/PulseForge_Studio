/**
 * Plays an event list on a built graph: live on the transport, a few bars ahead at a time (`scheduleEvents`),
 * or all at once for an export (`playThrough`). Both hand the same groups of events to the same `playGroup`,
 * so a file has exactly what was heard.
 */
import * as Tone from "tone";
import type { Project } from "../../shared/project";
import { MASTER_ID } from "../../shared/project";
import { TICKS_PER_STEP } from "../../shared/time";
import { bpmAt, secBetween, type TempoMap } from "../../shared/tempo";
import { getKit } from "./kits";
import { isOfflineContext, SamplerInstrument } from "./sampler";
import { fadeShape, isGranular, lands, setEvents, sourceRate, type SetClip, type AudioEvent, type AutomationEvent, type DrumEvent, type EventList, type NoteEvent } from "./events";
import { applyAutomationValue, getDrumBuffer, settingAsAutomation, type BufferResolver, type BuiltGraph, type Clicks } from "./graph";
import { audioInProgress } from "./playback-plan";
import { warpedBuffer } from "./warp";
import { syncEffects } from "./fx/slot";

type Item =
  | { tick: number; kind: "tempo"; bpm: number }
  | { tick: number; kind: "move"; ev: AutomationEvent }
  | { tick: number; kind: "drum"; ev: DrumEvent }
  | { tick: number; kind: "note"; ev: NoteEvent }
  | { tick: number; kind: "audio"; ev: AudioEvent };

/** Everything that happens, in order. At the same moment the tempo and the controls move before anything sounds. */
export function lineUp(events: EventList, tempo: TempoMap): Item[] {
  const items: Item[] = [
    ...tempo.changes.map((c): Item => ({ tick: c.tick, kind: "tempo", bpm: c.bpm })),
    ...events.automation.map((ev): Item => ({ tick: Math.max(0, ev.tick), kind: "move", ev })),
    ...events.drums.map((ev): Item => ({ tick: Math.max(0, ev.tick), kind: "drum", ev })),
    ...events.notes.map((ev): Item => ({ tick: Math.max(0, ev.tick), kind: "note", ev })),
    ...events.audio.map((ev): Item => ({ tick: Math.max(0, ev.tick), kind: "audio", ev })),
  ];
  return items.sort((a, b) => a.tick - b.tick); // the sort is stable, so the order above decides ties
}

/** Where the first item at or after `tick` is. */
export function firstAt(items: readonly { tick: number }[], tick: number): number {
  let lo = 0, hi = items.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (items[mid]!.tick < tick) lo = mid + 1; else hi = mid; }
  return lo;
}

/** A hit cuts the others in its group this fast. */
export const CHOKE_SEC = 0.005;

/** Stop what rings on the other channels of this one's choke group, at `time`. */
export function chokeOthers(graph: BuiltGraph, project: Project, channelId: string, time: number): void {
  const group = project.channels.find((c) => c.id === channelId)?.chokeGroup;
  if (!group) return;
  for (const c of project.channels) {
    if (c.id === channelId || c.chokeGroup !== group) continue;
    (graph.drumPlayers.get(c.id) ?? graph.instruments.get(c.id))?.releaseAll(time, CHOKE_SEC);
  }
}

export interface PlayOptions {
  /** the song as it is now: read when something plays, so mixing while it runs is never undone */
  project: () => Project;
  tempo: TempoMap;
  /** which time round the loop this is */
  pass?: () => number;
  /** the loop's end: notes don't ring past it */
  loopEndTick?: number | null;
  /** the metronome, when it is on */
  clicks?: Clicks;
}

class Performer {
  private ctx = Tone.getContext(); // callbacks fire while another context may be the current one
  private sources: Array<Tone.ToneBufferSource | Tone.GrainPlayer> = [];
  private automated = new Map<string, AutomationEvent[]>();
  constructor(private events: EventList, private graph: BuiltGraph, private resolve: BufferResolver, private opts: PlayOptions) {
    for (const ev of events.automation) { const k = JSON.stringify(ev.target), list = this.automated.get(k); if (list) list.push(ev); else this.automated.set(k, [ev]); }
  }

  /** `items` all belong to `tick`..`tick + 1` or later; `time` is when `tick` sounds. */
  playGroup(items: readonly Item[], tick: number, time: number, setTempo?: (bpm: number, time: number, tick: number) => void, endTick = this.opts.loopEndTick ?? Infinity): void {
    const { tempo } = this.opts, pass = this.opts.pass?.() ?? 0, project = this.opts.project();
    for (let i = 0; i < items.length; ) {
      const now = items[i]!.tick, at = time + secBetween(tempo, tick, now);
      let j = i;
      while (j < items.length && items[j]!.tick === now) j++;
      const heard = items.slice(i, j).filter((x) => (x.kind !== "drum" && x.kind !== "note") || lands(x.ev, pass));
      // two channels of a group hit together both sound: the cutting comes first
      for (const x of heard) if (x.kind === "drum" || x.kind === "note") chokeOthers(this.graph, project, x.ev.channelId, at);
      for (const x of heard) {
        if (x.kind === "drum") { if (!x.ev.silent) this.drum(x.ev, at); }
        else if (x.kind === "note") { if (!x.ev.silent) this.note(project, x.ev, at, pass, endTick); }
        else if (x.kind === "audio") this.audio(x.ev, at, 0);
        else if (x.kind === "move") applyAutomationValue(project, this.graph, x.ev.target, x.ev.value, at, secBetween(tempo, now, now + x.ev.rampTicks));
        else setTempo?.(x.bpm, at, now);
      }
      i = j;
    }
  }

  private drum(ev: DrumEvent, time: number): void {
    const { graph, opts: { tempo } } = this, pitch = ev.pitch ?? 0, pan = ev.pan ?? 0;
    const player = graph.drumPlayers.get(ev.channelId);
    if (player) return player.trigger(time, ev.velocity, { pitch, pan });
    // steps on non-drum channels: samplers fire their (slice of the) sample as a one-shot — the
    // chop/pad workflow depends on this — and synths play C5 for the length of the hit, like FL Studio
    const inst = graph.instruments.get(ev.channelId);
    if (inst instanceof SamplerInstrument) inst.trigger(time, ev.velocity, { pitch, pan });
    else inst?.triggerAttackRelease(72 + pitch, secBetween(tempo, ev.tick, ev.tick + (ev.durTicks ?? TICKS_PER_STEP)), time, ev.velocity, { pan });
  }

  private note(project: Project, ev: NoteEvent, time: number, pass: number, endTick: number): void {
    const { graph, opts: { tempo } } = this;
    const end = Math.min(ev.tick + ev.durTicks, endTick), dur = secBetween(tempo, ev.tick, end);
    const inst = graph.instruments.get(ev.channelId);
    if (inst) {
      const glides = ev.slides?.filter((s) => lands(s, pass)).map((s) => ({ at: secBetween(tempo, ev.tick, ev.tick + s.atTick), dur: secBetween(tempo, ev.tick + s.atTick, ev.tick + s.atTick + s.durTicks), midi: s.pitch }));
      return inst.triggerAttackRelease(ev.pitch, dur, time, ev.velocity, { pan: ev.pan, ...(glides?.length ? { glides } : {}) });
    }
    // drum-kit channels play roles by pitch: map C1.. up through kit sounds
    const player = graph.drumPlayers.get(ev.channelId), kit = project.channels.find((c) => c.id === ev.channelId)?.instrument;
    if (kit?.type !== "drum-kit" || !player) return;
    const sounds = getKit(kit.kitId).sounds;
    player.setBuffer(getDrumBuffer(kit.kitId, sounds[((ev.pitch % sounds.length) + sounds.length) % sounds.length]!.id));
    player.trigger(time, ev.velocity, { pan: ev.pan });
  }

  private audio(ev: AudioEvent, time: number, extraOffsetSec: number): void {
    const ctx = this.ctx;
    // handed over too late by a busy page: join it where it should be by now, or the clip trails the beat to its end
    const late = isOfflineContext(ctx) ? 0 : ctx.currentTime + 0.003 - time;
    if (late > 0) { time += late; extraOffsetSec += late; if (extraOffsetSec >= ev.durSec) return; }
    let buffer = this.resolve(ev.assetId);
    if (!buffer) return;
    // stretched or pitched at the same length: the finished copy if it's ready, live grains until then
    const warped = isGranular(ev) ? warpedBuffer(buffer, ev.stretch, ev.pitchSemitones) : null;
    if (warped) buffer = warped;
    if (ev.reversed) buffer = reversedOf(buffer);
    const own = ev.mixerChannelId && ev.mixerChannelId !== MASTER_ID ? this.graph.mixer.get(ev.mixerChannelId)?.input : null;
    const env = new Tone.Gain({ gain: Tone.dbToGain(ev.gainDb), context: ctx });
    env.connect(own ?? this.graph.direct);
    // otherwise a plain buffer source, pitch via playback rate (tape style, cheapest)
    const granular = isGranular(ev) && !warped;
    const playbackRate = warped ? 1 : sourceRate(ev);
    const offsetSec = warped ? ev.offsetSec * ev.stretch : ev.offsetSec; // where that moment sits in the finished copy
    let source: Tone.ToneBufferSource | Tone.GrainPlayer;
    if (granular) {
      source = new Tone.GrainPlayer({
        url: buffer as any, playbackRate, detune: ev.pitchSemitones * 100,
        grainSize: 0.12, overlap: 0.05, context: ctx,
      });
    } else {
      source = new Tone.ToneBufferSource({ url: buffer as any, playbackRate, context: ctx });
    }
    source.connect(env);
    const remainDur = Math.max(0.01, ev.durSec - extraOffsetSec);
    if (ev.fadeInSec > 0 || ev.fadeOutSec > 0) {
      const base = Tone.dbToGain(ev.gainDb);
      fadeShape(ev, extraOffsetSec, remainDur).forEach(([sec, level], i) => { if (i) env.gain.linearRampToValueAtTime(base * level, time + sec); else env.gain.setValueAtTime(base * level, time); });
    }
    const at = offsetSec + extraOffsetSec * playbackRate;
    source.start(time, granular ? at / playbackRate : at, remainDur); // GrainPlayer counts its offset in output time
    // offline renders fire these callbacks before rendering: disposing there silences exported audio clips
    const cleanup = () => { if (!isOfflineContext(source.context)) { try { source.dispose(); env.dispose(); } catch {} } };
    if (source instanceof Tone.GrainPlayer) {
      source.stop(time + remainDur);
      source.onstop = cleanup;
    } else {
      source.onended = cleanup;
    }
    this.sources.push(source);
  }

  /** audio clips already sounding at `tick`, picked up where they are */
  resumeAudio(tick: number, time: number): void {
    for (const r of audioInProgress(this.events.audio, tick, this.opts.tempo)) this.audio(this.events.audio[r.index]!, time, r.offsetSec);
  }

  /** what each automated control should be at a tick: its last move, or the mixer's own setting before the first */
  chase(tick: number, time: number): void {
    const project = this.opts.project();
    for (const list of this.automated.values()) {
      const i = firstAt(list, tick + 1e-6);
      const value = i ? list[i - 1]!.value : settingAsAutomation(project, list[0]!.target);
      if (value !== null) applyAutomationValue(project, this.graph, list[0]!.target, value, time);
    }
  }

  /** cut the clips that are sounding, at `time` or now */
  cut(time?: number): void {
    for (const s of this.sources.splice(0)) { try { s.stop(time); if (time === undefined) s.dispose(); } catch { /* already stopped */ } }
  }
}

/** Backwards copies, made once per sample and dropped with it. */
const reversedBuffers = new WeakMap<AudioBuffer, AudioBuffer>();
function reversedOf(buffer: AudioBuffer): AudioBuffer {
  let rev = reversedBuffers.get(buffer);
  if (!rev) {
    rev = new AudioBuffer({ length: buffer.length, numberOfChannels: buffer.numberOfChannels, sampleRate: buffer.sampleRate });
    for (let c = 0; c < buffer.numberOfChannels; c++) rev.getChannelData(c).set(buffer.getChannelData(c).slice().reverse());
    reversedBuffers.set(buffer, rev);
  }
  return rev;
}

/** Four bars of 4/4 on the transport at a time; the next stretch is added halfway through. */
const WINDOW = 1536;
/** The transport is worked out a moment ahead: start this much earlier so nothing just ahead is missed. */
const MARGIN = 192;
/** effects that move with the bar are re-aimed at most this often while the tempo moves */
const RESYNC_TICKS = 96;

/** Instruments with something in time (a synced LFO, an echo) take the tempo from here. */
const tellTempo = (graph: BuiltGraph, bpm: number, time: number): void => { for (const inst of graph.instruments.values()) inst.tempo?.(bpm, time); };

export interface Schedule {
  /** the transport is, or will be, at `tick` at `time`: controls, clips in progress and the coming bars */
  start(tick: number, time: number): void;
  /** loop wrap at `time`: cut whatever is still sounding (it would ring past the loop end and double up with
   *  the next pass), then resume the clips that span the loop start */
  wrap(time: number, loopStartTick: number): void;
  /** stopped: automated controls go back to where the mixer shows them */
  restoreAutomation(): void;
  /** cut the audio clips that are sounding */
  cut(): void;
  /** play a pattern on top, from its startTick (still to come, or already under way) */
  launch(clip: SetClip): void;
  /** end it at `endTick`, which must still be to come: nothing of it rings on */
  halt(clip: SetClip, endTick: number): void;
  /** it hasn't begun yet, and now it won't */
  cancel(clip: SetClip): void;
  dispose(): void;
}

/** Live: put the events on the running transport. */
export function scheduleEvents(events: EventList, graph: BuiltGraph, resolve: BufferResolver, opts: PlayOptions): Schedule {
  const transport = Tone.getTransport();
  const { tempo } = opts, items = lineUp(events, tempo), end = opts.loopEndTick ?? Infinity;
  const performer = new Performer(events, graph, resolve, opts);
  for (const ev of events.audio) if (ev.reversed) { const b = resolve(ev.assetId); if (b) reversedOf(b); } // now, not when it must sound
  let planned: { id: number; tick: number }[] = [], plannedTo = 0, synced = -Infinity;
  let set: SetClip[] = [];
  const aim = (tick: number, time: number) => { synced = tick; syncEffects(graph.mixer, { ...opts.project(), bpm: bpmAt(tempo, tick) }, tick, time); tellTempo(graph, bpmAt(tempo, tick), time); };
  const setTempo = (bpm: number, time: number, tick: number) => {
    transport.bpm.setValueAtTime(bpm, time);
    if (tick - synced >= RESYNC_TICKS || tick === tempo.changes[tempo.changes.length - 1]?.tick) aim(tick, time);
  };
  const clear = (before = Infinity) => { planned = planned.filter((p) => { if (p.tick >= before) return true; transport.clear(p.id); return false; }); };
  const at = (tick: number, fn: (time: number) => void) => planned.push({ id: transport.schedule(fn, `${tick}i`), tick });
  /** hand over the items from the i-th up to `to`, one transport tick's worth at a time */
  const planItems = (list: readonly Item[], i: number, to: number, play: (group: readonly Item[], tick: number, time: number) => void) => {
    while (i < list.length && list[i]!.tick < to) {
      const tick = Math.floor(list[i]!.tick);
      let j = i;
      while (j < list.length && list[j]!.tick < Math.min(to, tick + 1)) j++;
      const group = list.slice(i, j);
      at(tick, (time) => play(group, tick, time));
      i = j;
    }
  };
  /** `clip.endTick` is read when a hit is due: what comes after a stop stays silent */
  const planSet = (clip: SetClip, from: number, to: number, joining = false) => {
    if (joining && clip.endTick !== null) { const end = clip.endTick; at(Math.floor(end), (time) => endSet(clip, end, time)); }
    planItems(lineUp(setEvents(opts.project(), clip, from, to, joining), { bpm: tempo.bpm, changes: [] }), 0, Infinity,
      (group, tick, time) => performer.playGroup(group.filter((x) => x.tick < (clip.endTick ?? Infinity)), tick, time, undefined, clip.endTick ?? Infinity));
  };
  const channelsOf = (clip: SetClip) => Object.entries(opts.project().patterns.find((p) => p.id === clip.patternId)?.notes ?? {}).filter(([id, notes]) => notes.length && (!clip.channelIds || clip.channelIds.includes(id))).map(([id]) => id);
  const endSet = (clip: SetClip, endTick: number, time: number) => {
    if (clip.endTick !== endTick) return; // it was given another end meanwhile
    set = set.filter((c) => c !== clip);
    const kept = new Set(set.flatMap(channelsOf)); // what another started pattern plays too is left alone
    for (const id of channelsOf(clip)) if (!kept.has(id)) graph.instruments.get(id)?.releaseAll(time);
  };
  const plan = (from: number, joining = false): void => {
    const to = plannedTo = Math.min(end, from + WINDOW);
    planItems(items, firstAt(items, from), to, (group, tick, time) => performer.playGroup(group, tick, time, setTempo));
    for (const clip of set) planSet(clip, from, to, joining);
    const c = opts.clicks;
    if (c) for (let beat = Math.ceil(from / c.every); beat * c.every < to; beat++) at(beat * c.every, (time) => c.play(time, beat % c.perBar === 0));
    if (to < end) { const next = to - WINDOW / 2; at(next, () => { clear(next); plan(to); }); }
  };
  const aimTempo = (tick: number, time: number) => { const bpm = bpmAt(tempo, tick); if (Math.abs(transport.bpm.getValueAtTime(time) - bpm) > 1e-6) transport.bpm.setValueAtTime(bpm, time); }; // Tone remembers every one
  return {
    start(tick, time) {
      clear();
      aimTempo(tick, time);
      performer.chase(tick, time);
      aim(tick, time);
      performer.resumeAudio(tick, time);
      plan(Math.max(0, Math.floor(tick) - MARGIN), true);
    },
    wrap(time, loopStartTick) {
      clear();
      aimTempo(loopStartTick, time);
      performer.chase(loopStartTick, time);
      aim(loopStartTick, time);
      performer.cut(time);
      performer.resumeAudio(loopStartTick, time);
      plan(Math.floor(loopStartTick));
    },
    restoreAutomation: () => performer.chase(-1, Tone.now()),
    cut: () => performer.cut(),
    launch(clip) {
      set.push(clip);
      if (plannedTo) planSet(clip, clip.startTick, plannedTo); // else start() will
    },
    halt(clip, endTick) {
      clip.endTick = endTick;
      at(Math.floor(endTick), (time) => endSet(clip, endTick, time));
    },
    cancel(clip) {
      clip.endTick = clip.startTick; // its hits are asked for this when they are due
      set = set.filter((c) => c !== clip);
    },
    dispose() { clear(); performer.cut(); },
  };
}

/** Offline: hand over the whole song. Returns a function that does the next few milliseconds of that work and says
 *  whether it is finished, so a long export doesn't freeze the page. Call it with the render's context current;
 *  `songTick` is where in the song tick 0 is. */
export function playThrough(events: EventList, graph: BuiltGraph, resolve: BufferResolver, opts: PlayOptions, songTick = 0): (ms: number) => boolean {
  const { tempo } = opts, performer = new Performer(events, graph, resolve, opts), items = lineUp(events, tempo);
  let synced = 0, i = 0;
  const setTempo = (bpm: number, time: number, tick: number) => {
    if (tick - synced < RESYNC_TICKS && tick !== tempo.changes[tempo.changes.length - 1]?.tick) return;
    synced = tick;
    syncEffects(graph.mixer, { ...opts.project(), bpm }, songTick + tick, time);
    tellTempo(graph, bpm, time);
  };
  syncEffects(graph.mixer, { ...opts.project(), bpm: tempo.bpm }, songTick, 0);
  return (ms) => {
    const until = performance.now() + ms;
    while (i < items.length && performance.now() < until) {
      let j = i;
      while (j < items.length && items[j]!.tick === items[i]!.tick) j++;
      performer.playGroup(items.slice(i, j), 0, 0, setTempo);
      i = j;
    }
    return i >= items.length;
  };
}
