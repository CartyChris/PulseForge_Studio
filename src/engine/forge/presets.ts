/**
 * Forge's sounds. Every one is a full patch over FORGE_DEFAULTS, levelled to the same loudness at a mid note
 * (GAINS below, measured: see forge-presets.test.ts) and wired to the same four macros, so a beginner learns them once:
 * Tone opens the filter, Shape morphs the wave, Space adds room, Dirt adds drive.
 */
import type { InstrumentPreset } from "../instruments";
import { TABLE_NAMES, SOURCE_NAMES, DEST_NAMES, FILTER_NAMES, WARP_NAMES } from "./params";
import { GAINS } from "./preset-gains";

export const MACRO_NAMES = ["Tone", "Shape", "Space", "Dirt"];

type Patch = Record<string, number>;
const T = Object.fromEntries(TABLE_NAMES.map((n, i) => [n, i])) as Record<string, number>;
const F = Object.fromEntries(FILTER_NAMES.map((n, i) => [n, i])) as Record<string, number>;
const W = Object.fromEntries(WARP_NAMES.map((n, i) => [n, i])) as Record<string, number>;

const wave = (k: "a" | "b", table: string, pos: number, more: Patch = {}): Patch => ({ [`${k}On`]: 1, [`${k}Table`]: T[table]!, [`${k}Pos`]: pos, ...Object.fromEntries(Object.entries(more).map(([key, v]) => [k + key, v])) });
const uni = (Uni: number, Det: number, Spread = 0.8): Patch => ({ Uni, Det, Spread });
const filter = (type: string, cut: number, res = 0.1, envOct = 0, key = 0.3, drive = 0): Patch => ({ f1Type: F[type]!, f1Cut: cut, f1Res: res, f1Env: envOct, f1Key: key, f1Drive: drive });
const amp = (e1A: number, e1D: number, e1S: number, e1R: number, e1C = 0.6): Patch => ({ e1A, e1D, e1S, e1R, e1C });
const sweep = (e2A: number, e2D: number, e2S = 0, e2R = 0.2): Patch => ({ e2A, e2D, e2S, e2R });
const env3 = (e3A: number, e3D: number, e3S = 0): Patch => ({ e3A, e3D, e3S });
const lfo = (n: 1 | 2 | 3, shape: number, rate: number, more: Patch = {}): Patch => ({ [`l${n}Shape`]: shape, [`l${n}Rate`]: rate, ...Object.fromEntries(Object.entries(more).map(([k, v]) => [`l${n}${k}`, v])) });
const synced = (n: 1 | 2 | 3, shape: number, Sync: number, more: Patch = {}): Patch => lfo(n, shape, 2, { Sync, ...more });
const links = (...list: [string, string, number][]): Patch => Object.fromEntries(list.flatMap(([s, d, x], i) => [[`m${i + 1}Src`, SOURCE_NAMES.indexOf(s)], [`m${i + 1}Dst`, DEST_NAMES.indexOf(d)], [`m${i + 1}Amt`, x]]));
const room = (rMix: number, rSize = 0.5, rDamp = 0.4): Patch => ({ rMix, rSize, rDamp });
const echo = (dMix: number, dSync = 8, dFb = 0.35): Patch => ({ fxDelay: 1, dMix, dSync, dFb });
const chorus = (chMix: number, chRate = 0.6, chDepth = 0.4): Patch => ({ fxChorus: 1, chMix, chRate, chDepth });
const dirt = (drive: number, tone = 0): Patch => ({ drive, tone });
const mono = (mode: 1 | 2, glide: number): Patch => ({ mode, glide });
const sub = (subLevel: number, subOct = -1, subShape = 0): Patch => ({ subLevel, subOct, subShape });
const noise = (noiseLevel: number, noiseType = 0, noiseRoute = 0): Patch => ({ noiseLevel, noiseType, noiseRoute });

const macroLinks = (shape: number): Patch => ({
  m9Src: 12, m9Dst: 14, m9Amt: 0.35, m10Src: 13, m10Dst: 1, m10Amt: shape, m11Src: 14, m11Dst: 26, m11Amt: 0.6, m12Src: 15, m12Dst: 23, m12Amt: 0.7,
});

export interface ForgePresetInfo { note: number }
const info = new Map<string, ForgePresetInfo>();
/** @param shape how far the Shape macro pushes oscillator A's wave */
const make = (id: string, name: string, category: string, note: number, shape: number, ...patches: Patch[]): InstrumentPreset => {
  info.set(`forge-${id}`, { note });
  const params = Object.assign({ fxDrive: 1, drive: 0, fxReverb: 1, rMix: 0 }, macroLinks(shape), ...patches, { gain: GAINS[`forge-${id}`] ?? 0 }) as Patch;
  return { id: `forge-${id}`, name, category, engineId: "forge", params };
};

