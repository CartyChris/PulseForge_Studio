/** Everything an automation clip can move, with names a person recognises and values in real units. */
import { ClipSchema, newId, TrackSchema, type AutomationTarget, type Clip, type EffectInstance, type Project, type Track } from "../../shared/project";
import { ticksPerBar } from "../../shared/time";
import { tempoFromNorm } from "../../shared/tempo";
import { EFFECT_DEFS, effectControls } from "../engine/effects";
import { eqBand, hasGain, hasQ } from "../engine/fx/eq-math";

export const targetKey = (t: AutomationTarget): string => [t.kind, t.mixerChannelId ?? "", t.channelId ?? "", t.effectId ?? "", t.param ?? ""].join("|");

export interface TargetChoice { key: string; group: string; label: string; target: AutomationTarget }

/** The EQ and the shaper have dozens of numbers: offer the ones that do something and are worth drawing. */
export function worthMoving(fx: EffectInstance, key: string): boolean {
  if (fx.type === "shaper") return !/^(p\d+|join|shape|rate)$/.test(key);
  const m = fx.type === "eq8" ? /^b(\d)(\w+)$/.exec(key) : null;
  if (!m) return true;
  const b = eqBand(fx.params, Number(m[1]) - 1);
  return b.on && (m[2] === "freq" || (m[2] === "gain" && hasGain(b.type)) || (m[2] === "q" && hasQ(b.type)));
}

export function automationTargets(project: Project): TargetChoice[] {
  const out: TargetChoice[] = [];
  const add = (group: string, label: string, target: AutomationTarget) => out.push({ key: targetKey(target), group, label, target });
  add("Song", "Tempo", { kind: "bpm" });
  for (const m of project.mixer.channels) {
    add(m.name, `${m.name} volume`, { kind: "mixer-volume", mixerChannelId: m.id });
    add(m.name, `${m.name} pan`, { kind: "mixer-pan", mixerChannelId: m.id });
    for (const fx of m.effects) {
      for (const p of effectControls(fx.type)) if (worthMoving(fx, p.key)) add(m.name, `${m.name} ${EFFECT_DEFS[fx.type].name}: ${p.name}`, { kind: "effect-param", mixerChannelId: m.id, effectId: fx.id, param: p.key });
    }
  }
  for (const c of project.channels) add("Instruments", `${c.name} volume`, { kind: "channel-volume", channelId: c.id });
  return out;
}

export function targetLabel(project: Project, t: AutomationTarget): string {
  const key = targetKey(t);
  return automationTargets(project).find((c) => c.key === key)?.label ?? "Removed control";
}

/** A 0–1 automation value as the control shows it. */
export function automationReadout(project: Project, t: AutomationTarget, v: number): string {
  if (t.kind === "mixer-volume" || t.kind === "channel-volume") return `${(-60 + v * 72).toFixed(1)} dB`;
  if (t.kind === "mixer-pan") { const p = Math.round((v * 2 - 1) * 100); return p === 0 ? "C" : p < 0 ? `${-p}L` : `${p}R`; }
  if (t.kind === "bpm") return `${Math.round(tempoFromNorm(v) * 10) / 10} BPM`;
  const fx = project.mixer.channels.find((m) => m.id === t.mixerChannelId)?.effects.find((f) => f.id === t.effectId);
  const d = fx && effectControls(fx.type).find((p) => p.key === t.param);
  if (!d) return v.toFixed(2);
  const x = d.min + v * (d.max - d.min);
  return Math.abs(x) >= 100 ? String(Math.round(x)) : x.toFixed(2);
}

/** Start automating a control: a clip over the whole song (or 4 bars) holding its current value, ready to draw on. */
export function automateControl(project: Project, target: AutomationTarget, value: number): { project: Project; clipId: string; existing: boolean } {
  const key = targetKey(target);
  const already = project.clips.find((c) => c.kind === "automation" && c.automationTarget && targetKey(c.automationTarget) === key);
  if (already) return { project, clipId: already.id, existing: true };
  const bar = ticksPerBar(project.timeSignature);
  const end = Math.max(0, ...project.clips.map((c) => c.startTick + c.lengthTicks));
  const lengthTicks = end ? Math.ceil(end / bar) * bar : 4 * bar;
  const label = targetLabel(project, target);
  const track: Track = TrackSchema.parse({ id: newId("trk"), name: label, kind: "automation", color: "#5ad9c9" });
  const clip: Clip = ClipSchema.parse({
    id: newId("clip"), trackId: track.id, kind: "automation", startTick: 0, lengthTicks, name: `Auto: ${label}`, automationTarget: target,
    automationPoints: [{ tick: 0, value, curve: 0 }, { tick: lengthTicks, value, curve: 0 }],
  });
  return { project: { ...project, tracks: [...project.tracks, track], clips: [...project.clips, clip] }, clipId: clip.id, existing: false };
}
