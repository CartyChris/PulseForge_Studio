/**
 * Audio-graph construction + event scheduling, shared verbatim by live playback
 * (engine.ts) and offline export (render.ts). Whatever context Tone currently has
 * (live or offline) is where the graph is built.
 */
import * as Tone from "tone";
import type { Project, MixerChannel } from "../../shared/project";
import { MASTER_ID } from "../../shared/project";
import { ticksToSeconds, TICKS_PER_STEP } from "../../shared/time";
import { createEffect, type EffectNode, EFFECT_DEFS } from "./effects";
import { createInstrument, getEngine, type InstrumentInstance } from "./instruments";
import { SamplerInstrument, DEFAULT_SAMPLER_PARAMS, bufferFromMono, isOfflineContext } from "./sampler";
import { getKit, getKitSound } from "./kits";
import { FACTORY_RATE, mulberry32, synthMetronomeTick } from "./dsp";
import { isGranular, sourceRate, type AutomationEvent, type EventList } from "./events";
import { audioInProgress } from "./playback-plan";
import { warpedBuffer } from "./warp";
import { createDuckFollower } from "./duck";

export interface MixerNodes {
  channel: MixerChannel;
  input: Tone.Gain;
  volume: Tone.Volume;
  panner: Tone.Panner;
  post: Tone.Gain;
  effects: EffectNode[];
  sendGains: Tone.Gain[];
  /** send gain per index of channel.sends (null where the send was skipped) — for live level edits */
  sendByIndex: (Tone.Gain | null)[];
  duck?: { follower: Tone.Follower | AudioWorkletNode; scale: Tone.Scale; gain: Tone.Gain };
  meter?: Tone.Meter;
}

export interface BuiltGraph {
  mixer: Map<string, MixerNodes>;
  instruments: Map<string, InstrumentInstance>; // channelId -> instrument
  drumPlayers: Map<string, SamplerInstrument>; // channelId (drum-sound channels) -> player
  /** rack channel volume/pan stages — live-editable without a rebuild */
  strips: Map<string, { gain: Tone.Gain; pan: Tone.Panner }>;
  dispose(): void;
}

export type BufferResolver = (assetId: string) => AudioBuffer | null;

const drumBufferCache = new Map<string, AudioBuffer>();
export function getDrumBuffer(kitId: string, soundIdOrRole: string): AudioBuffer {
  const sound = getKitSound(kitId, soundIdOrRole);
  let buf = drumBufferCache.get(sound.id);
  if (!buf) {
    buf = bufferFromMono(sound.render(), FACTORY_RATE);
    drumBufferCache.set(sound.id, buf);
  }
  return buf;
}

