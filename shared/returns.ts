/** Shared reverb and delay: one effect on its own bus, and every channel decides how much it sends there. */
import { MASTER_ID, newId, type EffectInstance, type MixerChannel, type Project } from "./project";

export type ReturnKind = "reverb" | "delay";
const SPACE = new Set(["reverb", "delay", "pingpong"]);

/** A bus that exists for its reverb or delay (an EQ around it is fine). */
export const isReturn = (c: MixerChannel): boolean => c.kind === "bus" && c.effects.some((f) => SPACE.has(f.type));

/** Add the bus. Delay follows the tempo at a dotted eighth. */
export function addReturn(project: Project, kind: ReturnKind): Project {
  const eq: EffectInstance = { id: newId("fx"), type: "eq3", enabled: true, params: { low: -12, lowFreq: 300, high: -3 } };
  const fx: EffectInstance = kind === "reverb"
    ? { id: newId("fx"), type: "reverb", enabled: true, params: { decay: 2.4, preDelay: 0.02, wet: 1 } }
    : { id: newId("fx"), type: "delay", enabled: true, params: { time: Math.min(1.5, Math.round((45 / project.bpm) * 1000) / 1000), feedback: 0.35, wet: 1 }, sync: { time: "1/8d" } };
  const same = project.mixer.channels.filter((c) => c.kind === "bus" && c.name.startsWith(kind === "reverb" ? "Reverb" : "Delay")).length;
  const bus: MixerChannel = {
    id: newId("bus"), name: `${kind === "reverb" ? "Reverb" : "Delay"}${same ? ` ${same + 1}` : ""}`, color: kind === "reverb" ? "#7f8cff" : "#5ad9c9", kind: "bus",
    volumeDb: 0, pan: 0, muted: false, soloed: false, effects: [fx, eq], sends: [], outputId: MASTER_ID, sidechainFromId: null, sidechainDepth: 0.85, sidechainRelease: 0.12,
  };
  return { ...project, mixer: { channels: [...project.mixer.channels, bus] } };
}

/** Set how much a channel sends; at the bottom of the fader the send is removed. */
export function setSend(project: Project, fromId: string, toId: string, levelDb: number): Project {
  if (fromId === toId) return project;
  return {
    ...project,
    mixer: {
      channels: project.mixer.channels.map((c) => {
        if (c.id !== fromId) return c;
        if (levelDb <= -60) return { ...c, sends: c.sends.filter((s) => s.toChannelId !== toId) };
        return c.sends.some((s) => s.toChannelId === toId)
          ? { ...c, sends: c.sends.map((s) => (s.toChannelId === toId ? { ...s, levelDb } : s)) }
          : { ...c, sends: [...c.sends, { toChannelId: toId, levelDb, preFader: false }] };
      }),
    },
  };
}
