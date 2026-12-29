/**
 * Listening in on a node. An analyser that leads nowhere is kept running by the browser itself, and stays in its list, with
 * everything before it, after it is disconnected. So ours lead into silence, and are cut off at the input first.
 */
import * as Tone from "tone";

const silence = new WeakMap<object, GainNode>();

export interface Tap { node: AnalyserNode; dispose(): void }
export function tapOf(from: Tone.ToneAudioNode, fftSize: number): Tap {
  const raw = from.context.rawContext as unknown as AudioContext, node = raw.createAnalyser();
  node.fftSize = fftSize;
  let sink = silence.get(raw);
  if (!sink) {
    silence.set(raw, (sink = raw.createGain()));
    sink.gain.value = 0;
    sink.connect(raw.destination);
  }
  Tone.connect(from, node);
  node.connect(sink);
  return { node, dispose: () => { try { Tone.disconnect(from, node); } catch { /* `from` went first */ } node.disconnect(); } };
}

/** A channel's meter: its level now, falling back slowly. */
export class LevelTap {
  private tap: Tap;
  private wave = new Float32Array(256);
  private last = 0;
  constructor(from: Tone.ToneAudioNode) { this.tap = tapOf(from, 512); }
  getValue(): number {
    this.tap.node.getFloatTimeDomainData(this.wave);
    let sum = 0;
    for (const v of this.wave) sum += v * v;
    this.last = Math.max(Math.sqrt(sum / this.wave.length), this.last * 0.7);
    return Tone.gainToDb(this.last);
  }
  dispose(): void { this.tap.dispose(); }
}
