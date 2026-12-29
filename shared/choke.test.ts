import { describe, it, expect } from "vitest";
import { hatRole, hatsUnlinked, linkHats, linkNewHats } from "./choke";
import type { Channel } from "./project";

const drum = (role: string, chokeGroup?: number) =>
  ({ id: role, name: role, instrument: { type: "drum-sound", kitId: "k", soundId: `k/${role}` }, ...(chokeGroup ? { chokeGroup } : {}) }) as Channel;
const sample = (name: string) => ({ id: name, name, instrument: { type: "sampler", assetId: "a", params: {} } }) as unknown as Channel;
const groups = (list: Channel[]) => list.map((c) => c.chokeGroup ?? 0);

describe("hats cut each other", () => {
  it("knows hats from kit sounds and from sample names", () => {
    expect([drum("hat-open"), drum("hat-closed"), drum("ride")].map(hatRole)).toEqual(["open", "closed", null]);
    expect(["Open Hat 03", "OH dusty", "Closed Hi-Hat", "Pedal Hat", "Chat loop", "That kick"].map((n) => hatRole(sample(n)))).toEqual(["open", "open", "closed", "pedal", null, null]);
  });
  it("adding an open hat beside a closed one puts both in group 1, and touches nothing else", () => {
    const before = [drum("kick"), drum("hat-closed")];
    expect(groups(linkNewHats(before, [...before, drum("hat-open")]))).toEqual([0, 1, 1]);
    expect(groups(linkNewHats(before, [...before, drum("snare")]))).toEqual([0, 0, 0]);
  });
  it("a saved song whose hats ring over each other stays that way until asked", () => {
    const old = [drum("hat-closed"), drum("hat-open")];
    expect(hatsUnlinked(old)).toBe(true);
    expect(groups(linkNewHats(old, [...old, sample("Pedal Hat")]))).toEqual([0, 0, 0]);
    const cut = linkHats(old);
    expect(groups(cut)).toEqual([1, 1]);
    expect(hatsUnlinked(cut)).toBe(false);
  });
  it("skips a group other drums use, and joins the one a hat is in", () => {
    expect(groups(linkHats([drum("crash", 1), drum("hat-closed"), drum("hat-open")]))).toEqual([1, 2, 2]);
    expect(groups(linkHats([drum("hat-closed", 4), drum("hat-open")]))).toEqual([4, 4]);
  });
});