const BASS = 36, MID = 60, LEAD = 72;

export const FORGE_PRESETS: InstrumentPreset[] = [
  // ── 808s and subs ──
  make("808-cellar", "Cellar 808", "Bass", BASS, 0.3, wave("a", "Analog", 0, { Rand: 0, Level: 1 }), filter("Low-pass 24", 900, 0), amp(0.001, 2.6, 0, 0.18, 0.35), env3(0, 0.07), links(["Envelope 3", "Pitch", 0.85]), dirt(0.28), mono(2, 0.07)),
  make("808-razor", "Razor 808", "Bass", BASS, 0.3, wave("a", "Analog", 0.06, { Rand: 0, Level: 1 }), filter("Low-pass 24", 2400, 0.1), amp(0.001, 1.9, 0, 0.12, 0.3), env3(0, 0.05), links(["Envelope 3", "Pitch", 0.95]), dirt(0.85, 0.15), mono(2, 0.06)),
  make("808-long", "Long Drop 808", "Bass", BASS, 0.25, wave("a", "Analog", 0.03, { Rand: 0, Level: 1 }), filter("Low-pass 24", 700, 0), amp(0.001, 5, 0, 0.35, 0.3), env3(0, 0.11), links(["Envelope 3", "Pitch", 0.9]), dirt(0.4), mono(2, 0.12)),
  make("808-knock", "Knock 808", "Bass", BASS, 0.4, wave("a", "Wavefold", 0.02, { Rand: 0, Level: 0.95 }), noise(0.12, 0), filter("Low-pass 12", 1500, 0.05, 2), sweep(0, 0.04), amp(0.001, 1.2, 0, 0.1, 0.4), env3(0, 0.035), links(["Envelope 3", "Pitch", 1], ["Envelope 3", "Noise level", 0.6]), dirt(0.45), mono(2, 0.05)),
  make("sub-pure", "Pure Sub", "Bass", BASS, 0.2, wave("a", "Analog", 0, { Rand: 0, Level: 1 }), filter("Low-pass 24", 600, 0), amp(0.008, 0.2, 1, 0.08), mono(2, 0.04)),
  make("sub-warm", "Warm Sub", "Bass", BASS, 0.4, wave("a", "Analog", 0.3, { Rand: 0, Level: 0.6 }), sub(0.6, 0), filter("Low-pass 24", 420, 0.1), amp(0.006, 0.3, 0.85, 0.12), mono(2, 0.05), dirt(0.2)),

  // ── reese, growl, wobble and other basses ──
  make("reese-midnight", "Midnight Reese", "Bass", BASS, 0.5, wave("a", "Reese", 0.3, uni(5, 0.32, 0.7)), sub(0.5, 0), filter("Low-pass 24", 750, 0.15), amp(0.01, 0.3, 0.95, 0.15), lfo(1, 0, 0.17), links(["LFO 1", "A position", 0.25], ["LFO 1", "Filter 1 cutoff", 0.06]), mono(2, 0.06), dirt(0.25)),
  make("reese-neuro", "Neuro Reese", "Bass", BASS, 0.6, wave("a", "Reese", 0.1, uni(7, 0.42, 0.9)), wave("b", "Analog", 0.667, { Level: 0.4, Oct: 0, ...uni(3, 0.2) }), sub(0.55, 0), filter("Low-pass 24", 1400, 0.25, 0, 0.3, 0.45), { f2Type: F.Notch!, f2Cut: 700, f2Res: 0.4 }, lfo(1, 1, 0.35), amp(0.004, 0.3, 1, 0.12), links(["LFO 1", "Filter 2 cutoff", 0.25], ["LFO 1", "A position", 0.3]), mono(1, 0.05), dirt(0.5)),
  make("growl-beast", "Beast Growl", "Bass", BASS, 0.5, wave("a", "Growl", 0.15, { Level: 0.8, Uni: 2, Det: 0.1 }), sub(0.55, 0), filter("Low-pass 24", 3800, 0.2, 0, 0.2, 0.4), amp(0.003, 0.2, 1, 0.1), synced(1, 0, 6), links(["LFO 1", "A position", 0.42], ["LFO 1", "Filter 1 cutoff", 0.1]), dirt(0.55), mono(1, 0.03)),
  make("growl-talk", "Talking Bass", "Bass", BASS, 0.5, wave("a", "Snarl", 0.3, { Level: 0.8 }), sub(0.5, 0), filter("Vowel", 400, 0.5, 0, 0), amp(0.004, 0.2, 1, 0.1), synced(1, 1, 5), links(["LFO 1", "Filter 1 cutoff", 0.32]), dirt(0.4), mono(1, 0.04)),
  make("growl-fm", "FM Snarl", "Bass", BASS, 0.5, wave("a", "Analog", 0, { Warp: W.FM!, WarpAmt: 0.3, Rand: 0, Level: 0.85 }), wave("b", "Analog", 0.2, { Level: 0, Rand: 0 }), sub(0.35, 0), filter("Low-pass 24", 5000, 0.15), amp(0.003, 0.3, 0.9, 0.1), synced(1, 0, 9), links(["LFO 1", "A warp / FM", 0.28], ["Envelope 2", "A warp / FM", 0.3]), sweep(0, 0.25), dirt(0.4), mono(1, 0.03)),
  make("wobble-classic", "Half-Step Wobble", "Bass", BASS, 0.3, wave("a", "Analog", 0.75, uni(3, 0.18)), sub(0.5, 0), filter("Low-pass 24", 480, 0.45, 0, 0.2, 0.2), amp(0.004, 0.2, 1, 0.1), synced(1, 0, 6, { Phase: 0.75 }), links(["LFO 1", "Filter 1 cutoff", 0.28]), dirt(0.35), mono(1, 0.03)),
  make("wobble-triplet", "Triplet Wobble", "Bass", BASS, 0.4, wave("a", "Sync Sweep", 0.4, { Level: 0.75, Uni: 2, Det: 0.12 }), sub(0.55, 0), filter("Low-pass 24", 520, 0.4, 0, 0.2, 0.25), amp(0.004, 0.2, 1, 0.1), synced(1, 1, 7), links(["LFO 1", "Filter 1 cutoff", 0.3], ["LFO 1", "A position", 0.2]), dirt(0.4), mono(1, 0.03)),
  make("bass-acid", "Forge Acid", "Bass", BASS, -0.6, wave("a", "Analog", 0.667, { Rand: 0, Level: 0.9 }), filter("Low-pass 24", 260, 0.82, 3.2, 0.3, 0.2), sweep(0, 0.28), amp(0.002, 0.5, 0.55, 0.05), mono(2, 0.06), dirt(0.35)),
  make("bass-house", "Organ House Bass", "Bass", BASS, 0.5, wave("a", "Drawbars", 0.12, { Rand: 0, Level: 0.9 }), filter("Low-pass 24", 900, 0.1, 1.6), sweep(0, 0.12), amp(0.001, 0.32, 0.25, 0.06), dirt(0.15)),
  make("bass-funk", "Rubber Funk", "Bass", BASS, 0.4, wave("a", "Pulse Width", 0.3, { Rand: 0, Level: 0.8 }), sub(0.35, 0), filter("Low-pass 24", 300, 0.5, 2.8, 0.4), sweep(0.004, 0.2, 0.1), amp(0.002, 0.4, 0.6, 0.06), mono(2, 0.04)),
  make("bass-pluck", "Tight Pluck Bass", "Bass", BASS, 0.5, wave("a", "Octave Saws", 0.2, { Rand: 0.1, ...uni(2, 0.1, 0.4) }), sub(0.4, 0), filter("Low-pass 24", 220, 0.25, 4), sweep(0, 0.16), amp(0.001, 0.35, 0.2, 0.08)),
  make("bass-hard", "Hard Donk", "Bass", BASS, 0.6, wave("a", "FM Bass", 0.35, { Rand: 0, Level: 0.9 }), filter("Low-pass 12", 1400, 0.3, 2), sweep(0, 0.08), env3(0, 0.05), links(["Envelope 3", "Pitch", 0.5], ["Envelope 2", "A position", 0.4]), amp(0.001, 0.28, 0, 0.06), dirt(0.4)),

  // ── plucks ──
  make("pluck-glass", "Glass Pluck", "Synth Leads", MID, 0.5, wave("a", "FM Glass", 0.25, uni(2, 0.08)), filter("Low-pass 12", 2500, 0.1, 2.2), sweep(0, 0.2), amp(0.001, 0.8, 0, 0.35), echo(0.22), room(0.22)),
  make("pluck-future", "Future Pluck", "Synth Leads", MID, 0.4, wave("a", "Octave Saws", 0.3, uni(5, 0.25)), filter("Low-pass 24", 420, 0.2, 4), sweep(0, 0.22), amp(0.001, 0.5, 0, 0.2), room(0.25), echo(0.15)),
  make("pluck-trance", "Gate Pluck", "Synth Leads", MID, -0.5, wave("a", "Analog", 0.667, uni(7, 0.3)), filter("Low-pass 24", 700, 0.3, 3.2), sweep(0, 0.16), amp(0.001, 0.35, 0, 0.12), echo(0.35, 8, 0.45), room(0.2)),
  make("pluck-marble", "Marble", "Synth Leads", MID, 0.6, wave("a", "Hollow", 0.2, { Rand: 0 }), wave("b", "FM Bell", 0.1, { Oct: 1, Level: 0.25 }), filter("Low-pass 12", 1800, 0.15, 2), sweep(0, 0.1), amp(0.001, 0.55, 0, 0.25), room(0.3, 0.55)),
  make("pluck-kalimba", "Thumb Piano", "Mallets", MID, 0.4, wave("a", "Analog", 0.05, { Rand: 0 }), wave("b", "FM Bell", 0.3, { Oct: 1, Level: 0.22, Rand: 0 }), filter("Low-pass 12", 3000, 0.1, 1), sweep(0, 0.05), amp(0.001, 1.1, 0, 0.5, 0.7), env3(0, 0.09), links(["Envelope 3", "B level", 0.35]), room(0.2)),
  make("pluck-koto", "Neon Koto", "Synth Leads", MID, 0.4, wave("a", "Bowed", 0.4, { Rand: 0 }), filter("Comb", 262, 0.75, 0, 1), { f2Type: F["Low-pass 12"]!, f2Cut: 5000, f2Env: 1.5 }, sweep(0, 0.3), amp(0.001, 0.9, 0, 0.3), room(0.2)),
  make("pluck-chip", "Pocket Pluck", "Synth Leads", LEAD, 0.4, wave("a", "Chip", 0.34, { Rand: 0 }), filter("Low-pass 12", 12000), amp(0.001, 0.25, 0, 0.08), echo(0.2, 9)),

  // ── keys and bells ──
  make("keys-velvet", "Velvet Keys", "Electric Piano", MID, 0.4, wave("a", "FM Glass", 0.1, { Rand: 0 }), wave("b", "Analog", 0, { Level: 0.4, Rand: 0 }), filter("Low-pass 12", 2600, 0.05, 1.2), sweep(0, 0.5), amp(0.002, 2.4, 0.12, 0.35, 0.45), links(["Velocity", "A position", 0.2]), chorus(0.35), room(0.15)),
  make("keys-dusty", "Dusty Rhodes", "Electric Piano", MID, 0.3, wave("a", "FM Bass", 0.05, { Rand: 0 }), wave("b", "FM Bell", 0.05, { Level: 0.3, Oct: 1, Rand: 0 }), noise(0.05, 2, 2), filter("Low-pass 24", 1700, 0.05, 0.8), sweep(0, 0.4), amp(0.002, 2, 0.1, 0.3, 0.45), lfo(1, 0, 4.6), links(["LFO 1", "Pan", 0.3]), dirt(0.25), room(0.12)),
  make("keys-house", "Warehouse Stab Keys", "Keys", MID, 0.4, wave("a", "Drawbars", 0.55, { Rand: 0 }), wave("b", "Octave Saws", 0.3, { Level: 0.4, ...uni(3, 0.15) }), filter("Low-pass 24", 1600, 0.15, 1.8), sweep(0, 0.18), amp(0.001, 0.5, 0.35, 0.12), room(0.18)),
  make("keys-clav", "Wah Clav", "Keys", MID, 0.4, wave("a", "Pulse Width", 0.8, { Rand: 0 }), filter("Band-pass", 700, 0.45, 2, 0.4), sweep(0.01, 0.2), amp(0.001, 0.6, 0, 0.06), dirt(0.2)),
  make("bell-frost", "Frost Bell", "Keys", LEAD, 0.6, wave("a", "FM Bell", 0.35, { Rand: 0 }), wave("b", "FM Glass", 0.3, { Oct: 1, Level: 0.3, Fine: 4 }), filter("Low-pass 12", 9000), amp(0.001, 2.6, 0, 1.2, 0.7), sweep(0, 0.8), links(["Envelope 2", "A position", 0.3]), room(0.4, 0.7)),
  make("bell-tubular", "Chapel Bell", "Keys", MID, 0.5, wave("a", "FM Bell", 0.5, { Rand: 0 }), wave("b", "Church Organ", 0.4, { Level: 0.35 }), filter("Low-pass 12", 5000, 0, 0.8), sweep(0, 1), amp(0.001, 3.6, 0, 1.6, 0.65), links(["Envelope 1", "A position", 0.3]), room(0.4, 0.75)),
  make("bell-toy", "Toy Box", "Mallets", LEAD, 0.4, wave("a", "FM Glass", 0.5, { Rand: 0, Level: 0.6 }), wave("b", "Analog", 0, { Oct: 0, Level: 0.5, Rand: 0 }), filter("Low-pass 12", 7000), amp(0.001, 0.9, 0, 0.5, 0.7), env3(0, 0.12), links(["Envelope 3", "A position", 0.35]), room(0.25)),
  make("mallet-wood", "Wood Mallet", "Mallets", MID, 0.4, wave("a", "Analog", 0.03, { Rand: 0 }), noise(0.1, 1), filter("Low-pass 24", 900, 0.1, 2.5, 0.6), sweep(0, 0.035), amp(0.001, 0.45, 0, 0.2, 0.7), env3(0, 0.02), links(["Envelope 3", "Noise level", 0.5], ["Envelope 3", "Pitch", 0.4]), room(0.15)),

  // ── leads ──
  make("lead-festival", "Mainstage Supersaw", "Supersaw", LEAD, -0.4, wave("a", "Analog", 0.667, uni(7, 0.36, 1)), wave("b", "Analog", 0.667, { Oct: 1, Level: 0.35, ...uni(5, 0.3, 1) }), filter("Low-pass 12", 9000, 0.05, 1), sweep(0, 0.4), amp(0.004, 0.3, 0.9, 0.25), room(0.25, 0.6), echo(0.15)),
  make("lead-hyper", "Hyperpop Laser", "Supersaw", LEAD, 0.5, wave("a", "Octave Saws", 0.6, uni(7, 0.5, 1)), wave("b", "Sync Sweep", 0.5, { Level: 0.5, ...uni(3, 0.3) }), filter("High-pass", 220, 0.1), amp(0.002, 0.2, 0.95, 0.08), env3(0, 0.05), links(["Envelope 3", "Pitch", 0.6], ["Envelope 3", "B position", 0.4]), dirt(0.55, 0.3), mono(1, 0.03)),
  make("lead-acid", "Acid Scream", "Synth Leads", LEAD, 0.4, wave("a", "Analog", 0.9, { Rand: 0, Level: 0.9 }), filter("Low-pass 24", 600, 0.88, 2.8, 0.5, 0.4), sweep(0, 0.35, 0.2), amp(0.002, 0.4, 0.8, 0.08), mono(2, 0.05), dirt(0.5), echo(0.2)),
  make("lead-whistle", "Lonely Whistle", "Synth Leads", LEAD, 0.25, wave("a", "Analog", 0.02, { Rand: 0 }), noise(0.06, 1), filter("Low-pass 24", 2600, 0.3, 0, 1), amp(0.05, 0.2, 0.95, 0.18), lfo(1, 0, 5.4, { Fade: 0.5 }), links(["LFO 1", "Pitch", 0.09]), mono(2, 0.1), room(0.3, 0.6)),
  make("lead-sync", "Sync Ripper", "Synth Leads", LEAD, 0.5, wave("a", "Analog", 0.667, { Warp: W.Sync!, WarpAmt: 0.25, Rand: 0, ...uni(2, 0.12) }), filter("Low-pass 12", 9000, 0.1), amp(0.003, 0.3, 0.9, 0.12), sweep(0, 0.6), links(["Envelope 2", "A warp / FM", 0.45]), mono(1, 0.04), dirt(0.3), echo(0.18)),
  make("lead-square", "Hollow Square", "Synth Leads", LEAD, 0.5, wave("a", "Hollow", 0, uni(2, 0.08)), sub(0.2, -1, 2), filter("Low-pass 24", 4200, 0.2, 0.8, 0.4), sweep(0, 0.3), amp(0.004, 0.2, 0.9, 0.12), lfo(1, 0, 5.2, { Fade: 0.4 }), links(["LFO 1", "Pitch", 0.075]), mono(2, 0.06), echo(0.2)),
  make("lead-phonk", "Phonk Cowbell Lead", "Synth Leads", LEAD, -0.5, wave("a", "Analog", 1, { Rand: 0 }), wave("b", "Analog", 1, { Semi: 7, Level: 0.4, Rand: 0 }), filter("Band-pass", 2100, 0.35, 0, 0.7), amp(0.001, 0.45, 0, 0.12), dirt(0.7, 0.1), room(0.12)),
  make("lead-soar", "Soaring Lead", "Synth Leads", LEAD, 0.4, wave("a", "Reed", 0.5, uni(3, 0.14)), wave("b", "Analog", 0.667, { Level: 0.4, ...uni(3, 0.2) }), filter("Low-pass 24", 5200, 0.1, 0.5, 0.4), sweep(0.02, 0.5, 0.4), amp(0.02, 0.3, 0.9, 0.3), lfo(1, 0, 5, { Fade: 0.7 }), links(["LFO 1", "Pitch", 0.09], ["Mod wheel", "Filter 1 cutoff", 0.2]), mono(2, 0.08), room(0.3, 0.6), echo(0.2)),
  make("lead-chip", "Arcade Hero", "Synth Leads", LEAD, 0.4, wave("a", "Chip", 0.5, { Rand: 0 }), filter("Low-pass 12", 15000), amp(0.001, 0.1, 0.75, 0.04), lfo(1, 0, 6, { Fade: 0.3 }), links(["LFO 1", "Pitch", 0.08], ["LFO 1", "A position", 0.12]), mono(1, 0)),

  // ── pads and textures ──
  make("pad-aurora", "Aurora Pad", "Synth Pads", MID, 0.5, wave("a", "Choir", 0.3, uni(5, 0.22, 1)), wave("b", "Octave Saws", 0.1, { Level: 0.35, ...uni(3, 0.3, 1) }), filter("Low-pass 24", 2200, 0.1, 0.8), sweep(1.2, 2, 0.4, 1.5), amp(0.7, 1, 0.85, 1.6, 0.4), lfo(1, 0, 0.12), links(["LFO 1", "A position", 0.3]), chorus(0.45), room(0.45, 0.8)),
  make("pad-velour", "Velour Analog Pad", "Synth Pads", MID, 0.3, wave("a", "Analog", 0.667, uni(5, 0.24, 0.9)), wave("b", "Pulse Width", 0.3, { Level: 0.4, ...uni(3, 0.18) }), filter("Low-pass 24", 1100, 0.15, 1), sweep(0.8, 2.5, 0.5, 1.2), amp(0.45, 1, 0.9, 1.3, 0.4), lfo(1, 0, 0.23), links(["LFO 1", "B position", 0.25], ["LFO 1", "Filter 1 cutoff", 0.05]), chorus(0.5), room(0.3, 0.65)),
  make("pad-tide", "Slow Tide", "Synth Pads", MID, 0.5, wave("a", "Comb Notch", 0.2, uni(4, 0.2, 1)), noise(0.06, 1), filter("Low-pass 12", 1500, 0.3), amp(1.4, 1, 0.9, 2.2, 0.3), lfo(1, 6, 0.25), lfo(2, 0, 0.09), links(["LFO 1", "Filter 1 cutoff", 0.12], ["LFO 2", "A position", 0.4], ["LFO 2", "Pan", 0.2]), room(0.5, 0.85)),
  make("pad-glass", "Glass Garden", "Synth Pads", MID, 0.5, wave("a", "FM Glass", 0.2, uni(4, 0.12, 1)), wave("b", "Church Organ", 0.2, { Oct: 1, Level: 0.25, ...uni(2, 0.1, 1) }), filter("Low-pass 12", 4200, 0.05), amp(0.6, 1.5, 0.75, 1.8, 0.4), lfo(1, 0, 0.2), links(["LFO 1", "A position", 0.25]), chorus(0.35), room(0.5, 0.85), echo(0.15, 5)),
  make("pad-dark", "Undertow", "Synth Pads", 48, 0.5, wave("a", "Reese", 0.4, uni(5, 0.28, 1)), sub(0.3, 0), filter("Low-pass 24", 520, 0.2), amp(1, 1, 0.95, 1.8, 0.3), lfo(1, 6, 0.4), links(["LFO 1", "Filter 1 cutoff", 0.12], ["LFO 1", "A position", 0.3]), room(0.4, 0.8), dirt(0.15)),
  make("pad-strings", "Silk Strings", "Strings", MID, 0.4, wave("a", "Bowed", 0.5, uni(6, 0.24, 1)), wave("b", "Bowed", 0.2, { Oct: 1, Level: 0.25, ...uni(3, 0.2, 1) }), filter("Low-pass 12", 3600, 0.05, 0.5), sweep(0.4, 1.5, 0.6, 0.8), amp(0.28, 0.6, 0.9, 0.7, 0.4), lfo(1, 0, 5.1, { Fade: 0.8 }), links(["LFO 1", "Pitch", 0.06]), chorus(0.4), room(0.3, 0.65)),
  make("pad-sidechain", "Breathing Chords", "Supersaw", MID, 0.4, wave("a", "Octave Saws", 0.25, uni(7, 0.34, 1)), filter("Low-pass 24", 2600, 0.15), amp(0.01, 0.3, 1, 0.3), synced(1, 2, 6), links(["LFO 1", "Volume", 0.5], ["LFO 1", "Filter 1 cutoff", 0.12]), room(0.25, 0.6)),
  make("tex-tape", "Worn Tape Texture", "Synth Pads", MID, 0.4, wave("a", "Analog", 0.4, uni(3, 0.15, 0.8)), noise(0.1, 2, 2), filter("Low-pass 24", 1400, 0.1), amp(0.4, 1, 0.9, 1.2, 0.4), lfo(1, 6, 0.9, { Global: 1 }), lfo(2, 0, 0.4, { Global: 1 }), links(["LFO 1", "Pitch", 0.08], ["LFO 2", "Pitch", 0.05]), dirt(0.3, -0.2), room(0.25)),
  make("tex-dust", "Digital Dust", "Synth Pads", MID, 0.6, wave("a", "Glitch", 0.2, uni(3, 0.1, 1)), wave("b", "Analog", 0.2, { Level: 0.5 }), filter("Band-pass", 1300, 0.2, 0, 0.6), amp(0.5, 1, 0.9, 1.5, 0.3), lfo(1, 5, 6), lfo(2, 0, 0.15), links(["LFO 1", "Filter 1 cutoff", 0.12], ["LFO 2", "A position", 0.2], ["LFO 1", "Pan", 0.4]), echo(0.3), room(0.4, 0.8)),

  // ── brass and stabs ──
  make("brass-anthem", "Anthem Brass", "Brass", MID, 0.4, wave("a", "Brass", 0.35, uni(5, 0.2, 0.8)), wave("b", "Analog", 0.667, { Level: 0.35, ...uni(3, 0.15) }), filter("Low-pass 24", 1100, 0.1, 1.8, 0.4), sweep(0.05, 0.5, 0.5), amp(0.02, 0.3, 0.9, 0.2), links(["Envelope 2", "A position", 0.3]), room(0.22, 0.6)),
  make("brass-horns", "Muted Horns", "Brass", MID, 0.5, wave("a", "Brass", 0.12, uni(3, 0.12, 0.6)), filter("Low-pass 24", 700, 0.1, 1.2, 0.4), sweep(0.08, 0.6, 0.6), amp(0.05, 0.3, 0.9, 0.25), room(0.25, 0.6)),
  make("stab-rave", "Rave Stab", "Brass", MID, 0.4, wave("a", "Octave Saws", 0.8, uni(5, 0.3, 0.8)), wave("b", "Pulse Width", 0.4, { Semi: 7, Level: 0.4, Uni: 2, Det: 0.2 }), filter("Low-pass 24", 1200, 0.3, 2.4), sweep(0, 0.18), amp(0.001, 0.4, 0, 0.12), dirt(0.35), room(0.25)),
  make("stab-vinyl", "Dug-Up Stab", "Brass", MID, 0.4, wave("a", "Brass", 0.6, uni(3, 0.14)), wave("b", "Drawbars", 0.5, { Level: 0.4 }), noise(0.12, 2, 2), filter("Band-pass", 1100, 0.15, 0.8, 0.2), sweep(0, 0.2), amp(0.002, 0.5, 0, 0.1), dirt(0.5, -0.1), room(0.15)),

  // ── voices ──
  make("vox-ooh", "Ooh Aah", "Ensemble", MID, 0.6, wave("a", "Choir", 0.15, uni(5, 0.16, 0.9)), noise(0.025, 1), filter("Low-pass 12", 3200, 0.05), amp(0.18, 0.5, 0.9, 0.5, 0.4), lfo(1, 0, 4.9, { Fade: 0.6 }), links(["LFO 1", "Pitch", 0.075], ["Mod wheel", "A position", 0.7]), chorus(0.3), room(0.35, 0.7)),
  make("vox-chop", "Vowel Chop", "Ensemble", MID, 0.5, wave("a", "Vowels", 0, uni(3, 0.12)), filter("Low-pass 12", 6000, 0.05), amp(0.004, 0.45, 0.3, 0.1), env3(0, 0.22), links(["Envelope 3", "A position", 0.55], ["Envelope 3", "Pitch", -0.25]), room(0.2), echo(0.2, 9)),
  make("vox-robot", "Robot Choir", "Ensemble", MID, 0.6, wave("a", "Robot Talk", 0.2, uni(3, 0.12, 0.8)), sub(0.15, -1), filter("Low-pass 12", 5000, 0.1), amp(0.01, 0.3, 0.95, 0.15), synced(1, 5, 9), links(["LFO 1", "A position", 0.35]), chorus(0.35), room(0.2)),
  make("vox-talk", "Say Yeah", "Synth Leads", MID, 0.4, wave("a", "Analog", 0.667, uni(3, 0.14)), filter("Vowel", 300, 0.55, 0, 0), sweep(0.05, 0.35, 0.3), amp(0.006, 0.3, 0.9, 0.12), { f1Env: 2.5 }, mono(2, 0.07), dirt(0.25), echo(0.15)),

  // ── arps and moving parts ──
  make("arp-neon", "Neon Arp", "Synth Leads", MID, -0.4, wave("a", "Pulse Width", 0.4, uni(2, 0.1)), filter("Low-pass 24", 800, 0.35, 2.6), sweep(0, 0.14), amp(0.001, 0.22, 0.1, 0.08), echo(0.35, 8, 0.45), room(0.15)),
  make("arp-drift", "Drift Sequence", "Synth Leads", MID, 0.5, wave("a", "Wavefold", 0.15, uni(2, 0.08)), filter("Low-pass 12", 1600, 0.25, 1.8), sweep(0, 0.12), amp(0.001, 0.3, 0.05, 0.15), lfo(1, 6, 0.4, { Global: 1 }), links(["LFO 1", "Filter 1 cutoff", 0.12], ["Random per note", "A position", 0.25], ["Random per note", "Pan", 0.3]), echo(0.3, 9, 0.4), room(0.25)),
  make("arp-gate", "Chopped Chords", "Supersaw", MID, 0.4, wave("a", "Octave Saws", 0.4, uni(5, 0.3, 1)), filter("Low-pass 24", 3400, 0.2), amp(0.002, 0.2, 1, 0.1), synced(1, 4, 11), synced(2, 0, 3), links(["LFO 1", "Volume", 0.95], ["LFO 2", "Filter 1 cutoff", 0.12]), echo(0.2, 8), room(0.2)),
  make("arp-glitch", "Broken Robot", "Synth Leads", MID, 0.5, wave("a", "Glitch", 0.5, { Rand: 0 }), wave("b", "Bit Steps", 0.6, { Level: 0.5, Rand: 0 }), filter("Low-pass 12", 6000, 0.2), amp(0.001, 0.25, 0.2, 0.06), synced(1, 5, 11), links(["LFO 1", "A position", 0.5], ["LFO 1", "Pan", 0.4]), echo(0.2, 11)),

  // ── organs ──
  make("organ-smoke", "Smoky Organ", "Organ", MID, 0.5, wave("a", "Drawbars", 0.5, { Rand: 0.3 }), filter("Low-pass 12", 4500), amp(0.004, 0.1, 1, 0.05), env3(0, 0.12), lfo(1, 0, 6.3), links(["LFO 1", "Pitch", 0.05], ["LFO 1", "Volume", 0.12], ["Mod wheel", "LFO 1 speed", 0.3]), chorus(0.3, 0.9), dirt(0.25), room(0.15)),
  make("organ-chapel", "Chapel Organ", "Organ", MID, 0.5, wave("a", "Church Organ", 0.4, uni(3, 0.05, 0.8)), wave("b", "Church Organ", 0.8, { Oct: -1, Level: 0.4 }), filter("Low-pass 12", 8000), amp(0.03, 0.1, 1, 0.25), room(0.45, 0.9)),
  make("organ-reed", "Harmonium", "Organ", MID, 0.5, wave("a", "Reed", 0.3, uni(2, 0.07, 0.4)), filter("Low-pass 12", 3800, 0.05), amp(0.06, 0.2, 0.95, 0.15), lfo(1, 6, 1.5), links(["LFO 1", "Volume", 0.06]), room(0.2)),

  // ── effects ──
  make("fx-riser", "Forge Riser", "FX", MID, 0.4, wave("a", "Octave Saws", 0.4, uni(7, 0.5, 1)), noise(0.35, 0), filter("Low-pass 24", 300, 0.4), { e3A: 4, e3D: 0.1, e3S: 1, e3C: 0.05 }, amp(0.6, 0.1, 1, 0.4, 0.2), links(["Envelope 3", "Pitch", 0.72], ["Envelope 3", "Filter 1 cutoff", 0.7]), room(0.35, 0.8)),
  make("fx-drop", "Downlifter", "FX", MID, 0.4, wave("a", "Sync Sweep", 0.6, uni(5, 0.5, 1)), noise(0.5, 0), filter("Low-pass 24", 7000, 0.3), { e3A: 0, e3D: 4, e3S: 0, e3C: 0.15 }, amp(0.002, 4, 0, 0.8, 0.2), links(["Envelope 3", "Pitch", 0.8], ["Envelope 3", "Filter 1 cutoff", 0.2]), { f1Cut: 900, f1Env: 0 }, room(0.45, 0.9)),
  make("fx-impact", "Deep Impact", "FX", MID, 0.4, wave("a", "Analog", 0.05, { Rand: 0, Oct: -2, Level: 1 }), noise(0.5, 1), filter("Low-pass 24", 200, 0.1, 5, 0), sweep(0, 0.5, 0, 0.5), env3(0, 0.25), amp(0.001, 2.2, 0, 1.2, 0.55), links(["Envelope 3", "Pitch", 0.95]), dirt(0.6), room(0.55, 0.95)),
  make("fx-laser", "Pew", "FX", LEAD, 0.4, wave("a", "Analog", 0.667, { Rand: 0 }), filter("Low-pass 12", 9000, 0.3), env3(0, 0.22), amp(0.001, 0.3, 0, 0.1), links(["Envelope 3", "Pitch", 1]), echo(0.3, 11, 0.5)),
  make("fx-drone", "Machine Room", "FX", 48, 0.5, wave("a", "Snarl", 0.2, uni(4, 0.35, 1)), noise(0.15, 3), { noiseRate: 340 }, filter("Comb", 110, 0.8, 0, 0), { f2Type: F["Low-pass 24"]!, f2Cut: 1600, f2Res: 0.3 }, amp(0.8, 1, 0.95, 1.5, 0.3), lfo(1, 6, 0.3), links(["LFO 1", "Filter 1 cutoff", 0.1], ["LFO 1", "A position", 0.3], ["LFO 1", "Filter 2 cutoff", 0.1]), room(0.45, 0.85)),
];

/** The note each preset is levelled and tuned at. */
export const forgePresetNote = (id: string): number => info.get(id)?.note ?? 60;
