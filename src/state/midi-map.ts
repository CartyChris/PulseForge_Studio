/** What a knob, fader or button on a MIDI controller can move, and how: values go 0–1 both ways. */
import { z } from "zod";
import { MASTER_ID, type EffectInstance, type MixerChannel, type Project } from "../../shared/project";
import { setSend } from "../../shared/returns";
import { clamp } from "../../shared/time";
import { controlValue, EFFECT_DEFS, effectControls } from "../engine/effects";
import { withEffectParam } from "../engine/fx/notes";
import { getEngine, SYNTH_ENGINES } from "../engine/instruments";
import { worthMoving } from "./automation-targets";

// names ride along with ids, so a fader tied to "Drums" also finds the Drums channel of the next song
const Named = { id: z.string().max(200), name: z.string().max(200) };
export const LearnTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("volume"), ...Named }),
  z.object({ kind: z.literal("pan"), ...Named }),
  z.object({ kind: z.literal("send"), ...Named, toId: z.string().max(200), toName: z.string().max(200) }),
  z.object({ kind: z.literal("macro"), macro: z.enum(["loudness", "drums", "bass", "music", "space"]) }),
  z.object({ kind: z.literal("instrument"), ...Named, param: z.string().max(80) }),
  z.object({ kind: z.literal("effect"), ...Named, effectId: z.string().max(200), type: z.string().max(40), param: z.string().max(80) }),
  /** by place, not by name: pad 1 is the first scene of every song */
  z.object({ kind: z.literal("launch"), what: z.enum(["slot", "scene", "stop", "stop-all"]), scene: z.number().int().min(0).max(199), column: z.number().int().min(0).max(31) }),
  z.object({ kind: z.literal("transport"), action: z.enum(["play", "stop", "record"]) }),
]);
export type LearnTarget = z.infer<typeof LearnTargetSchema>;
export type LaunchTarget = Extract<LearnTarget, { kind: "launch" }>;
/** these take a button or a pad as well as a knob */
export const isButton = (t: LearnTarget): boolean => t.kind === "transport" || t.kind === "launch";

/** One physical control: a CC number or a note, on a MIDI channel. */
export const MidiLinkSchema = z.object({ source: z.string().regex(/^(cc|note):\d{1,3}:\d{1,2}$/), target: LearnTargetSchema });
export type MidiLink = z.infer<typeof MidiLinkSchema>;

const KEY = "pf_midi_map";
export function loadLinks(): MidiLink[] {
  try { return z.array(MidiLinkSchema).max(500).parse(JSON.parse(localStorage.getItem(KEY) ?? "[]")); } catch { return []; }
}
export function saveLinks(links: MidiLink[]): void {
  try { localStorage.setItem(KEY, JSON.stringify(links)); } catch {}
}
export const sourceLabel = (source: string): string => {
  const [kind, num, ch] = source.split(":");
  return `${kind === "cc" ? "Knob" : "Key"} ${num} · ch ${ch}`;
};

/** the same Quick Mix groups as the Mix page */
const MACROS = {
  drums: ["Drums", /^(kick|drums)\b/i], bass: ["Bass", /^bass\b/i], music: ["Music", /^(chords|melody|counter|music bus)\b/i], space: ["Space", /^(reverb|delay)\b/i],
} as const;

const byRef = <T extends { id: string; name: string }>(list: T[], ref: { id: string; name: string }): T | undefined => list.find((x) => x.id === ref.id) ?? list.find((x) => x.name === ref.name);
const norm = (v: number, lo: number, hi: number) => clamp((v - lo) / (hi - lo), 0, 1);
const at = (n: number, lo: number, hi: number, step = 0) => { const v = lo + clamp(n, 0, 1) * (hi - lo); return step ? clamp(Math.round(v / step) * step, lo, hi) : v; };
const DB = [-60, 12] as const, MACRO_DB = [-30, 6] as const, SEND_DB = [-60, 6] as const, DRIVE_DB = [-12, 24] as const;