export function buildGraph(project: Project, destination: Tone.ToneAudioNode | AudioNode, withMeters: boolean): BuiltGraph {
  const mixer = new Map<string, MixerNodes>();
  const soloActive = project.mixer.channels.some((c) => c.soloed);

  // 1. create all mixer channel strips
  for (const ch of project.mixer.channels) {
    const input = new Tone.Gain(1);
    const volume = new Tone.Volume(ch.volumeDb);
    const panner = new Tone.Panner(ch.pan);
    const post = new Tone.Gain(1);
    const effects: EffectNode[] = [];
    let head: Tone.ToneAudioNode = input;
    for (const fx of ch.effects) {
      if (!fx.enabled) continue;
      try {
        const node = createEffect(fx.type, fx.params);
        head.connect(node.input);
        head = node.output;
        effects.push(node);
      } catch {
        // an effect that fails to construct must not silence the channel
      }
    }
    let duck: MixerNodes["duck"];
    if (ch.sidechainFromId) {
      const duckGain = new Tone.Gain(0); // signal-driven: follower adds (1-env)
      const release = ch.sidechainRelease ?? 0.12;
      const follower = (ch.sidechainAttack !== undefined && createDuckFollower(ch.sidechainAttack, release)) || new Tone.Follower(release);
      const scale = new Tone.Scale(1, 1 - (ch.sidechainDepth ?? 0.85)); // env 0..1 -> gain 1..floor
      Tone.connect(follower as Tone.ToneAudioNode, scale);
      scale.connect(duckGain.gain);
      head.connect(duckGain);
      head = duckGain;
      duck = { follower, scale, gain: duckGain };
    }
    head.connect(volume);
    volume.connect(panner);
    panner.connect(post);
    const muted = ch.muted || (soloActive && !ch.soloed && ch.kind !== "master");
    volume.mute = muted;
    let meter: Tone.Meter | undefined;
    if (withMeters) {
      meter = new Tone.Meter({ smoothing: 0.7 });
      post.connect(meter);
    }
    mixer.set(ch.id, { channel: ch, input, volume, panner, post, effects, sendGains: [], sendByIndex: [], duck, meter });
  }

  // 2. routing: channel -> output (default master), sends, sidechain keys
  for (const ch of project.mixer.channels) {
    const nodes = mixer.get(ch.id)!;
    if (ch.kind === "master") {
      nodes.post.connect(destination as any);
    } else {
      const target = mixer.get(ch.outputId ?? MASTER_ID) ?? mixer.get(MASTER_ID)!;
      nodes.post.connect(target.input);
    }
    for (const send of ch.sends) {
      const target = mixer.get(send.toChannelId);
      if (!target || send.toChannelId === ch.id) { nodes.sendByIndex.push(null); continue; }
      const g = new Tone.Gain(Tone.dbToGain(send.levelDb));
      (send.preFader ? nodes.input : nodes.post).connect(g);
      g.connect(target.input);
      nodes.sendGains.push(g);
      nodes.sendByIndex.push(g);
    }
    if (ch.sidechainFromId && nodes.duck) {
      const key = mixer.get(ch.sidechainFromId);
      if (key) Tone.connect(key.post, nodes.duck.follower as Tone.ToneAudioNode);
    }
  }

  // 3. rack channels: instruments + drum players
  const disposables: Array<{ dispose(): void }> = [];
  const instruments = new Map<string, InstrumentInstance>();
  const drumPlayers = new Map<string, SamplerInstrument>();
  const strips = new Map<string, { gain: Tone.Gain; pan: Tone.Panner }>();
  const resolveOut = (mixerChannelId: string | null): Tone.Gain => (mixer.get(mixerChannelId ?? MASTER_ID) ?? mixer.get(MASTER_ID)!).input;

  for (const ch of project.channels) {
    const chanGain = new Tone.Gain(Tone.dbToGain(ch.volumeDb));
    const chanPan = new Tone.Panner(ch.pan);
    chanGain.connect(chanPan);
    chanPan.connect(resolveOut(ch.mixerChannelId));
    strips.set(ch.id, { gain: chanGain, pan: chanPan });
    const inst = ch.instrument;
    if (inst.type === "drum-sound") {
      const player = new SamplerInstrument(getDrumBuffer(inst.kitId, inst.soundId), { ...DEFAULT_SAMPLER_PARAMS, pitchTrack: false, polyphony: 4 });
      player.connect(chanGain);
      drumPlayers.set(ch.id, player);
    } else if (inst.type === "drum-kit") {
      // one channel that plays whole kit by role (used by AI composition tracks)
      const player = new SamplerInstrument(getDrumBuffer(inst.kitId, "kick"), { ...DEFAULT_SAMPLER_PARAMS, pitchTrack: false, polyphony: 12 });
      player.connect(chanGain);
      drumPlayers.set(ch.id, player);
    } else if (inst.type === "synth") {
      const instObj = createInstrument(inst.synthId, inst.params);
      instObj.connect(chanGain);
      instruments.set(ch.id, instObj);
    } else if (inst.type === "sampler") {
      const buffer = inst.assetId ? bufferResolverRef.current?.(inst.assetId) ?? null : null;
      const sampler = new SamplerInstrument(buffer, { ...DEFAULT_SAMPLER_PARAMS, ...(inst.params as any) });
      sampler.connect(chanGain);
      instruments.set(ch.id, sampler);
    }
    disposables.push(chanGain, chanPan);
  }

  function dispose() {
    for (const inst of instruments.values()) inst.dispose();
    for (const p of drumPlayers.values()) p.dispose();
    for (const m of mixer.values()) {
      m.effects.forEach((e) => e.dispose());
      m.sendGains.forEach((g) => { try { g.dispose(); } catch {} });
      if (m.duck) { try { if (m.duck.follower instanceof Tone.Follower) m.duck.follower.dispose(); else m.duck.follower.disconnect(); m.duck.scale.dispose(); m.duck.gain.dispose(); } catch {} }
      try { m.input.dispose(); m.volume.dispose(); m.panner.dispose(); m.post.dispose(); m.meter?.dispose(); } catch {}
    }
    disposables.forEach((d) => { try { d.dispose(); } catch {} });
  }

  return { mixer, instruments, drumPlayers, strips, dispose };
}

