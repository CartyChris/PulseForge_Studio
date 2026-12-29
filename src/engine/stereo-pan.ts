/**
 * The pan knob of every mixer strip and rack channel: keeps the whole stereo picture. The browser's panner in its
 * stereo mode turns sound that is the same on both sides up as it moves; `panGain` takes that back, so such sound
 * keeps exactly the level and position it always had here (the old panner folded everything to mono first).
 */
import * as Tone from "tone";

export const panGain = (pan: number): number => Math.SQRT1_2 / Math.sqrt(1 + Math.sin((Math.min(1, Math.abs(pan)) * Math.PI) / 2));

/** The knob and its make-up gain, always moved together. */
class PanControl {
  constructor(private pan: Tone.Param<"audioRange">, private gain: Tone.Param<"gain">) {}
  get value(): number { return this.pan.value; }
  set value(v: number) { this.pan.value = v; this.gain.value = panGain(v); }
  setValueAtTime(v: number, time: Tone.Unit.Time): this { this.pan.setValueAtTime(v, time); this.gain.setValueAtTime(panGain(v), time); return this; }
  linearRampTo(v: number, ramp: Tone.Unit.Time, time?: Tone.Unit.Time): this { this.pan.linearRampTo(v, ramp, time); this.gain.linearRampTo(panGain(v), ramp, time); return this; }
  rampTo(v: number, ramp: Tone.Unit.Time = 0.1, time?: Tone.Unit.Time): this { return this.linearRampTo(v, ramp, time); }
}

export class StereoPan extends Tone.ToneAudioNode {
  readonly name = "StereoPan";
  readonly input: Tone.Gain;
  readonly output: Tone.Panner;
  readonly pan: PanControl;
  constructor(pan = 0) {
    super({ context: Tone.getContext() });
    this.input = new Tone.Gain(panGain(pan));
    this.output = new Tone.Panner({ pan, channelCount: 2 }); // two channels always: a mono sound arrives as the same on both sides
    this.input.connect(this.output);
    this.pan = new PanControl(this.output.pan, this.input.gain);
  }
}