const patchMixer = (p: Project, ids: string[], fn: (c: MixerChannel) => MixerChannel): Project => ({ ...p, mixer: { channels: p.mixer.channels.map((c) => (ids.includes(c.id) ? fn(c) : c)) } });
const macroChannels = (p: Project, macro: keyof typeof MACROS | "loudness") => (macro === "loudness" ? p.mixer.channels.filter((c) => c.id === MASTER_ID) : p.mixer.channels.filter((c) => c.kind !== "master" && MACROS[macro][1].test(c.name)));
/** Loudness pushes the gain in front of the master limiter when there is one */
function loudnessDrive(p: Project): EffectInstance | undefined {
  const fx = p.mixer.channels.find((c) => c.id === MASTER_ID)?.effects ?? [];
  return fx.slice(0, Math.max(0, fx.findIndex((e) => e.type === "limiter"))).reverse().find((e) => e.type === "gain");
}

interface Control { value: number; set(v: number): Project }

/** The control in this project, or null when this song has no such thing. */
export function controlFor(p: Project, t: LearnTarget): Control | null {
  if (t.kind === "transport" || t.kind === "launch") return null;
  if (t.kind === "macro") {
    const drive = t.macro === "loudness" ? loudnessDrive(p) : undefined;
    if (drive) {
      return { value: norm(drive.params.gain ?? 0, ...DRIVE_DB), set: (v) => patchMixer(p, [MASTER_ID], (c) => ({ ...c, effects: c.effects.map((e) => (e.id === drive.id ? { ...e, params: { ...e.params, gain: at(v, ...DRIVE_DB, 0.5) } } : e)) })) };
    }
    const chs = macroChannels(p, t.macro);
    if (!chs.length) return null;
    const mean = chs.reduce((a, c) => a + c.volumeDb, 0) / chs.length;
    return { value: norm(mean, ...MACRO_DB), set: (v) => patchMixer(p, chs.map((c) => c.id), (c) => ({ ...c, volumeDb: clamp(c.volumeDb + at(v, ...MACRO_DB) - mean, -60, 12) })) };
  }
  if (t.kind === "instrument") {
    const ch = byRef(p.channels, t);
    if (ch?.instrument.type !== "synth") return null;
    const inst = ch.instrument;
    const d = getEngine(inst.synthId).params.find((x) => x.key === t.param);
    if (!d) return null;
    return {
      value: norm(inst.params[d.key] ?? d.default, d.min, d.max),
      set: (v) => ({ ...p, channels: p.channels.map((c) => (c.id === ch.id ? { ...c, instrument: { ...inst, params: { ...inst.params, [d.key]: at(v, d.min, d.max, d.step) } } } : c)) }),
    };
  }
  const m = byRef(p.mixer.channels, t);
  if (!m) return null;
  if (t.kind === "volume") return { value: norm(m.volumeDb, ...DB), set: (v) => patchMixer(p, [m.id], (c) => ({ ...c, volumeDb: at(v, ...DB) })) };
  if (t.kind === "pan") return { value: norm(m.pan, -1, 1), set: (v) => patchMixer(p, [m.id], (c) => ({ ...c, pan: at(v, -1, 1, 0.02) })) };
  if (t.kind === "send") {
    const to = byRef(p.mixer.channels, { id: t.toId, name: t.toName });
    if (!to) return null;
    return { value: norm(m.sends.find((s) => s.toChannelId === to.id)?.levelDb ?? -60, ...SEND_DB), set: (v) => setSend(p, m.id, to.id, at(v, ...SEND_DB, 1)) };
  }
  const fx = m.effects.find((e) => e.id === t.effectId) ?? m.effects.find((e) => e.type === t.type);
  const d = fx && effectControls(fx.type).find((x) => x.key === t.param);
  if (!fx || !d) return null;
  return {
    value: norm(controlValue(fx, d), d.min, d.max),
    set: (v) => patchMixer(p, [m.id], (c) => ({ ...c, effects: c.effects.map((e) => (e.id === fx.id ? withEffectParam(e, d.key, at(v, d.min, d.max, d.step)) : e)) })),
  };
}

