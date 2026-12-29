/** Hats that cut each other off, the way one real hi-hat does. */
import type { Channel } from "./project";

export type HatRole = "open" | "closed" | "pedal";

/** What kind of hat a channel is, from its kit sound or its name. */
export function hatRole(ch: Pick<Channel, "name" | "instrument">): HatRole | null {
  if (ch.instrument.type === "drum-sound") {
    if (/hat-open$/.test(ch.instrument.soundId)) return "open";
    if (/hat-closed$/.test(ch.instrument.soundId)) return "closed";
    return null;
  }
  if (ch.instrument.type !== "sampler") return null;
  const n = ch.name.toLowerCase();
  if (!/\bhi-?hats?\b|\bhats?\b|\bhh\b|\b[opc]hh?\b/.test(n)) return null;
  if (/\bopen\b|\boh+\b/.test(n)) return "open";
  if (/\bpedal\b|\bfoot\b|\bphh?\b/.test(n)) return "pedal";
  return "closed";
}

const hats = (channels: readonly Channel[]) => channels.filter((c) => hatRole(c));
const pair = (list: readonly Channel[]) => list.some((c) => hatRole(c) === "open") && list.some((c) => hatRole(c) !== "open");

/** An open hat rings on over the closed one: worth offering "Hats cut each other". */
export const hatsUnlinked = (channels: readonly Channel[]): boolean => {
  const h = hats(channels);
  return pair(h) && h.some((c) => !c.chokeGroup);
};

/** Put every hat in one group: the one a hat already has, else the first no other drum uses. */
export function linkHats(channels: readonly Channel[]): Channel[] {
  const h = hats(channels);
  if (!pair(h)) return [...channels];
  const taken = new Set(channels.filter((c) => !hatRole(c)).map((c) => c.chokeGroup));
  const group = h.find((c) => c.chokeGroup)?.chokeGroup ?? [1, 2, 3, 4, 5, 6, 7, 8].find((n) => !taken.has(n)) ?? 1;
  return channels.map((c) => (hatRole(c) && !c.chokeGroup ? { ...c, chokeGroup: group } : c));
}

/** Call after adding channels: new open and closed hats start out cutting each other. Hats that were
 *  already there together keep sounding as they did; that is the user's choice to change. */
export function linkNewHats(before: readonly Channel[], after: Channel[]): Channel[] {
  const had = new Set(before.map((c) => c.id));
  return after.some((c) => !had.has(c.id) && hatRole(c)) && !hatsUnlinked(before) ? linkHats(after) : after;
}
