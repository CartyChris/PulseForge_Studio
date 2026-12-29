/** Definitions of the newer effects (EQ 8, volume shaper, mid/side, OTT, clipper). */
import * as Tone from "tone";
import type { EffectType } from "../../../shared/project";
import type { EffectDef } from "../effects";

const level = (type: EffectType, name: string): EffectDef => ({
  type, name,
  params: [{ key: "gain", name: "Output (dB)", min: -24, max: 24, default: 0 }],
  create(p) {
    const n = new Tone.Gain(Tone.dbToGain(p.gain ?? 0));
    return { input: n, output: n, set: (k, v) => { if (k === "gain") n.gain.value = Tone.dbToGain(v); }, dispose: () => { n.dispose(); } };
  },
});

export const FX_DEFS = {
  eq8: level("eq8", "EQ 8"),
  shaper: level("shaper", "Volume Shaper"),
  midside: level("midside", "Mid/Side"),
  ott: level("ott", "OTT"),
  clipper: level("clipper", "Clipper"),
};
