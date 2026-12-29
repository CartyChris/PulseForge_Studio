/**
 * Sound swinging from side to side. Tone's own AutoPanner folds its input to mono first; this one moves the whole
 * stereo picture, and sound that is the same on both sides keeps exactly the level and path it had with Tone's.
 */
import * as Tone from "tone";
import { panGain } from "../stereo-pan";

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
    const level = new Tone.Gain(0), pan = new Tone.Panner({ channelCount: 2 });
    const makeUp = new Tone.WaveShaper(panGain, 1025); // follows the swing, like the pan knob's own make-up gain
    this.input = new Tone.Gain(1);
    this.output = new Tone.CrossFade(wet);
    this.wet = this.output.fade;
    this.frequency = lfo.frequency;
    this.depth = lfo.amplitude;
    lfo.connect(pan.pan);
    lfo.connect(makeUp);
    makeUp.connect(level.gain);
    this.input.connect(this.output.a);
    this.input.chain(level, pan, this.output.b);
    this.parts = [lfo, makeUp, level, pan];
    lfo.start();
  }
  dispose(): this {
    super.dispose();
    for (const p of this.parts) p.dispose();
    return this;
  }
}
