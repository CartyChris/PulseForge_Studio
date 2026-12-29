/**
 * Audio-graph construction, shared verbatim by live playback (engine.ts) and offline export (render.ts).
 * Whatever context Tone currently has (live or offline) is where the graph is built. What plays on it
 * comes from scheduler.ts.
 */
import * as Tone from "tone";
import type { Project, MixerChannel } from "../../shared/project";
import { MASTER_ID } from "../../shared/project";
import { controlValue, effectControls } from "./effects";
import { createSlot, type EffectSlot } from "./fx/slot";
import { createInstrument, getEngine, type InstrumentInstance } from "./instruments";
import { SamplerInstrument, DEFAULT_SAMPLER_PARAMS, bufferFromMono } from "./sampler";
import { getKitSound } from "./kits";
import { FACTORY_RATE, synthMetronomeTick } from "./dsp";
import type { EventList } from "./events";
import { createDuckFollower } from "./duck";
import { mixGates } from "./solo";
import { StereoPan } from "./stereo-pan";

export interface MixerNodes {
  channel: MixerChannel;
  input: Tone.Gain;
  volume: Tone.Volume;
  panner: StereoPan;
  /** the finished channel: closed when it is muted or another one is soloed, whatever its fader does */
  post: Tone.Gain;
  /** the way to its output: closed while only its sends are wanted (a soloed reverb) */
  out: Tone.Gain;
  /** one per effect of the channel, in order, bypassed ones too */
  effects: EffectSlot[];
  sendGains: Tone.Gain[];
  /** send gain per index of channel.sends (null where the send was skipped) — for live level edits */
  sendByIndex: (Tone.Gain | null)[];
  duck?: { follower: Tone.Follower | AudioWorkletNode; scale: Tone.Scale; gain: Tone.Gain };
  meter?: Tone.Meter;
}

