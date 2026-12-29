/** Forge's controls: flat numbers, so projects, presets, automation and MIDI learn treat it like any other synth. */
import type { ParamDesc } from "../instruments";

export const SYNC_NAMES = ["Free", "4 bars", "2 bars", "1 bar", "1/2", "1/4 dotted", "1/4", "1/4 triplet", "1/8 dotted", "1/8", "1/8 triplet", "1/16", "1/16 triplet", "1/32"];
export const TABLE_NAMES = ["Analog", "Pulse Width", "Octave Saws", "Vowels", "Choir", "Robot Talk", "FM Bell", "FM Glass", "FM Bass", "Drawbars", "Church Organ", "Reed", "Bit Steps", "Glitch", "Sync Sweep", "Hollow", "Comb Notch", "Growl", "Snarl", "Reese", "Wavefold", "Brass", "Bowed", "Chip"];
export const SOURCE_NAMES = ["None", "Envelope 1", "Envelope 2", "Envelope 3", "LFO 1", "LFO 2", "LFO 3", "Velocity", "Key", "Mod wheel", "Aftertouch", "Random per note", "Macro 1", "Macro 2", "Macro 3", "Macro 4"];
export const DEST_NAMES = [
  "None", "A position", "B position", "Pitch", "A pitch", "B pitch", "A level", "B level", "Sub level", "Noise level",
  "A detune", "B detune", "A warp / FM", "B warp / FM", "Filter 1 cutoff", "Filter 1 resonance", "Filter 2 cutoff", "Filter 2 resonance",
  "Pan", "Volume", "LFO 1 speed", "LFO 2 speed", "LFO 3 speed", "Drive", "Chorus", "Delay", "Reverb", "Filter 1 drive",
];
export const WARP_NAMES = ["Off", "Sync", "Bend", "FM", "Mirror"];
export const FILTER_NAMES = ["Off", "Low-pass 24", "Low-pass 12", "High-pass", "Band-pass", "Notch", "Comb", "Vowel"];
export const LFO_SHAPES = ["Sine", "Triangle", "Ramp up", "Ramp down", "Square", "Random steps", "Random smooth"];
export const NOISE_NAMES = ["White", "Pink", "Vinyl", "Sample & hold"];
export const ROUTE_NAMES = ["Filter 1", "Filter 2", "Direct"];
export const SUB_SHAPES = ["Sine", "Triangle", "Square"];
export const MODE_NAMES = ["Chords", "One note", "One note, tied"];
export const MATRIX_SLOTS = 12;

const p = (key: string, name: string, min: number, max: number, def: number, step?: number): ParamDesc => ({ key, name, min, max, default: def, ...(step ? { step } : {}) });

