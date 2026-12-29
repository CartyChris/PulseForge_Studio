/**
 * The studio's reverb: a convolver fed with a burst of noise that dies away. Tone's own makes a new random burst
 * in the background each time, so a render could start before it was there (no reverb in the file) and never
 * sounded the same twice. This one is made on the spot from fixed noise and kept, so every graph and every
 * export with the same settings shares it.
 */
import * as Tone from "tone";
import { mulberry32 } from "../dsp";

/** Left and right of the burst: silence for `preDelay`, then a fall that is fast at first, slower later, and exactly over after `decay`. */
export function roomImpulse(decay: number, preDelay: number, rate: number): Float32Array[] {
  const length = Math.max(1, Math.ceil((decay + preDelay) * rate)), from = Math.round(preDelay * rate);
  const step = Math.exp(-Math.log(200) / (Math.log(decay + 1) * rate)); // the same curve Tone's reverb had
  const bend = from + Math.floor(decay * rate * 0.9), left = Math.max(1, length - bend);
  return [11, 29].map((seed) => {
    const x = new Float32Array(length), rng = mulberry32(seed);
    let level = 1, line = 0;
    for (let i = from; i < length; i++) {
      const v = rng() + rng() - 1;
      if (i < bend) { x[i] = v * level; level *= step; line = level; } else x[i] = v * line * (1 - (i - bend) / left);
    }
    return x;
  });
}

const KEEP = 16;
const made = new Map<string, AudioBuffer>();
function impulse(decay: number, preDelay: number, rate: number): AudioBuffer {
  const key = `${decay.toFixed(3)}|${preDelay.toFixed(4)}|${rate}`;
  let buf = made.get(key);
  if (buf) made.delete(key); // back in at the end: the oldest unused goes first
  else {
    const [l, r] = roomImpulse(decay, preDelay, rate) as [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];
    buf = new AudioBuffer({ length: l.length, numberOfChannels: 2, sampleRate: rate });
    buf.copyToChannel(l, 0);
    buf.copyToChannel(r, 1);
  }
  made.set(key, buf);
  while (made.size > KEEP) made.delete(made.keys().next().value!);
  return buf;
}

export class Room extends Tone.ToneAudioNode {
  readonly name = "Room";
  readonly input: Tone.Gain;
  readonly output: Tone.CrossFade;
  readonly wet: Tone.Signal<"normalRange">;
  private conv: ConvolverNode;
  private length: number;
  private gap: number;
  constructor({ decay, preDelay = 0.01, wet = 1 }: { decay: number; preDelay?: number; wet?: number }) {
    super({ context: Tone.getContext() });
    this.length = decay;
    this.gap = preDelay;
    this.input = new Tone.Gain(1);
    this.output = new Tone.CrossFade(wet);
    this.wet = this.output.fade;
    this.conv = this.context.createConvolver();
    this.conv.buffer = impulse(decay, preDelay, this.context.sampleRate);
    this.input.connect(this.output.a);
    this.input.connect(this.conv);
    Tone.connect(this.conv, this.output.b);
  }
  private load(): void { this.conv.buffer = impulse(this.length, this.gap, this.context.sampleRate); }
  get decay(): number { return this.length; }
  set decay(v: number) { this.length = Math.max(0.05, v); this.load(); }
  get preDelay(): number { return this.gap; }
  set preDelay(v: number) { this.gap = Math.max(0, v); this.load(); }
  dispose(): this {
    super.dispose();
    this.conv.disconnect();
    return this;
  }
}
