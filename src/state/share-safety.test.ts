/** What a link from a stranger can't do. */
import { describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { encodeSong } from "../../shared/share-codec";
import { createEmptyProject, migrateProject, type Project } from "../../shared/project";
import { applyCommand } from "./commands";
import { receiveSong, tame, useIncoming } from "./share";

const strip = (id: string, over: object = {}) => ({ id, name: id, ...over });
const song = (channels: object[], master: object = {}): Project => migrateProject({ ...createEmptyProject("Link"), mixer: { channels: [strip("master", { kind: "master", ...master }), ...channels] } });
const fx = (type: string, params: object, i = 0) => ({ id: `fx${i}`, type, params });

describe("a shared song", () => {
  it("can't stack gain until it hurts, and an ordinary loud one still opens", () => {
    const stack = (n: number) => song([], { effects: Array.from({ length: n }, (_, i) => fx("gain", { gain: 1e9 }, i)) });
    expect(() => receiveSong(encodeSong(stack(4)).code)).toThrow(/far beyond any real song/);
    receiveSong(encodeSong(song([], { volumeDb: 6, effects: [fx("compressor", { makeup: 12 }), fx("eq3", { low: 6 }, 1), fx("gain", { gain: 9 }, 2), fx("limiter", {}, 3)] })).code);
    expect(useIncoming.getState().song!.project.mixer.channels[0]!.effects).toHaveLength(4);
  });
  it("can't route sound back into itself", () => {
    const p = tame(song([strip("a", { outputId: "b", sends: [{ toChannelId: "c" }] }), strip("b", { outputId: "a", sends: [{ toChannelId: "b" }, { toChannelId: "a" }] }), strip("c")]));
    const by = Object.fromEntries(p.mixer.channels.map((c) => [c.id, c]));
    expect(by.a!.outputId).toBe("b");
    expect(by.a!.sends.map((s) => s.toChannelId)).toEqual(["c"]);
    expect([by.b!.outputId, by.b!.sends]).toEqual([null, []]);
  });
  it("keeps the sound it was mixed on, and only that: no knob goes past its range by it", () => {
    const marks = (p: Project) => [p.soundVersion, ...p.channels.map((c) => (c.instrument.type === "synth" ? c.instrument.params.trimDb : 0)), ...p.mixer.channels.flatMap((m) => m.effects.map((f) => f.params.old))];
    const p = migrateProject(JSON.parse(readFileSync("e2e/old-songs/rnb-steel.json", "utf8"))), trip = (x: Project) => { receiveSong(encodeSong(x).code); return useIncoming.getState().song!.project; };
    expect(marks(p).filter((x) => x === 1).length).toBeGreaterThan(5);
    expect(marks(p).some((x) => x! < 0)).toBe(true);
    expect(marks(trip(p))).toEqual(marks(p));
    const loud = JSON.parse(JSON.stringify(p).replace(/"trimDb":-[\d.]+/g, '"trimDb":90')) as Project;
    expect(marks(trip(loud)).some((x) => x! > 2)).toBe(false);
    expect(marks(trip(song([], { effects: [fx("eq3", { low: 3 })] })))).toEqual([2, undefined]);
  });
  it("with names JavaScript gives a meaning to is just a song", () => {
    const p = JSON.parse(JSON.stringify(createEmptyProject("x")).replace('"patterns":[]', '"patterns":[{"id":"p","name":"constructor","notes":{"__proto__":[{"pitch":60,"startTick":0,"lengthTicks":9}],"constructor":[]}}]').replace('"effects":[]', '"effects":[{"id":"f","type":"gain","params":{"__proto__":5,"toString":9,"gain":3}}]')) as Project;
    receiveSong(encodeSong(p).code);
    const got = useIncoming.getState().song!.project;
    expect(got.mixer.channels[0]!.effects[0]!.params).toEqual({ gain: 3 });
    expect(({} as Record<string, unknown>).pitch).toBeUndefined();
  });
});

describe("a send that would come back round", () => {
  it("is refused as a command too", () => {
    const p = song([strip("a", { sends: [{ toChannelId: "b" }] }), strip("b")]);
    expect(() => applyCommand(p, { type: "addSend", fromMixerChannelId: "b", toMixerChannelId: "a", levelDb: -6 })).toThrow(/feed the sound back/);
    expect(() => applyCommand(p, { type: "addSend", fromMixerChannelId: "master", toMixerChannelId: "a", levelDb: -6 })).toThrow(/feed the sound back/);
  });
});