const osc = (k: "a" | "b", n: string, on: number, table: number): ParamDesc[] => [
  p(`${k}On`, `${n} on`, 0, 1, on, 1), p(`${k}Table`, `${n} wave`, 0, 23, table, 1), p(`${k}Pos`, `${n} position`, 0, 1, 0.667),
  p(`${k}Oct`, `${n} octave`, -3, 3, 0, 1), p(`${k}Semi`, `${n} semitones`, -12, 12, 0, 1), p(`${k}Fine`, `${n} fine (cents)`, -100, 100, 0),
  p(`${k}Uni`, `${n} unison`, 1, 7, 1, 1), p(`${k}Det`, `${n} detune`, 0, 1, 0.2), p(`${k}Spread`, `${n} stereo spread`, 0, 1, 0.6),
  p(`${k}Phase`, `${n} start phase`, 0, 1, 0), p(`${k}Rand`, `${n} random phase`, 0, 1, 1), p(`${k}Level`, `${n} level`, 0, 1, 0.7), p(`${k}Pan`, `${n} pan`, -1, 1, 0),
  p(`${k}Warp`, `${n} warp`, 0, 4, 0, 1), p(`${k}WarpAmt`, `${n} warp / FM amount`, 0, 1, 0), p(`${k}Route`, `${n} goes to`, 0, 2, 0, 1),
];
const filter = (k: string, n: string, type: number): ParamDesc[] => [
  p(`${k}Type`, `${n} type`, 0, 7, type, 1), p(`${k}Cut`, `${n} cutoff (Hz)`, 20, 20000, 20000), p(`${k}Res`, `${n} resonance`, 0, 1, 0.1),
  p(`${k}Drive`, `${n} drive`, 0, 1, 0), p(`${k}Key`, `${n} follows keys`, 0, 1, 0), p(`${k}Env`, `${n} envelope 2 (octaves)`, -6, 6, 0),
];
const env = (k: string, n: string, a: number, d: number, s: number, r: number): ParamDesc[] => [
  p(`${k}A`, `${n} attack`, 0, 8, a), p(`${k}D`, `${n} decay`, 0, 8, d), p(`${k}S`, `${n} sustain`, 0, 1, s), p(`${k}R`, `${n} release`, 0, 8, r), p(`${k}C`, `${n} curve`, -1, 1, 0.6),
];
const lfo = (k: string, n: string, rate: number): ParamDesc[] => [
  p(`${k}Shape`, `${n} shape`, 0, 6, 0, 1), p(`${k}Rate`, `${n} speed (Hz)`, 0.02, 30, rate), p(`${k}Sync`, `${n} tempo sync`, 0, 13, 0, 1), p(`${k}Fade`, `${n} fade-in`, 0, 5, 0),
  p(`${k}Phase`, `${n} start`, 0, 1, 0), p(`${k}Once`, `${n} runs once`, 0, 1, 0, 1), p(`${k}Global`, `${n} shared by all notes`, 0, 1, 0, 1),
];

export const FORGE_PARAMS: ParamDesc[] = [
  p("mac1", "Tone (macro 1)", 0, 1, 0), p("mac2", "Shape (macro 2)", 0, 1, 0), p("mac3", "Space (macro 3)", 0, 1, 0), p("mac4", "Dirt (macro 4)", 0, 1, 0),
  p("gain", "Volume (dB)", -24, 18, 0),
  ...osc("a", "A", 1, 0), ...osc("b", "B", 0, 0),
  p("subLevel", "Sub level", 0, 1, 0), p("subOct", "Sub octave", -2, 0, -1, 1), p("subShape", "Sub shape", 0, 2, 0, 1), p("subRoute", "Sub goes to", 0, 2, 2, 1),
  p("noiseLevel", "Noise level", 0, 1, 0), p("noiseType", "Noise type", 0, 3, 0, 1), p("noiseRate", "Noise hold rate (Hz)", 1, 12000, 2000), p("noiseRoute", "Noise goes to", 0, 2, 0, 1),
  ...filter("f1", "Filter 1", 1), ...filter("f2", "Filter 2", 0), p("filtPar", "Filters side by side", 0, 1, 0, 1),
  ...env("e1", "Envelope 1", 0.003, 0.3, 0.8, 0.15), ...env("e2", "Envelope 2", 0.002, 0.4, 0, 0.2), ...env("e3", "Envelope 3", 0.002, 0.6, 0, 0.3),
  ...lfo("l1", "LFO 1", 5), ...lfo("l2", "LFO 2", 0.5), ...lfo("l3", "LFO 3", 2),
  ...Array.from({ length: MATRIX_SLOTS }, (_, i) => [p(`m${i + 1}Src`, `Link ${i + 1} from`, 0, 15, 0, 1), p(`m${i + 1}Dst`, `Link ${i + 1} to`, 0, 27, 0, 1), p(`m${i + 1}Amt`, `Link ${i + 1} amount`, -1, 1, 0)]).flat(),
  p("mode", "Playing mode", 0, 2, 0, 1), p("voices", "Voices", 1, 16, 12, 1), p("glide", "Glide (s)", 0, 1, 0), p("bendRange", "Pitch bend range", 1, 24, 2, 1),
  p("velAmt", "Velocity to volume", 0, 1, 0.6), p("velCurve", "Velocity curve", -1, 1, 0),
  p("fxDrive", "Drive on", 0, 1, 0, 1), p("drive", "Drive", 0, 1, 0.3), p("tone", "Tone tilt", -1, 1, 0),
  p("fxChorus", "Chorus on", 0, 1, 0, 1), p("chMix", "Chorus mix", 0, 1, 0.4), p("chRate", "Chorus speed (Hz)", 0.05, 6, 0.6), p("chDepth", "Chorus depth", 0, 1, 0.4),
  p("fxDelay", "Delay on", 0, 1, 0, 1), p("dMix", "Delay mix", 0, 1, 0.25), p("dSync", "Delay time", 1, 13, 8, 1), p("dFb", "Delay repeats", 0, 0.9, 0.35), p("dPing", "Delay side to side", 0, 1, 1, 1),
  p("fxReverb", "Reverb on", 0, 1, 0, 1), p("rMix", "Reverb mix", 0, 1, 0.25), p("rSize", "Reverb size", 0, 1, 0.5), p("rDamp", "Reverb softness", 0, 1, 0.4),
];

