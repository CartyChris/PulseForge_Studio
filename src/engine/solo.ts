/**
 * What is heard while something in the mixer is soloed: every way from a sound to the speakers that runs through a
 * soloed channel. So its buses, reverb and delay stay open and the other channels feeding them don't get through;
 * soloing a bus or a return plays what feeds it.
 */
import { MASTER_ID, type MixerChannel } from "../../shared/project";

export interface StripGates {
  /** the channel itself is heard (not muted, and on a soloed way when there is a solo) */
  on: boolean;
  /** its main output is open */
  out: boolean;
  /** each of its sends is open */
  sends: boolean[];
}
export interface MixGates {
  strips: Map<string, StripGates>;
  /** parts wired straight to the master */
  direct: boolean;
}

export function mixGates(channels: readonly MixerChannel[]): MixGates {
  const byId = new Map(channels.map((c) => [c.id, c]));
  const master = channels.find((c) => c.kind === "master")?.id ?? MASTER_ID;
  const outOf = (c: MixerChannel): string | null => (c.kind === "master" ? null : byId.has(c.outputId ?? MASTER_ID) ? c.outputId ?? MASTER_ID : master);
  const soloed = channels.filter((c) => c.soloed).map((c) => c.id);
  const spread = (from: string[], next: (id: string) => (string | null)[]): Set<string> => {
    const seen = new Set(from);
    for (const id of seen) for (const x of next(id)) if (x !== null && byId.has(x)) seen.add(x); // a Set grows while it is walked
    return seen;
  };
  const after = spread(soloed, (id) => { const c = byId.get(id)!; return [outOf(c), ...c.sends.map((s) => s.toChannelId)]; });
  const before = spread(soloed, (id) => channels.filter((c) => outOf(c) === id || c.sends.some((s) => s.toChannelId === id)).map((c) => c.id));
  const open = (from: string, to: string | null) => !soloed.length || after.has(from) || (to !== null && before.has(to));
  return {
    direct: open("", master),
    strips: new Map(channels.map((c) => [c.id, {
      on: !c.muted && (!soloed.length || after.has(c.id) || before.has(c.id)),
      out: open(c.id, outOf(c)),
      sends: c.sends.map((s) => open(c.id, s.toChannelId)),
    }])),
  };
}
