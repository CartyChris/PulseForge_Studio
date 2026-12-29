/**
 * "Surprise me": a new sound that still does the job of the one it came from. It starts from a preset of the same
 * kind and moves only colour (waves, filter, movement, effects). Anything that could make it unplayable stays:
 * octave, tuning, playing mode, and envelopes keep their character.
 */
import { completeForgeParams, forgeParam, fromKnob, toKnob, TABLE_NAMES } from "./params";
import { FORGE_PRESETS } from "./presets";

/** waves that can stand in for each other without changing what the sound is for */
const FAMILIES = [
  ["Analog", "Pulse Width", "Octave Saws", "Hollow", "Comb Notch", "Reese", "Bowed", "Brass", "Reed"],
  ["Vowels", "Choir", "Robot Talk", "Growl"],
  ["FM Bell", "FM Glass", "FM Bass", "Wavefold"],
  ["Drawbars", "Church Organ", "Reed"],
  ["Growl", "Snarl", "Sync Sweep", "Reese", "FM Bass", "Bit Steps"],
  ["Chip", "Bit Steps", "Glitch", "Pulse Width"],
];

export function surprise(category: string, rnd: () => number): { params: Record<string, number>; from: string } {
  const pick = <T,>(list: readonly T[]): T => list[Math.min(list.length - 1, Math.floor(rnd() * list.length))]!;
  const same = FORGE_PRESETS.filter((p) => p.category === category);
  const base = pick(same.length ? same : FORGE_PRESETS.filter((p) => p.category !== "FX"));
  const p = completeForgeParams(base.params);
  const nudge = (key: string, by: number) => { const d = forgeParam(key); p[key] = fromKnob(d, toKnob(d, p[key]!) + (rnd() * 2 - 1) * by); };

  const low = category === "Bass", pure = p.aTable === 0 && p.aPos! < 0.12; // an 808 stays a sine at heart
  for (const o of ["a", "b"] as const) {
    if (!p[`${o}On`]) continue;
    const family = pick(FAMILIES.filter((f) => f.includes(TABLE_NAMES[p[`${o}Table`]!]!)));
    if (!(pure && o === "a")) { if (family && rnd() < 0.7) p[`${o}Table`] = TABLE_NAMES.indexOf(pick(family)); nudge(`${o}Pos`, 0.3); }
    if (p[`${o}Uni`]! > 1) { nudge(`${o}Det`, 0.1); nudge(`${o}Spread`, 0.2); }
    nudge(`${o}Level`, 0.12);
  }
  nudge("f1Cut", 0.1); nudge("f1Res", 0.15); nudge("f1Env", 0.12);
  if (p.f2Type) nudge("f2Cut", 0.1);
  nudge("e2D", 0.12); nudge("e1D", 0.06); nudge("e1R", 0.05);
  for (const l of ["l1", "l2"]) { if (p[`${l}Sync`]) p[`${l}Sync`] = pick([5, 6, 7, 8, 9, 10, 11]); else nudge(`${l}Rate`, 0.08); }
  for (let m = 1; m <= 8; m++) if (p[`m${m}Src`] && ![3, 4, 5].includes(p[`m${m}Dst`]!)) nudge(`m${m}Amt`, 0.08);
  nudge("drive", 0.15);
  if (!low) { p.fxChorus = rnd() < 0.4 ? 1 : p.fxChorus!; p.fxDelay = rnd() < 0.4 ? 1 : p.fxDelay!; p.dSync = pick([6, 8, 9]); nudge("rMix", 0.15); }
  p.rMix = Math.min(p.rMix!, low ? 0.1 : 0.5); p.dMix = Math.min(p.dMix!, 0.4); p.dFb = Math.min(p.dFb!, 0.5);
  p.f1Res = Math.min(p.f1Res!, 0.9);
  for (const m of ["mac1", "mac2", "mac3", "mac4"]) p[m] = 0;
  return { params: p, from: base.id };
}
