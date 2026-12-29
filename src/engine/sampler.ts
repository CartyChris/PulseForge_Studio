/**
 * Sampler instrument: plays an AudioBuffer across the keyboard with ADSR, filter with its own envelope,
 * LFO, loop points, key zones, polyphony/mono, portamento, reverse, velocity response.
 * Also used (with pitchTrack off) as the drum-channel player.
 */
import * as Tone from "tone";
import type { InstrumentInstance, ParamDesc } from "./instruments";
import { VoiceBank, isOfflineContext, type NoteOpts, type SampleHit } from "./voice";
import { bufferResolverRef } from "./graph";
import { StereoPan } from "./stereo-pan";

export { isOfflineContext };

export interface SampleZone { assetId: string; root: number; lo: number; hi: number }

export interface SamplerParams {
  rootNote: number;
  startNorm: number;
  endNorm: number;
  loop: boolean;
  loopStartNorm: number;
  loopEndNorm: number;
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  filterHz: number;
  gainDb: number;
  pan: number;
  polyphony: number;
  mono: boolean;
  portamento: number;
  reverse: boolean;
  velocityAmount: number;
  pitchTrack: boolean;
  oneShot: boolean;
  filterQ: number;
  filterEnv: number;
  filterAttack: number;
  filterDecay: number;
  lfoRate: number;
  lfoPitch: number;
  lfoFilter: number;
  zones: SampleZone[];
}

export const DEFAULT_SAMPLER_PARAMS: SamplerParams = {
  rootNote: 60, startNorm: 0, endNorm: 1, loop: false, loopStartNorm: 0, loopEndNorm: 1,
  attack: 0.002, decay: 0.1, sustain: 1, release: 0.1, filterHz: 20000, gainDb: 0, pan: 0,
  polyphony: 8, mono: false, portamento: 0, reverse: false, velocityAmount: 1, pitchTrack: true,
  oneShot: false, filterQ: 1, filterEnv: 0, filterAttack: 0.002, filterDecay: 0.3, lfoRate: 5, lfoPitch: 0, lfoFilter: 0, zones: [],
};

const D = DEFAULT_SAMPLER_PARAMS;
/** the sampler's controls for the Instrument page (0/1 = off/on) */
export const SAMPLER_CONTROLS: ParamDesc[] = [
  { key: "rootNote", name: "Root Note", min: 12, max: 108, default: D.rootNote, step: 1 },
  { key: "startNorm", name: "Start", min: 0, max: 1, default: 0, step: 0.001 },
  { key: "endNorm", name: "End", min: 0, max: 1, default: 1, step: 0.001 },
  { key: "gainDb", name: "Gain (dB)", min: -48, max: 24, default: 0, step: 0.5 },
  { key: "pan", name: "Pan", min: -1, max: 1, default: 0, step: 0.05 },
  { key: "velocityAmount", name: "Velocity Sens.", min: 0, max: 1, default: 1, step: 0.01 },
  { key: "loop", name: "Loop", min: 0, max: 1, default: 0, step: 1, choices: ["Off", "On"] },
  { key: "loopStartNorm", name: "Loop Start", min: 0, max: 1, default: 0, step: 0.001 },
  { key: "loopEndNorm", name: "Loop End", min: 0, max: 1, default: 1, step: 0.001 },
  { key: "reverse", name: "Reverse", min: 0, max: 1, default: 0, step: 1, choices: ["Off", "On"] },
  { key: "pitchTrack", name: "Follow Keys", min: 0, max: 1, default: 1, step: 1, choices: ["One pitch", "Pitch follows keys"] },
  { key: "oneShot", name: "Play Mode", min: 0, max: 1, default: 0, step: 1, choices: ["Hold: stops with the note", "One-shot: plays to the end"] },
  { key: "filterHz", name: "Filter Cutoff", min: 40, max: 20000, default: D.filterHz, step: 10 },
  { key: "filterQ", name: "Resonance", min: 0, max: 24, default: D.filterQ, step: 0.1 },
  { key: "filterEnv", name: "Filter Env Amt", min: 0, max: 8, default: 0, step: 0.05 },
  { key: "filterAttack", name: "Filter Attack", min: 0.001, max: 4, default: D.filterAttack, step: 0.001 },
  { key: "filterDecay", name: "Filter Decay", min: 0.01, max: 4, default: D.filterDecay, step: 0.01 },
  { key: "attack", name: "Attack", min: 0.001, max: 4, default: D.attack, step: 0.001 },
  { key: "decay", name: "Decay", min: 0.01, max: 4, default: D.decay, step: 0.01 },
  { key: "sustain", name: "Sustain", min: 0, max: 1, default: 1, step: 0.01 },
  { key: "release", name: "Release", min: 0.01, max: 4, default: D.release, step: 0.01 },
  { key: "lfoRate", name: "LFO Rate", min: 0.05, max: 20, default: D.lfoRate, step: 0.05 },
  { key: "lfoPitch", name: "LFO→Pitch", min: 0, max: 12, default: 0, step: 0.05 },
  { key: "lfoFilter", name: "LFO→Filter", min: 0, max: 1, default: 0, step: 0.01 },
  { key: "polyphony", name: "Voices", min: 1, max: 32, default: D.polyphony, step: 1 },
  { key: "mono", name: "Mono", min: 0, max: 1, default: 0, step: 1, choices: ["Chords", "One note at a time"] },
  { key: "portamento", name: "Glide", min: 0, max: 2, default: 0, step: 0.01 },
];