export interface BuiltGraph {
  mixer: Map<string, MixerNodes>;
  /** where parts without a mixer channel play into the master */
  direct: Tone.Gain;
  instruments: Map<string, InstrumentInstance>; // channelId -> instrument
  drumPlayers: Map<string, SamplerInstrument>; // channelId (drum-sound channels) -> player
  /** rack channel volume/pan stages — live-editable without a rebuild */
  strips: Map<string, { gain: Tone.Gain; pan: StereoPan }>;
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

/** What an export has to build: the rest of the song's effects and instruments would only cost time. */
export interface Needed { channels: Set<string>; strips: Set<string> }

/** The rack channels that play in `events` and can be heard, and the mixer channels their sound runs through. */
export function soundsIn(project: Project, events: EventList): Needed {
  const chans = project.mixer.channels, byId = new Map(chans.map((c) => [c.id, c])), gates = mixGates(chans);
  const feeds = (id: string | null | undefined): string | null => (id && byId.has(id) ? id : null);
  const passes = (id: string | null) => (id ? gates.strips.get(id)!.on || byId.get(id)!.sends.some((s) => s.preFader) : gates.direct);
  const plays = new Set([...events.notes, ...events.drums].filter((e) => !e.silent).map((e) => e.channelId));
  const channels = new Set(project.channels.filter((c) => plays.has(c.id) && passes(feeds(c.mixerChannelId))).map((c) => c.id));
  const strips = new Set<string>([MASTER_ID]);
  for (const id of [...project.channels.filter((c) => channels.has(c.id)).map((c) => feeds(c.mixerChannelId)), ...events.audio.map((e) => feeds(e.mixerChannelId))]) if (id && passes(id)) strips.add(id);
  for (const id of strips) { // a Set grows while it is walked
    const c = byId.get(id);
    for (const next of c && c.kind !== "master" ? [feeds(c.outputId), ...c.sends.map((s) => feeds(s.toChannelId))] : []) if (next) strips.add(next);
  }
  for (const id of strips) if (byId.has(id) && !gates.strips.get(id)!.on) strips.delete(id);
  return { channels, strips };
}

export function buildGraph(project: Project, destination: Tone.ToneAudioNode | AudioNode, withMeters: boolean, needed?: Needed): BuiltGraph {
  const mixer = new Map<string, MixerNodes>();
  const disposables: Array<{ dispose(): unknown }> = [];
  const gates = mixGates(project.mixer.channels), gate = (open: boolean | undefined) => new Tone.Gain(open ? 1 : 0);

  // 1. create all mixer channel strips
  for (const ch of project.mixer.channels) {
    const input = new Tone.Gain(1);
    const volume = new Tone.Volume(ch.volumeDb);
    const panner = new StereoPan(ch.pan);
    const open = gates.strips.get(ch.id)!, post = gate(open.on), out = gate(open.out);
    const effects: EffectSlot[] = [];
    let head: Tone.ToneAudioNode = input;
    for (const fx of needed && !needed.strips.has(ch.id) ? [] : ch.effects) {
      const slot = createSlot(fx, project.bpm);
      head.connect(slot.input);
      head = slot.output;
      effects.push(slot);
    }
    let duck: MixerNodes["duck"];
    if (ch.sidechainFromId) {
      const duckGain = new Tone.Gain(0); // signal-driven: follower adds (1-env)
      const release = ch.sidechainRelease ?? 0.12;
      const own = ch.sidechainAttack !== undefined ? createDuckFollower(ch.sidechainAttack, release) : null, follower = own ?? new Tone.Follower(release);
      const scale = new Tone.Scale(1, 1 - (ch.sidechainDepth ?? 0.85)); // env 0..1 -> gain 1..floor
      if (ch.sidechainAttack !== undefined && !own) { // no worklets here: Tone's follower reads an average, ours reads peaks and then some
        const lift = new Tone.WaveShaper((x: number) => Math.min(1, Math.max(0, x) * 2.5), 1025);
        (follower as Tone.Follower).chain(lift, scale);
        disposables.push(lift);
      } else Tone.connect(follower as Tone.ToneAudioNode, scale);
      scale.connect(duckGain.gain);
      head.connect(duckGain);
      head = duckGain;
      duck = { follower, scale, gain: duckGain };
    }
    head.connect(volume);
    volume.connect(panner);
    panner.connect(post);
    post.connect(out);
    let meter: Tone.Meter | undefined;
    if (withMeters) {
      meter = new Tone.Meter({ smoothing: 0.7 });
      post.connect(meter);
    }
    mixer.set(ch.id, { channel: ch, input, volume, panner, post, out, effects, sendGains: [], sendByIndex: [], duck, meter });
  }

  // 2. routing: channel -> output (default master), sends, sidechain keys
  for (const ch of project.mixer.channels) {
    const nodes = mixer.get(ch.id)!;
    if (ch.kind === "master") {
      nodes.out.connect(destination as any);
    } else {
      const target = mixer.get(ch.outputId ?? MASTER_ID) ?? mixer.get(MASTER_ID)!;
      nodes.out.connect(target.input);
    }
    for (const [i, send] of ch.sends.entries()) {
      const target = mixer.get(send.toChannelId);
      if (!target || send.toChannelId === ch.id) { nodes.sendByIndex.push(null); continue; }
      const g = new Tone.Gain(gates.strips.get(ch.id)!.sends[i] ? Tone.dbToGain(send.levelDb) : 0);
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
  const instruments = new Map<string, InstrumentInstance>();
  const drumPlayers = new Map<string, SamplerInstrument>();
  const strips = new Map<string, { gain: Tone.Gain; pan: StereoPan }>();
  const direct = gate(gates.direct);
  direct.connect(mixer.get(MASTER_ID)!.input);
  const resolveOut = (id: string | null): Tone.Gain => (id && id !== MASTER_ID ? mixer.get(id)?.input : null) ?? direct;

  for (const ch of project.channels) {
    if (needed && !needed.channels.has(ch.id)) continue;
    const chanGain = new Tone.Gain(Tone.dbToGain(ch.volumeDb));
    const chanPan = new StereoPan(ch.pan);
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
      const trimDb = inst.params.trimDb; // an old song's level for a sound that has since become louder
      const trim = trimDb ? new Tone.Gain(Tone.dbToGain(trimDb)) : null;
      if (trim) { trim.connect(chanGain); disposables.push(trim); }
      instObj.connect(trim ?? chanGain);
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
      if (m.duck) { try { if (m.duck.follower instanceof Tone.Follower) m.duck.follower.dispose(); else { m.duck.follower.port.postMessage("stop"); m.duck.follower.disconnect(); } m.duck.scale.dispose(); m.duck.gain.dispose(); } catch {} }
      try { m.input.dispose(); m.volume.dispose(); m.panner.dispose(); m.post.dispose(); m.out.dispose(); m.meter?.dispose(); } catch {}
    }
    disposables.push(direct);
    disposables.forEach((d) => { try { d.dispose(); } catch {} });
  }

  return { mixer, direct, instruments, drumPlayers, strips, dispose };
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
  const then = mixGates(prev.mixer.channels), now = mixGates(next.mixer.channels), GATE = 0.01;
  if (then.direct !== now.direct) graph.direct.gain.rampTo(now.direct ? 1 : 0, GATE);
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
    const before = then.strips.get(m.id)!, open = now.strips.get(m.id)!;
    if (before.on !== open.on) nodes.post.gain.rampTo(open.on ? 1 : 0, GATE);
    if (before.out !== open.out) nodes.out.gain.rampTo(open.out ? 1 : 0, GATE);
    m.sends.forEach((send, i) => {
      const g = nodes.sendByIndex[i];
      if (g && (was.sends[i]?.levelDb !== send.levelDb || before.sends[i] !== open.sends[i])) g.gain.rampTo(open.sends[i] ? Tone.dbToGain(send.levelDb) : 0, RAMP);
    });
    m.effects.forEach((fx, i) => {
      const old = was.effects[i];
      if (old && (old !== fx || prev.bpm !== next.bpm)) nodes.effects[i]?.update(old, fx, prev.bpm, next.bpm);
    });
    nodes.channel = m;
  }
}

/** Buffer resolver is injected per build so offline render can reuse live buffers. */
export const bufferResolverRef: { current: BufferResolver | null } = { current: null };

const VOLUME_MIN = -60, VOLUME_SPAN = 72;

/** The control's own setting on automation's 0–1 scale; null when the thing it points at is gone. */
export function settingAsAutomation(project: Project, target: { kind: string; mixerChannelId?: string; channelId?: string; effectId?: string; param?: string }): number | null {
  const m = project.mixer.channels.find((c) => c.id === target.mixerChannelId);
  if (target.kind === "channel-volume") { const c = project.channels.find((x) => x.id === target.channelId); return c ? (c.volumeDb - VOLUME_MIN) / VOLUME_SPAN : null; }
  if (!m) return null;
  if (target.kind === "mixer-volume") return (m.volumeDb - VOLUME_MIN) / VOLUME_SPAN;
  if (target.kind === "mixer-pan") return (m.pan + 1) / 2;
  const fx = m.effects.find((f) => f.id === target.effectId);
  const desc = fx && effectControls(fx.type).find((p) => p.key === target.param);
  return desc ? (controlValue(fx, desc) - desc.min) / (desc.max - desc.min) : null;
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
    nodes?.volume.volume.linearRampTo(VOLUME_MIN + norm * VOLUME_SPAN, ramp, time);
  } else if (target.kind === "mixer-pan" && target.mixerChannelId) {
    const nodes = graph.mixer.get(target.mixerChannelId);
    nodes?.panner.pan.linearRampTo(norm * 2 - 1, ramp, time);
  } else if (target.kind === "effect-param" && target.mixerChannelId && target.effectId && target.param) {
    const chan = project.mixer.channels.find((c) => c.id === target.mixerChannelId);
    const fxIndex = chan?.effects.findIndex((f) => f.id === target.effectId) ?? -1;
    const slot = graph.mixer.get(target.mixerChannelId)?.effects[fxIndex];
    const desc = slot && effectControls(chan!.effects[fxIndex]!.type).find((p) => p.key === target.param);
    if (desc) slot.set(target.param, desc.min + norm * (desc.max - desc.min), time, ramp);
  } else if (target.kind === "channel-volume" && target.channelId) {
    graph.strips.get(target.channelId)?.gain.gain.linearRampTo(Tone.dbToGain(VOLUME_MIN + norm * VOLUME_SPAN), ramp, time);
  }
}

/** A click on every beat, louder ones on the first of the bar. The scheduler asks for them as the song goes, so they never run out. */
export interface Clicks { every: number; perBar: number; play(time: number, accent: boolean): void }

let tickBuf: AudioBuffer | null = null;
let tockBuf: AudioBuffer | null = null;
export function metronome(project: Project, destination: Tone.ToneAudioNode | AudioNode): Clicks {
  tickBuf ??= bufferFromMono(synthMetronomeTick(true), FACTORY_RATE);
  tockBuf ??= bufferFromMono(synthMetronomeTick(false), FACTORY_RATE);
  const ctx = Tone.getContext(), { num, den } = project.timeSignature;
  return {
    every: (96 * 4) / den, perBar: num,
    play(time, accent) {
      const src = new Tone.ToneBufferSource({ url: (accent ? tickBuf : tockBuf) as any, context: ctx });
      const g = new Tone.Gain({ gain: 0.5, context: ctx });
      src.connect(g);
      Tone.connect(g, destination as AudioNode);
      src.onended = () => { try { src.dispose(); g.dispose(); } catch {} };
      src.start(time);
    },
  };
}