export const FORGE_DEFAULTS: Record<string, number> = Object.fromEntries(FORGE_PARAMS.map((d) => [d.key, d.default]));
const byKey = new Map(FORGE_PARAMS.map((d) => [d.key, d]));
export const forgeParam = (key: string): ParamDesc => byKey.get(key)!;

/** Every control present, finite and inside its range (project files and shared links are not trusted). */
export function completeForgeParams(params: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of FORGE_PARAMS) {
    const v = params[d.key];
    const x = typeof v === "number" && Number.isFinite(v) ? Math.min(d.max, Math.max(d.min, v)) : d.default;
    out[d.key] = d.step === 1 ? Math.round(x) : x;
  }
  return out;
}

/** Hz, seconds and LFO speeds are heard as ratios: knobs for them move on a log scale. */
export const isLog = (d: ParamDesc): boolean => /^(f\dCut|l\dRate|noiseRate|chRate)$/.test(d.key);
const isTime = (d: ParamDesc): boolean => /^e\d[ADR]$|^l\dFade$|^glide$/.test(d.key);
export function toKnob(d: ParamDesc, v: number): number {
  if (isLog(d)) return Math.log(Math.max(v, d.min) / d.min) / Math.log(d.max / d.min);
  const x = (v - d.min) / (d.max - d.min);
  return isTime(d) ? Math.cbrt(x) : x;
}
export function fromKnob(d: ParamDesc, x: number): number {
  const c = Math.min(1, Math.max(0, x));
  const v = isLog(d) ? d.min * Math.pow(d.max / d.min, c) : d.min + (isTime(d) ? c ** 3 : c) * (d.max - d.min);
  return d.step ? Math.round(v / d.step) * d.step : Number(v.toPrecision(4));
}
export function showValue(d: ParamDesc, v: number): string {
  const k = d.key;
  if (/^f\dCut$/.test(k)) return v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`;
  if (/Rate$/.test(k)) return `${v >= 100 ? Math.round(v) : v.toFixed(2)} Hz`;
  if (isTime(d)) return v >= 1 ? `${v.toFixed(2)} s` : `${Math.round(v * 1000)} ms`;
  if (k === "gain") return `${v > 0 ? "+" : ""}${v.toFixed(1)} dB`;
  if (/Fine$/.test(k)) return `${v > 0 ? "+" : ""}${Math.round(v)} ct`;
  if (/^f\dEnv$/.test(k)) return `${v > 0 ? "+" : ""}${v.toFixed(1)} oct`;
  if (k === "dSync" || /^l\dSync$/.test(k)) return SYNC_NAMES[v] ?? "";
  if (d.step === 1) return String(v);
  return d.min < 0 ? `${v > 0 ? "+" : ""}${Math.round(v * 100)}` : `${Math.round(v * 100)}%`;
}
