/**
 * Noise gate. Tone's opens each side by itself and then feeds both answers to one level, where they are averaged:
 * sound on one side only came out 6 dB down. Here either side opens it, fully, for both.
 */
import * as Tone from "tone";

export class Gate extends Tone.ToneAudioNode {
  readonly name = "Gate";
  readonly input: Tone.Gain;
  readonly output: Tone.Gain;
  private follower: Tone.Follower;
  private over: Tone.GreaterThan;
  private sides = new Tone.Split(2);
  /** 0, or 1 as soon as one side is over: the sum of both is held at 1 */
  private either = new Tone.WaveShaper((x: number) => Math.max(0, x), 1025);
  constructor(thresholdDb: number, smoothing: number) {
    super({ context: Tone.getContext() });
    this.input = new Tone.Gain(1);
    this.output = new Tone.Gain(0);
    this.follower = new Tone.Follower(smoothing);
    this.over = new Tone.GreaterThan(Tone.dbToGain(thresholdDb));
    this.input.connect(this.output);
    this.input.chain(this.follower, this.over, this.sides);
    this.sides.connect(this.either, 0);
    this.sides.connect(this.either, 1);
    this.either.connect(this.output.gain);
  }
  set threshold(db: number) { this.over.value = Tone.dbToGain(db); }
  set smoothing(sec: number) { this.follower.smoothing = sec; }
  dispose(): this {
    super.dispose();
    for (const n of [this.follower, this.over, this.sides, this.either]) n.dispose();
    return this;
  }
}
