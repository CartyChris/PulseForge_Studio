import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeMidi, listenToMidi } from "./midi-input";

describe("MIDI messages", () => {
  it("reads notes, and velocity 0 as letting go", () => {
    expect(decodeMidi([0x92, 60, 100])).toEqual({ type: "on", ch: 3, note: 60, velocity: 100 });
    expect(decodeMidi([0x90, 60, 0])).toEqual({ type: "off", ch: 1, note: 60 });
    expect(decodeMidi([0x80, 60, 64])).toEqual({ type: "off", ch: 1, note: 60 });
  });
  it("reads bend with an exact centre and both ends, controllers and pressure", () => {
    expect(decodeMidi([0xe0, 0, 64])).toEqual({ type: "bend", ch: 1, amount: 0 });
    expect(decodeMidi([0xe0, 127, 127])).toMatchObject({ amount: 1 });
    expect(decodeMidi([0xe0, 0, 0])).toMatchObject({ amount: -1 });
    expect(decodeMidi([0xb0, 64, 127])).toEqual({ type: "cc", ch: 1, num: 64, value: 127 });
    expect(decodeMidi([0xd5, 90])).toEqual({ type: "pressure", ch: 6, value: 90 });
  });
  it("ignores clock, sysex and scraps", () => {
    for (const x of [[0xf8], [0xf0, 1, 2], [], null]) expect(decodeMidi(x)).toBeNull();
  });
});

describe("devices", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("listens to what is plugged in later, and says when a device goes", async () => {
    const access: any = { inputs: new Map(), onstatechange: null };
    vi.stubGlobal("navigator", { requestMIDIAccess: async (o: object) => { expect(o).toEqual({ sysex: false }); return access; } });
    const seen: string[] = [];
    const stop = await listenToMidi({ onMessage: (m, id) => seen.push(`${id} ${m.type}`), onDevices: (d) => seen.push(d.map((x) => x.name).join() || "none"), onGone: (id) => seen.push(`${id} gone`) });
    const input: any = { id: "a", name: "Keys", state: "connected", onmidimessage: null };
    access.inputs.set("a", input);
    access.onstatechange();
    input.onmidimessage({ data: [0x90, 60, 1], timeStamp: 1 });
    input.state = "disconnected";
    access.onstatechange();
    expect(seen).toEqual(["none", "Keys", "a on", "a gone", "none"]);
    stop();
    expect(access.onstatechange).toBeNull();
  });
});