export function targetName(t: LearnTarget): string {
  switch (t.kind) {
    case "transport": return { play: "Play / pause", stop: "Stop", record: "Record into Melody" }[t.action];
    case "launch": return { slot: `Live: column ${t.column + 1}, scene ${t.scene + 1}`, scene: `Live: scene ${t.scene + 1}`, stop: `Live: stop column ${t.column + 1}`, "stop-all": "Live: stop everything" }[t.what];
    case "macro": return `Quick Mix: ${t.macro === "loudness" ? "Loudness" : MACROS[t.macro][0]}`;
    case "volume": return `${t.name} volume`;
    case "pan": return `${t.name} pan`;
    case "send": return `${t.name} to ${t.toName}`;
    case "instrument": return `${t.name}: ${SYNTH_ENGINES.flatMap((e) => e.params).find((d) => d.key === t.param)?.name ?? t.param}`;
    case "effect": return `${t.name} ${EFFECT_DEFS[t.type as EffectInstance["type"]]?.name ?? t.type}: ${(t.type in EFFECT_DEFS && effectControls(t.type as EffectInstance["type"]).find((d) => d.key === t.param)?.name) || t.param}`;
  }
}
export const sameTarget = (a: LearnTarget, b: LearnTarget): boolean => JSON.stringify(LearnTargetSchema.parse(a)) === JSON.stringify(LearnTargetSchema.parse(b));

/** Everything in this song a knob could move, grouped for a list. */
export function learnTargets(p: Project): Array<{ group: string; items: Array<{ label: string; target: LearnTarget }> }> {
  const groups: Array<{ group: string; items: Array<{ label: string; target: LearnTarget }> }> = [];
  const add = (group: string, targets: Array<LearnTarget | { label: string; target: LearnTarget }>) => {
    if (targets.length) groups.push({ group, items: targets.map((t) => ("target" in t ? t : { label: targetName(t), target: t })) });
  };
  add("Transport", (["play", "stop", "record"] as const).map((action) => ({ kind: "transport", action })));
  if (p.live?.scenes.length) {
    const scenes = p.live.scenes.slice(0, 16).map((_, i) => i), columns = p.live.columns.slice(0, 8).map((_, i) => i);
    const launch = (what: LaunchTarget["what"], scene = 0, column = 0): LearnTarget => ({ kind: "launch", what, scene, column });
    add("Live", [...scenes.map((s) => launch("scene", s)), ...columns.map((c) => launch("stop", 0, c)), launch("stop-all"), ...scenes.flatMap((s) => columns.map((c) => launch("slot", s, c)))]);
  }
  add("Quick Mix", (["loudness", "drums", "bass", "music", "space"] as const).map((macro) => ({ kind: "macro" as const, macro })).filter((t) => macroChannels(p, t.macro).length));
  const buses = p.mixer.channels.filter((c) => c.kind === "bus");
  for (const m of p.mixer.channels) {
    const ref = { id: m.id, name: m.name };
    add(`Mixer: ${m.name}`, [
      { kind: "volume", ...ref }, { kind: "pan", ...ref },
      ...(m.kind === "track" ? buses.map((b): LearnTarget => ({ kind: "send", ...ref, toId: b.id, toName: b.name })) : []),
      ...m.effects.flatMap((e) => effectControls(e.type).filter((d) => worthMoving(e, d.key)).map((d) => ({ label: `${m.name} ${EFFECT_DEFS[e.type].name}: ${d.name}`, target: { kind: "effect" as const, ...ref, effectId: e.id, type: e.type, param: d.key } }))),
    ]);
  }
  for (const c of p.channels) {
    if (c.instrument.type === "synth") add(`Instrument: ${c.name}`, getEngine(c.instrument.synthId).params.map((d) => ({ label: `${c.name}: ${d.name}`, target: { kind: "instrument" as const, id: c.id, name: c.name, param: d.key } })));
  }
  return groups;
}