const END_FADE = 0.004;

export class SamplerInstrument implements InstrumentInstance {
  output: Tone.Gain;
  private panner: StereoPan;
  private bank: VoiceBank;
  private params: SamplerParams;
  /** what plays the key zones' samples: the one this graph was built with (live or a render) */
  private resolve = bufferResolverRef.current;
  /** prepared copies: reversed, cut to the slice, last few milliseconds faded so it never stops with a click */
  private cuts = new Map<AudioBuffer, { key: string; cut: AudioBuffer }>();
  private forced: number | null = null;

  constructor(private buffer: AudioBuffer | null, params: SamplerParams) {
    const p = (this.params = { ...DEFAULT_SAMPLER_PARAMS, ...params });
    const looping = () => p.loop && !p.oneShot;
    this.output = new Tone.Gain(Tone.dbToGain(p.gainDb));
    this.panner = new StereoPan(p.pan);
    this.bank = new VoiceBank(Tone.getContext(), {
      voices: () => p.polyphony, mono: () => p.mono, glide: () => (p.pitchTrack ? p.portamento : 0), glideAlways: true, linear: true,
      env: () => p, oneShot: () => p.oneShot,
      filter: {
        stages: 1, cutoff: () => p.filterHz, q: () => p.filterQ, octaves: () => p.filterEnv,
        env: () => ({ attack: p.filterAttack, decay: p.filterDecay, sustain: 0, release: p.release }),
        lfo: () => ({ rate: p.lfoRate, cents: p.lfoFilter * 2400 }),
        needed: () => p.pitchTrack || p.filterHz < 19999 || p.filterEnv > 0 || p.lfoFilter > 0, // drum pads: leave it out
      },
      vibrato: () => ({ rate: p.lfoRate, semis: p.lfoPitch }),
      sample: (midi): SampleHit | null => {
        const zone = p.zones.find((z) => midi >= z.lo && midi <= z.hi && this.resolve?.(z.assetId));
        const source = zone ? this.resolve!(zone.assetId) : this.buffer;
        if (!source) return null;
        const root = this.forced ?? (p.pitchTrack ? zone?.root ?? p.rootNote : midi);
        const loop: [number, number] = [p.loopStartNorm * source.duration, Math.max(p.loopStartNorm * source.duration + 0.01, p.loopEndNorm * source.duration)];
        return looping() ? { buffer: this.prepared(source, true), root, loop, at: p.startNorm * source.duration } : { buffer: this.prepared(source, false), root };
      },
    });
    Tone.connect(this.bank.out, this.panner);
    this.panner.connect(this.output);
  }

