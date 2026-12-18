/** Everything an automation clip can move, with names a person recognises and values in real units. */
import type { AutomationTarget, Project } from "../../shared/project";
import { EFFECT_DEFS } from "../engine/effects";

export const targetKey = (t: AutomationTarget): string => [t.kind, t.mixerChannelId ?? "", t.channelId ?? "", t.effectId ?? "", t.param ?? ""].join("|");

export interface TargetChoice { key: string; group: string; label: string; target: AutomationTarget }

export function automationTargets(project: Project): TargetChoice[] {
  const out: TargetChoice[] = [];
  const add = (group: string, label: string, target: AutomationTarget) => out.push({ key: targetKey(target), group, label, target });
  for (const m of project.mixer.channels) {
    add(m.name, `${m.name} volume`, { kind: "mixer-volume", mixerChannelId: m.id });
    add(m.name, `${m.name} pan`, { kind: "mixer-pan", mixerChannelId: m.id });
    for (const fx of m.effects) {
      for (const p of EFFECT_DEFS[fx.type].params) add(m.name, `${m.name} ${EFFECT_DEFS[fx.type].name}: ${p.name}`, { kind: "effect-param", mixerChannelId: m.id, effectId: fx.id, param: p.key });
    }
  }
  for (const c of project.channels) add("Instruments", `${c.name} volume`, { kind: "channel-volume", channelId: c.id });
  return out;
}

export function targetLabel(project: Project, t: AutomationTarget): string {
  const key = targetKey(t);
  return automationTargets(project).find((c) => c.key === key)?.label ?? (t.kind === "bpm" ? "Tempo" : "Removed control");
}

/** A 0–1 automation value as the control shows it. */
export function automationReadout(project: Project, t: AutomationTarget, v: number): string {
  if (t.kind === "mixer-volume" || t.kind === "channel-volume") return `${(-60 + v * 72).toFixed(1)} dB`;
  if (t.kind === "mixer-pan") { const p = Math.round((v * 2 - 1) * 100); return p === 0 ? "C" : p < 0 ? `${-p}L` : `${p}R`; }
  if (t.kind === "bpm") return `${Math.round(20 + v * 380)} BPM`;
  const fx = project.mixer.channels.find((m) => m.id === t.mixerChannelId)?.effects.find((f) => f.id === t.effectId);
  const d = fx && EFFECT_DEFS[fx.type].params.find((p) => p.key === t.param);
  if (!d) return v.toFixed(2);
  const x = d.min + v * (d.max - d.min);
  return Math.abs(x) >= 100 ? String(Math.round(x)) : x.toFixed(2);
}
