import type * as Tone from "tone";

type Settable = { value: any; linearRampTo(v: any, ramp: any, time?: any): unknown };

/**
 * Move a parameter without a click. With a `time` (automation) it is written on the audio clock, so an offline
 * export, which runs every callback before it renders a sample, hears the move where it belongs.
 */
export function glide(param: Settable | Tone.Param<any>, value: number, time?: number, ramp = 0.02): void {
  (param as Settable).linearRampTo(value, Math.max(0.005, ramp), time);
}

/** An echo's time moves this slowly when the tempo does: faster, and what is already in the line audibly squeaks. */
export const ECHO_GLIDE = 0.25;

/** Setter for one AudioParam of an effect: jumps when a person turns the knob, ramps when automation does. */
export const at = <N>(get: (n: N) => Settable, conv: (v: number) => number = (v) => v) => (n: N, v: number, time?: number, ramp?: number): void => {
  if (time === undefined) get(n).value = conv(v); else glide(get(n), conv(v), time, ramp);
};
