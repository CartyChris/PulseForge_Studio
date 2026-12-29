import { describe, it, expect } from "vitest";
import { MASTER_ID, MixerChannelSchema, type MixerChannel } from "../../shared/project";
import { mixGates } from "./solo";

const ch = (id: string, more: Partial<MixerChannel> = {}): MixerChannel => MixerChannelSchema.parse({ id, name: id, ...more });
const send = (toChannelId: string) => ({ toChannelId, levelDb: -6, preFader: false });
/** drums and bass run through a bus, both send to a reverb, keys go straight on */
const mix = (solo: string[] = [], muted: string[] = []) => [
  ch(MASTER_ID, { kind: "master" }), ch("bus", { kind: "bus" }), ch("verb", { kind: "bus" }),
  ch("drums", { outputId: "bus", sends: [send("verb")] }), ch("bass", { outputId: "bus", sends: [send("verb")] }), ch("keys"),
].map((c) => ({ ...c, soloed: solo.includes(c.id), muted: muted.includes(c.id) }));
/** what of a sound put into `from` gets to the master */
const reaches = (channels: MixerChannel[], from: string): string[] => {
  const g = mixGates(channels), ways: string[] = [];
  const walk = (id: string, way: string) => {
    if (!g.strips.get(id)!.on) return;
    if (id === MASTER_ID) { ways.push(way || "straight"); return; }
    const c = channels.find((x) => x.id === id)!;
    if (g.strips.get(id)!.out) walk(c.outputId ?? MASTER_ID, way + (c.outputId ?? ""));
    c.sends.forEach((s, i) => { if (g.strips.get(id)!.sends[i]) walk(s.toChannelId, way + s.toChannelId); });
  };
  walk(from, "");
  return ways;
};

describe("solo", () => {
  it("nothing soloed: everything gets through", () => {
    expect(reaches(mix(), "drums")).toEqual(["bus", "verb"]);
    expect(reaches(mix(), "keys")).toEqual(["straight"]);
    expect(mixGates(mix()).direct).toBe(true);
  });
  it("a soloed channel is heard through its bus and its reverb, and nothing else is", () => {
    const m = mix(["drums"]);
    expect(reaches(m, "drums")).toEqual(["bus", "verb"]);
    expect(reaches(m, "bass")).toEqual([]);
    expect(reaches(m, "keys")).toEqual([]);
    expect(mixGates(m).direct).toBe(false);
  });
  it("soloing the bus plays what runs through it, soloing the reverb only the reverb", () => {
    expect(reaches(mix(["bus"]), "bass")).toEqual(["bus"]);
    expect(reaches(mix(["bus"]), "keys")).toEqual([]);
    expect(reaches(mix(["verb"]), "bass")).toEqual(["verb"]);
  });
  it("mute wins over solo, soloing the master changes nothing, and a loop in the routing ends", () => {
    expect(reaches(mix(["drums"], ["bus"]), "drums")).toEqual(["verb"]);
    expect(reaches(mix([MASTER_ID]), "keys")).toEqual(["straight"]);
    expect(mixGates(mix([MASTER_ID])).direct).toBe(true);
    const loop = [ch(MASTER_ID, { kind: "master" }), ch("a", { outputId: "b", soloed: true }), ch("b", { outputId: "a" })];
    expect(mixGates(loop).strips.get("b")!.on).toBe(true);
  });
});