  private endsQuietly(src: AudioBuffer): boolean {
    for (let c = 0; c < src.numberOfChannels; c++) if (Math.abs(src.getChannelData(c)[src.length - 1]!) > 0.0005) return false;
    return true;
  }
  private prepared(src: AudioBuffer, loops: boolean): AudioBuffer {
    const { startNorm, endNorm, reverse } = this.params;
    const from = loops ? 0 : Math.min(src.length - 1, Math.floor(startNorm * src.length));
    const to = loops ? src.length : Math.min(src.length, Math.max(from + Math.ceil(src.sampleRate * 0.01), Math.ceil(endNorm * src.length)));
    if (from === 0 && to === src.length && !reverse && (loops || this.endsQuietly(src))) return src;
    const key = `${from} ${to} ${reverse} ${loops}`;
    const had = this.cuts.get(src);
    if (had?.key === key) return had.cut;
    const len = to - from, fade = loops ? 0 : Math.min(len >> 2, Math.round(src.sampleRate * END_FADE));
    const cut = new AudioBuffer({ length: len, numberOfChannels: src.numberOfChannels, sampleRate: src.sampleRate });
    for (let c = 0; c < src.numberOfChannels; c++) {
      const x = src.getChannelData(c), y = cut.getChannelData(c);
      if (reverse) for (let i = 0; i < len; i++) y[i] = x[src.length - 1 - from - i]!;
      else y.set(x.subarray(from, to));
      for (let i = 0; i < fade; i++) y[len - 1 - i]! *= i / fade;
    }
    this.cuts.set(src, { key, cut });
    return cut;
  }

  private loudness(velocity: number): number {
    return 1 - this.params.velocityAmount + velocity * this.params.velocityAmount;
  }

  triggerAttackRelease(midi: number, durSec: number, time: number, velocity: number, opts?: NoteOpts): void {
    this.bank.play(midi, Math.max(durSec, this.params.attack + 0.01), time, this.loudness(velocity), this.params.pitchTrack ? opts : { ...opts, glides: [] });
  }
  attack(midi: number, time: number, velocity: number): void {
    this.bank.hold(midi, time, this.loudness(velocity));
  }
  release(midi: number, time: number): void {
    if (!this.params.oneShot) this.bank.lift(midi, time);
  }

  /** Drum-style hit, whole sample, at its natural pitch or some semitones away. */
  trigger(time: number, velocity: number, opts?: { pitch?: number; pan?: number }): void {
    const root = this.params.rootNote, pitch = opts?.pitch ?? 0;
    this.forced = root;
    // the sample ends by itself: the voice stays open a little longer, so a very short one is still heard when a busy page hands it over late
    const spare = this.params.loop && !this.params.oneShot ? 0 : 0.1;
    this.bank.play(root + pitch, (this.buffer?.duration ?? 1) / Math.pow(2, pitch / 12) + spare, time, this.loudness(velocity), { pan: opts?.pan });
    this.forced = null;
  }

  connect(dest: Tone.ToneAudioNode | AudioNode): void { this.output.connect(dest as any); }
  releaseAll(time?: number, fade?: number): void { this.bank.allOff(time, fade); }
  bend(semitones: number, time?: number): void { this.bank.bend(semitones, time); }
  mod(amount: number, time?: number): void { this.bank.mod(amount, time); }

  /** accepts numbers, on/off as true/false or 1/0, and zones */
  set(params: Record<string, unknown>): void {
    const p = this.params as unknown as Record<string, unknown>;
    for (const [k, v] of Object.entries(params)) {
      if (k === "zones") p.zones = Array.isArray(v) ? v : [];
      else if (!(k in p)) continue;
      else if (typeof p[k] === "boolean") p[k] = Number(v) > 0.5;
      else if (Number.isFinite(v)) p[k] = v;
    }
    this.bank.refresh();
    if ("pan" in params) this.panner.pan.rampTo(this.params.pan, 0.03);
    if ("gainDb" in params) this.output.gain.rampTo(Tone.dbToGain(this.params.gainDb), 0.03);
  }

  setBuffer(buffer: AudioBuffer | null): void {
    this.buffer = buffer;
    this.cuts.clear();
  }

  dispose(): void {
    this.releaseAll();
    setTimeout(() => {
      this.bank.dispose();
      try { this.panner.dispose(); this.output.dispose(); } catch {}
    }, 100);
  }
}

/** A damaged file can hold samples that are not numbers. One of them silences every filter and echo it passes for good. */
export function mendSamples(buf: AudioBuffer): void {
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const x = buf.getChannelData(c);
    for (let i = 0; i < x.length; i++) if (!(Math.abs(x[i]!) < 1e6)) x[i] = 0;
  }
}

/** Build an AudioBuffer from mono Float32 DSP output. */
export function bufferFromMono(data: Float32Array, sampleRate: number): AudioBuffer {
  const buf = new AudioBuffer({ length: data.length, numberOfChannels: 1, sampleRate });
  buf.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
  return buf;
}
