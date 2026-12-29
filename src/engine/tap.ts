/**
 * Listening in on a node. Chrome keeps every analyser it ever made, and one that leads nowhere keeps what is before it as
 * well. So ours lead into silence, and are used again: a song's meters are replaced each time an effect is added.
 */
import * as Tone from "tone";

const silence = new WeakMap<object, GainNode>();
const spare = new WeakMap<object, AnalyserNode[]>();

export interface Tap { node: AnalyserNode; dispose(): void }
export function tapOf(from: Tone.ToneAudioNode, fftSize: number): Tap {
  const raw = from.context.rawContext as unknown as AudioContext, free = spare.get(raw) ?? [], node = free.pop() ?? raw.createAnalyser();
  spare.set(raw, free);
  node.fftSize = fftSize;
  let sink = silence.get(raw);
  if (!sink) {
    silence.set(raw, (sink = raw.createGain()));
    sink.gain.value = 0;
    sink.connect(raw.destination);
  }
  Tone.connect(from, node);
  node.connect(sink);
  return { node, dispose: () => { try { Tone.disconnect(from, node); } catch { /* `from` went first */ } node.disconnect(); free.push(node); } };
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
