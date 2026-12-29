/**
 * Playing by hand: keys, MIDI controllers and pads. Notes start at the audio clock's current time instead of
 * behind the transport's 50 ms scheduling lookahead, and every note that starts here is tracked so it can end.
 */
import * as Tone from "tone";
import type { Project } from "../../shared/project";
import { FACTORY_RATE, synthMetronomeTick } from "./dsp";
import { getDrumBuffer, type BuiltGraph } from "./graph";
import type { InstrumentInstance } from "./instruments";
import { chokeOthers } from "./scheduler";
import { getKit } from "./kits";
import { bufferFromMono, SamplerInstrument } from "./sampler";

/** Held notes, bend and mod are optional on an instrument; one without them plays short notes. */
type Playable = InstrumentInstance & {
  attack?(midi: number, time: number, velocity: number): void;
  release?(midi: number, time: number): void;
  bend?(semitones: number, time?: number): void;
  mod?(amount: number, time?: number): void;
};

/** Just past "now", so a note's first milliseconds are not already gone when the audio thread reads them. */
const LEAD_SEC = 0.005;
/** How long an instrument that cannot hold a note plays instead. */
const SHORT_NOTE_SEC = 0.6;

export class LivePlayer {
  private held = new Map<string, Set<number>>();
  constructor(private graph: () => BuiltGraph | null, private project: () => Project | null) {}

  private now(): number { return Tone.getContext().rawContext.currentTime + LEAD_SEC; }
  private instrument(channelId: string): Playable | undefined { return this.graph()?.instruments.get(channelId); }

  /** returns the audio time the note was started at, or null when the channel has nothing to play */
  noteOn(channelId: string, midi: number, velocity: number): number | null {
    const t = this.now();
    const inst = this.instrument(channelId);
    if (!inst) return this.hit(channelId, velocity, midi);
    this.noteOff(channelId, midi);
    try {
      if (typeof inst.attack === "function" && typeof inst.release === "function") {
        inst.attack(midi, t, velocity);
        const on = this.held.get(channelId) ?? new Set();
        this.held.set(channelId, on.add(midi));
      } else inst.triggerAttackRelease(midi, SHORT_NOTE_SEC, t, velocity);
    } catch { return null; }
    return t;
  }

  noteOff(channelId: string, midi: number): void {
    if (!this.held.get(channelId)?.delete(midi)) return;
    try { this.instrument(channelId)?.release?.(midi, this.now()); } catch {}
  }

  /** a pad: a drum's whole sound, once; a sample for `durSec`, or all of it */
  hit(channelId: string, velocity: number, midi?: number, durSec?: number): number | null {
    const t = this.now(), graph = this.graph(), project = this.project();
    if (graph && project) chokeOthers(graph, project, channelId, t);
    const inst = this.instrument(channelId);
    if (inst instanceof SamplerInstrument) {
      if (durSec && midi !== undefined) inst.triggerAttackRelease(midi, durSec, t, velocity);
      else inst.trigger(t, velocity);
      return t;
    }
    const player = this.graph()?.drumPlayers.get(channelId);
    if (!player) return null;
    const ref = this.project()?.channels.find((c) => c.id === channelId)?.instrument;
    if (ref?.type === "drum-kit" && midi !== undefined) { // a whole kit on one channel: the key picks the sound, as in playback
      const sounds = getKit(ref.kitId).sounds;
      player.setBuffer(getDrumBuffer(ref.kitId, sounds[midi % sounds.length]!.id));
    }
    player.trigger(t, velocity);
    return t;
  }

  allNotesOff(): void {
    for (const [channelId, notes] of this.held) for (const midi of [...notes]) this.noteOff(channelId, midi);
    this.held.clear();
  }

  /** the instruments are about to be replaced: their notes end with them */
  forget(): void { this.held.clear(); }

  bend(channelId: string, semitones: number): void { try { this.instrument(channelId)?.bend?.(semitones, this.now()); } catch {} }
  mod(channelId: string, amount: number): void { try { this.instrument(channelId)?.mod?.(amount, this.now()); } catch {} }
}

export const countInSeconds = (project: Project, bars: number): number => bars * project.timeSignature.num * (60 / project.bpm) * (4 / project.timeSignature.den);

/** Metronome clicks on the audio clock, before the transport starts. Returns a cancel function. */
export function countInClicks(project: Project, destination: Tone.ToneAudioNode, bars: number, startAt: number): () => void {
  const beats = bars * project.timeSignature.num;
  const beatSec = countInSeconds(project, bars) / Math.max(1, beats);
  const bufs = [true, false].map((accent) => bufferFromMono(synthMetronomeTick(accent), FACTORY_RATE));
  const out = new Tone.Gain(0.5).connect(destination as Tone.Gain);
  const clicks = Array.from({ length: beats }, (_, i) => new Tone.ToneBufferSource({ url: bufs[i % project.timeSignature.num ? 1 : 0] as never }).connect(out).start(startAt + i * beatSec));
  return () => { for (const c of clicks) { try { c.stop(); c.dispose(); } catch {} } out.dispose(); };
}
