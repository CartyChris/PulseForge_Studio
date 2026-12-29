/** Mixer A/B: two complete mixer settings kept in the song (project.ui.mixerAB), switched as one undo step. */
import { MixerChannelSchema, type MixerChannel, type Project } from "../../../shared/project";

export type Slot = "a" | "b";
const SAVED = MixerChannelSchema.pick({
  id: true, volumeDb: true, pan: true, muted: true, soloed: true, effects: true, sends: true, outputId: true,
  sidechainFromId: true, sidechainDepth: true, sidechainRelease: true, sidechainAttack: true,
});
type Saved = ReturnType<typeof SAVED.parse>;
interface AB { on: Slot; a?: unknown; b?: unknown }

const read = (project: Project): AB => {
  const v = project.ui.mixerAB as Partial<AB> | undefined;
  return v && typeof v === "object" ? { on: v.on === "b" ? "b" : "a", a: v.a, b: v.b } : { on: "a" };
};
const snapshot = (project: Project): Saved[] => project.mixer.channels.map((c) => SAVED.parse(c));

export const activeSlot = (project: Project): Slot => read(project).on;

/** Keep the mix as it is in the slot you are leaving, and bring up the other one (the first time, it starts as a copy). */
export function switchTo(project: Project, slot: Slot): Project {
  const ab = read(project);
  if (ab.on === slot) return project;
  const ui = { ...project.ui, mixerAB: { ...ab, [ab.on]: snapshot(project), on: slot } };
  const saved = new Map<string, Saved>();
  for (const raw of Array.isArray(ab[slot]) ? ab[slot] as unknown[] : []) { const r = SAVED.safeParse(raw); if (r.success) saved.set(r.data.id, r.data); }
  const exists = new Set(project.mixer.channels.map((c) => c.id));
  const channels = project.mixer.channels.map((c): MixerChannel => {
    const s = saved.get(c.id);
    if (!s) return c; // added since that snapshot: leave it alone
    return {
      ...c, ...s, sidechainAttack: s.sidechainAttack,
      sends: s.sends.filter((x) => exists.has(x.toChannelId)),
      outputId: s.outputId && exists.has(s.outputId) ? s.outputId : null,
      sidechainFromId: s.sidechainFromId && exists.has(s.sidechainFromId) ? s.sidechainFromId : null,
    };
  });
  return { ...project, ui, mixer: { channels } };
}

/** Make the slot you are not on the same as this mix, ready to be changed. */
export function copyToOther(project: Project): Project {
  const ab = read(project);
  return { ...project, ui: { ...project.ui, mixerAB: { ...ab, [ab.on === "a" ? "b" : "a"]: snapshot(project) } } };
}
