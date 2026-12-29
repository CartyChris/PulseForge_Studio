/** Small shared pieces for the effect editors: change one effect, start automating a control. */
import { useStudio } from "../../state/store";
import type { AutomationTarget, EffectInstance, MixerChannel } from "../../../shared/project";
import { automateControl } from "../../state/automation-targets";

export const patchEffects = (channelId: string, fn: (effects: EffectInstance[], channel: MixerChannel) => EffectInstance[]): void =>
  useStudio.getState().update((p) => ({ ...p, mixer: { channels: p.mixer.channels.map((c) => (c.id === channelId ? { ...c, effects: fn(c.effects, c) } : c)) } }));
export const patchEffect = (channelId: string, effectId: string, fn: (fx: EffectInstance) => EffectInstance): void =>
  patchEffects(channelId, (list) => list.map((f) => (f.id === effectId ? fn(f) : f)));

/** Move an effect to another place in the chain. */
export const moveEffect = (channelId: string, effectId: string, to: number): void => patchEffects(channelId, (list) => {
  const from = list.findIndex((f) => f.id === effectId), at = Math.max(0, Math.min(list.length - 1, to));
  if (from < 0 || from === at) return list;
  const next = [...list];
  next.splice(at, 0, ...next.splice(from, 1));
  return next;
});

/** Make the automation clip and go to where it is drawn. */
export function automate(target: AutomationTarget, value: number): void {
  const st = useStudio.getState();
  const r = automateControl(st.project, target, value);
  if (!r.existing) st.update(() => r.project);
  st.select({ clipIds: [r.clipId] });
  st.setTab("playlist");
  st.toast(r.existing ? "Already automated: here is its clip" : "Click the line on the new clip to draw the change");
}