/**
 * Apply everything that changed between two projects WITHOUT rebuilding nodes: rack and mixer
 * volume/pan, mixer mute/solo, send levels, effect params and synth params. Only changed values
 * are touched (some effects, e.g. reverb decay, regenerate on every set). Ramps avoid zipper clicks.
 * Call only when structuralSignature() is unchanged (same channels, effects, sends, routing).
 */
export function applyLiveParams(graph: BuiltGraph, prev: Project, next: Project): void {
  const RAMP = 0.03;
  const prevCh = new Map(prev.channels.map((c) => [c.id, c]));
  for (const ch of next.channels) {
    const was = prevCh.get(ch.id);
    const strip = graph.strips.get(ch.id);
    if (!was || !strip) continue;
    if (was.volumeDb !== ch.volumeDb) strip.gain.gain.rampTo(Tone.dbToGain(ch.volumeDb), RAMP);
    if (was.pan !== ch.pan) strip.pan.pan.rampTo(ch.pan, RAMP);
    if (ch.instrument.type === "synth" && was.instrument.type === "synth") {
      const changed: Record<string, number> = {};
      for (const [k, v] of Object.entries(ch.instrument.params)) if (was.instrument.params[k] !== v) changed[k] = v;
      for (const d of getEngine(ch.instrument.synthId).params) if (d.key in was.instrument.params && !(d.key in ch.instrument.params)) changed[d.key] = d.default; // undone back to "never set"
      if (Object.keys(changed).length) graph.instruments.get(ch.id)?.set(changed);
    } else if (ch.instrument.type === "sampler" && was.instrument.type === "sampler") {
      // defaults fill the gaps, so undoing back to "never set" restores the default too
      const now: Record<string, unknown> = { ...DEFAULT_SAMPLER_PARAMS, ...ch.instrument.params };
      const then: Record<string, unknown> = { ...DEFAULT_SAMPLER_PARAMS, ...was.instrument.params };
      const changed = Object.fromEntries(Object.entries(now).filter(([k, v]) => then[k] !== v));
      if (Object.keys(changed).length) graph.instruments.get(ch.id)?.set(changed as Record<string, number>);
    }
  }
  const prevMix = new Map(prev.mixer.channels.map((m) => [m.id, m]));
  const soloActive = next.mixer.channels.some((c) => c.soloed);
  for (const m of next.mixer.channels) {
    const nodes = graph.mixer.get(m.id);
    const was = prevMix.get(m.id);
    if (!nodes || !was) continue;
    if (was.volumeDb !== m.volumeDb) nodes.volume.volume.rampTo(m.volumeDb, RAMP);
    if (was.pan !== m.pan) nodes.panner.pan.rampTo(m.pan, RAMP);
    if (nodes.duck) {
      if (was.sidechainDepth !== m.sidechainDepth) nodes.duck.scale.max = 1 - m.sidechainDepth;
      const f = nodes.duck.follower;
      if (f instanceof Tone.Follower) { if (was.sidechainRelease !== m.sidechainRelease) f.smoothing = m.sidechainRelease; }
      else { f.parameters.get("attack")!.value = m.sidechainAttack ?? 0.005; f.parameters.get("release")!.value = m.sidechainRelease; }
    }
    nodes.volume.mute = m.muted || (soloActive && !m.soloed && m.kind !== "master");
    m.sends.forEach((send, i) => {
      const g = nodes.sendByIndex[i];
      if (g && was.sends[i]?.levelDb !== send.levelDb) g.gain.rampTo(Tone.dbToGain(send.levelDb), RAMP);
    });
    const enabled = m.effects.filter((f) => f.enabled);
    const wasFx = new Map(was.effects.map((f) => [f.id, f]));
    enabled.forEach((fx, i) => {
      const node = nodes.effects[i];
      const old = wasFx.get(fx.id);
      if (!node || !old) return;
      for (const [k, v] of Object.entries(fx.params)) if (old.params[k] !== v) { try { node.set(k, v); } catch { /* param not live-settable */ } }
    });
    nodes.channel = m;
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

/** Buffer resolver is injected per build so offline render can reuse live buffers. */
export const bufferResolverRef: { current: BufferResolver | null } = { current: null };

export interface ScheduleOptions {
  seed?: number;
  /** where clip audio sources connect: mixer channel input via this lookup */
  onActiveVoices?: (delta: number) => void;
}

/**
 * Schedule an EventList onto the CURRENT Tone transport (live or offline).
 * Returns scheduled ids + a starter for audio clips overlapping the start position.
 */
export function scheduleEvents(
  project: Project,
  events: EventList,
  graph: BuiltGraph,
  resolveBuffer: BufferResolver,
  opts: ScheduleOptions = {},
): { ids: number[]; startAudioAt(startTick: number, atTime?: number): void; wrapAudio(time: number, loopStartTick: number): void; restoreAutomation(): void; disposeSources(): void } {
  const transport = Tone.getTransport();
  const ctx = Tone.getContext(); // capture: schedule callbacks fire while another context may be global
  const rng = mulberry32(opts.seed ?? 1234567);
  const ids: number[] = [];
  const liveSources: Array<Tone.ToneBufferSource | Tone.GrainPlayer> = [];
  const bpm = project.bpm;

  const kitByChannel = new Map<string, { kitId: string }>();
  for (const ch of project.channels) {
    if (ch.instrument.type === "drum-kit") kitByChannel.set(ch.id, { kitId: ch.instrument.kitId });
  }

  for (const ev of events.drums) {
    ids.push(
      transport.schedule((time) => {
        if (ev.probability < 1 && rng() > ev.probability) return;
        const player = graph.drumPlayers.get(ev.channelId);
        if (player) return player.trigger(time, ev.velocity);
        // steps on non-drum channels: samplers fire their (slice of the) sample as a one-shot — the
        // chop/pad workflow depends on this — and synths play C5 for one step, like FL Studio
        const inst = graph.instruments.get(ev.channelId);
        if (inst instanceof SamplerInstrument) inst.trigger(time, ev.velocity);
        else inst?.triggerAttackRelease(72, ticksToSeconds(TICKS_PER_STEP, bpm), time, ev.velocity);
      }, `${Math.max(0, Math.round(ev.tick))}i`),
    );
  }
  for (const ev of events.notes) {
    const durSec = ticksToSeconds(ev.durTicks, bpm);
    ids.push(
      transport.schedule((time) => {
        if (ev.probability < 1 && rng() > ev.probability) return;
        const inst = graph.instruments.get(ev.channelId);
        if (inst) {
          inst.triggerAttackRelease(ev.pitch, durSec, time, ev.velocity);
          return;
        }
        // drum-kit channels play roles by pitch: map C1.. up through kit sounds
        const kit = kitByChannel.get(ev.channelId);
        const player = graph.drumPlayers.get(ev.channelId);
        if (kit && player) {
          const sounds = getKit(kit.kitId).sounds;
          const sound = sounds[((ev.pitch % sounds.length) + sounds.length) % sounds.length]!;
          player.setBuffer(getDrumBuffer(kit.kitId, sound.id));
          player.trigger(time, ev.velocity);
        }
      }, `${Math.max(0, Math.round(ev.tick))}i`),
    );
  }

  const startAudioEvent = (ev: (typeof events.audio)[number], time: number, extraOffsetSec: number) => {
    let buffer = resolveBuffer(ev.assetId);
    if (!buffer) return;
    // stretched or pitched at the same length: the finished copy if it's ready, live grains until then
    const warped = isGranular(ev) ? warpedBuffer(buffer, ev.stretch, ev.pitchSemitones) : null;
    if (warped) buffer = warped;
    if (ev.reversed) buffer = reversedOf(buffer);
    const target = graph.mixer.get(ev.mixerChannelId ?? MASTER_ID) ?? graph.mixer.get(MASTER_ID)!;
    const env = new Tone.Gain({ gain: Tone.dbToGain(ev.gainDb), context: ctx });
    env.connect(target.input);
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
    const g = env.gain;
    const base = Tone.dbToGain(ev.gainDb);
    if (ev.fadeInSec > 0 && extraOffsetSec < ev.fadeInSec) {
      g.setValueAtTime(base * (extraOffsetSec / ev.fadeInSec), time);
      g.linearRampToValueAtTime(base, time + (ev.fadeInSec - extraOffsetSec));
    }
    if (ev.fadeOutSec > 0) {
      const foStart = time + remainDur - ev.fadeOutSec;
      if (foStart > time) {
        g.setValueAtTime(base, foStart);
        g.linearRampToValueAtTime(0, time + remainDur);
      }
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
    liveSources.push(source);
  };

  for (const ev of events.audio) {
    if (ev.reversed) { const b = resolveBuffer(ev.assetId); if (b) reversedOf(b); } // now, not when it must sound
    ids.push(transport.schedule((time) => startAudioEvent(ev, time, 0), `${Math.max(0, Math.round(ev.tick))}i`));
  }

  for (const ev of events.automation) {
    ids.push(
      transport.schedule((time) => {
        applyAutomationValue(project, graph, ev.target, ev.value, time, ticksToSeconds(ev.rampTicks, bpm));
      }, `${Math.max(0, Math.round(ev.tick))}i`),
    );
  }

  // what each automated control should be at a tick: its last move, or the mixer's own setting before the first
  const automated = new Map<string, AutomationEvent[]>();
  for (const ev of events.automation) { const k = JSON.stringify(ev.target); const list = automated.get(k); if (list) list.push(ev); else automated.set(k, [ev]); }
  const chaseAutomation = (tick: number, time: number) => {
    for (const list of automated.values()) {
      const last = list.filter((e) => e.tick <= tick).pop();
      const value = last ? last.value : settingAsAutomation(project, list[0]!.target);
      if (value !== null) applyAutomationValue(project, graph, list[0]!.target, value, time);
    }
  };

  return {
    ids,
    /** start audio clips already in progress at startTick (seek, mid-song play, edit-while-playing) */
    startAudioAt(startTick: number, atTime = Tone.now() + 0.05) {
      chaseAutomation(startTick, atTime);
      for (const r of audioInProgress(events.audio, startTick, bpm)) startAudioEvent(events.audio[r.index]!, atTime, r.offsetSec);
    },
    /** loop wrap at `time`: cut whatever is still sounding (it would ring past the loop end and
     *  double up with the next pass), then resume the clips that span the loop start */
    wrapAudio(time: number, loopStartTick: number) {
      chaseAutomation(loopStartTick, time);
      for (const src of liveSources.splice(0)) { try { src.stop(time); } catch { /* already stopped */ } }
      for (const r of audioInProgress(events.audio, loopStartTick, bpm)) startAudioEvent(events.audio[r.index]!, time, r.offsetSec);
    },
    /** stopped: automated controls go back to where the mixer shows them */
    restoreAutomation() { chaseAutomation(-1, Tone.now()); },
    disposeSources() {
      liveSources.splice(0).forEach((s) => { try { s.stop(); s.dispose(); } catch {} });
    },
  };
}

const VOLUME_MIN = -60, VOLUME_SPAN = 72;

/** The control's own setting on automation's 0–1 scale; null when the thing it points at is gone. */
export function settingAsAutomation(project: Project, target: { kind: string; mixerChannelId?: string; channelId?: string; effectId?: string; param?: string }): number | null {
  const m = project.mixer.channels.find((c) => c.id === target.mixerChannelId);
  if (target.kind === "bpm") return (project.bpm - 20) / 380;
  if (target.kind === "channel-volume") { const c = project.channels.find((x) => x.id === target.channelId); return c ? (c.volumeDb - VOLUME_MIN) / VOLUME_SPAN : null; }
  if (!m) return null;
  if (target.kind === "mixer-volume") return (m.volumeDb - VOLUME_MIN) / VOLUME_SPAN;
  if (target.kind === "mixer-pan") return (m.pan + 1) / 2;
  const fx = m.effects.find((f) => f.id === target.effectId);
  const desc = fx && EFFECT_DEFS[fx.type].params.find((p) => p.key === target.param);
  return desc ? ((fx.params[desc.key] ?? desc.default) - desc.min) / (desc.max - desc.min) : null;
}

export function applyAutomationValue(
  project: Project,
  graph: BuiltGraph,
  target: { kind: string; mixerChannelId?: string; channelId?: string; effectId?: string; param?: string },
  norm: number,
  time: number,
  rampSec = 0,
): void {
  const ramp = Math.max(0.02, rampSec);
  if (target.kind === "mixer-volume" && target.mixerChannelId) {
    const nodes = graph.mixer.get(target.mixerChannelId);
    if (nodes && !nodes.volume.mute) nodes.volume.volume.linearRampTo(VOLUME_MIN + norm * VOLUME_SPAN, ramp, time); // a ramp would un-mute it
  } else if (target.kind === "mixer-pan" && target.mixerChannelId) {
    const nodes = graph.mixer.get(target.mixerChannelId);
    nodes?.panner.pan.linearRampTo(norm * 2 - 1, ramp, time);
  } else if (target.kind === "bpm") {
    Tone.getTransport().bpm.linearRampTo(20 + norm * 380, ramp, time);
  } else if (target.kind === "effect-param" && target.mixerChannelId && target.effectId && target.param) {
    const chan = project.mixer.channels.find((c) => c.id === target.mixerChannelId);
    const fxIndex = chan?.effects.filter((f) => f.enabled).findIndex((f) => f.id === target.effectId) ?? -1;
    const nodes = graph.mixer.get(target.mixerChannelId);
    const fx = chan?.effects.find((f) => f.id === target.effectId);
    if (nodes && fx && fxIndex >= 0 && nodes.effects[fxIndex]) {
      const desc = EFFECT_DEFS[fx.type].params.find((p) => p.key === target.param);
      if (desc) nodes.effects[fxIndex]!.set(target.param, desc.min + norm * (desc.max - desc.min));
    }
  } else if (target.kind === "channel-volume" && target.channelId) {
    graph.strips.get(target.channelId)?.gain.gain.linearRampTo(Tone.dbToGain(VOLUME_MIN + norm * VOLUME_SPAN), ramp, time);
  }
}

/** Metronome scheduling on the current transport. Returns schedule ids. */
let tickBuf: AudioBuffer | null = null;
let tockBuf: AudioBuffer | null = null;
export function scheduleMetronome(project: Project, destination: Tone.ToneAudioNode, bars: number): number[] {
  if (!tickBuf) tickBuf = bufferFromMono(synthMetronomeTick(true), FACTORY_RATE);
  if (!tockBuf) tockBuf = bufferFromMono(synthMetronomeTick(false), FACTORY_RATE);
  const transport = Tone.getTransport();
  const ctx = Tone.getContext();
  const ids: number[] = [];
  const { num, den } = project.timeSignature;
  const beatTicks = (96 * 4) / den;
  const totalBeats = bars * num;
  for (let b = 0; b < totalBeats; b++) {
    const accent = b % num === 0;
    ids.push(
      transport.schedule((time) => {
        const src = new Tone.ToneBufferSource({ url: (accent ? tickBuf : tockBuf) as any, context: ctx });
        const g = new Tone.Gain({ gain: 0.5, context: ctx });
        src.connect(g);
        g.connect(destination);
        src.start(time);
        src.onended = () => { if (!isOfflineContext(src.context)) { try { src.dispose(); g.dispose(); } catch {} } };
      }, `${b * beatTicks}i`),
    );
  }
  return ids;
}
