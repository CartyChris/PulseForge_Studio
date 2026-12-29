/**
 * Songs saved before the sound engine was rebuilt (December 2026) were mixed by ear on instruments and effects that
 * have since been put right. Opening one of them notes on the affected parts how they used to sound, so the balance
 * somebody liked stays as it was. Choosing the sound or the effect again gives the new one. Pure.
 */
import type { Project } from "./project";

export const SOUND_VERSION = 2;

/** What these sounds gained in level when they were rebuilt, dB: old songs turn them back down by this. */
export const GAINED: Record<string, number> = { "supersaw-chords": 1.5, "nylon-guitar": 8, "harp-plucked": 12, "electric-guitar-clean": 3, "steel-guitar": 3, "twelve-string-guitar": 2.5 };

/** The notes this file leaves on a sound or an effect. No knob shows them, so a list of knobs doesn't have them. */
export const oldMarks = (params: Record<string, number>): Record<string, number> => ({
  ...(params.trimDb! < 0 && { trimDb: Math.max(-24, params.trimDb!) }), ...(params.old === 1 && { old: 1 }),
});

const changed = (f: { type: string }): boolean => f.type === "eq3" || f.type === "widener";

export function keepOldSound(p: Project): Project {
  return {
    ...p,
    soundVersion: SOUND_VERSION,
    channels: p.channels.map((c) => {
      const i = c.instrument, gain = i.type === "synth" ? GAINED[i.presetId] : undefined;
      return i.type === "synth" && gain ? { ...c, instrument: { ...i, params: { ...i.params, trimDb: -gain } } } : c;
    }),
    // the equalizer used to dip around its two crossovers, and the widener only ever got a mono sound; see EFFECT_DEFS
    mixer: { channels: p.mixer.channels.map((m) => (m.effects.some(changed) ? { ...m, effects: m.effects.map((f) => (changed(f) ? { ...f, params: { ...f.params, old: 1 } } : f)) } : m)) },
  };
}
