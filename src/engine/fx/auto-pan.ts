/**
 * Sound swinging from side to side. Tone's own AutoPanner folds its input to mono first; here each side keeps its own
 * sound and the two take turns being louder, so a wide pad stays wide and never cancels itself out on the way. Sound
 * that is the same on both sides moves exactly as it did with Tone's.
 */
import * as Tone from "tone";

export class AutoPan extends Tone.ToneAudioNode {
  readonly name = "AutoPan";
  readonly input: Tone.Gain;
  readonly output: Tone.CrossFade;
  readonly wet: Tone.Signal<"normalRange">;
  readonly frequency: Tone.Signal<"frequency">;
  /** how far to the sides, 0..1 */
  readonly depth: Tone.Param<"normalRange">;
  private parts: { dispose(): unknown }[];
  constructor({ frequency, depth, wet = 1 }: { frequency: number; depth: number; wet?: number }) {
    super({ context: Tone.getContext() });
    const lfo = new Tone.LFO({ frequency, min: -1, max: 1, amplitude: depth });
    const split = new Tone.Split(2), merge = new Tone.Merge(2);
    this.input = new Tone.Gain(1);
    this.input.channelCount = 2; // a mono sound arrives on both sides
    this.input.channelCountMode = "explicit";
    this.output = new Tone.CrossFade(wet);
    this.wet = this.output.fade;
    this.frequency = lfo.frequency;
    this.depth = lfo.amplitude;
    const sides = [Math.cos, Math.sin].map((law, side) => { // equal power: together always as loud
      const level = new Tone.Gain(0), shape = new Tone.WaveShaper((x: number) => law(((x + 1) * Math.PI) / 4), 1025);
      lfo.chain(shape, level.gain);
      split.connect(level, side);
      level.connect(merge, 0, side);
      return [level, shape];
    });
    this.input.connect(this.output.a);
    this.input.connect(split);
    merge.connect(this.output.b);
    this.parts = [lfo, split, merge, ...sides.flat()];
    lfo.start();
  }
  dispose(): this {
    super.dispose();
    for (const p of this.parts) p.dispose();
    return this;
  }
}
