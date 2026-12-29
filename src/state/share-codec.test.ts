import { describe, expect, it } from "vitest";
import { deflateSync, strToU8 } from "fflate";
import { decodeSong, encodeSong, inflateCapped, MAX_LINK_CODE } from "../../shared/share-codec";
import { PROJECT_TEMPLATES } from "../storage/projects";
import { MASTER_ID, newId, type AudioAsset, type Project } from "../../shared/project";
import { buildEventList } from "../engine/events";

const pack = (v: unknown) => `1${btoa(String.fromCharCode(...deflateSync(strToU8(typeof v === "string" ? v : JSON.stringify(v))))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
const template = (id: string) => PROJECT_TEMPLATES.find((t) => t.id === id)!.create();
const asset = (over: Partial<AudioAsset>): AudioAsset => ({ id: newId("asset"), name: "private vocal take", durationSec: 1, sampleRate: 44100, channels: 1, source: "recording", blobKey: "asset_secret_file.wav", originalBlobKey: null, licenseNote: "", tags: [], favorite: false, bpmEstimate: null, keyEstimate: null, aiMeta: { providerId: "x", model: "", prompt: "secret prompt", jobId: "", createdAt: "" }, ...over });

/** what is played, without the ids it is addressed by */
function heard(p: Project) {
  const order = new Map(p.channels.map((c, i) => [c.id, i]));
  const e = buildEventList(p);
  return JSON.stringify([e.endTick, ...[e.drums, e.notes].map((l) => (l as unknown as Array<Record<string, unknown> & { channelId: string }>).map(({ channelId, id: _id, noteId: _n, ...x }) => ({ ...x, ch: order.get(channelId) })))]);
}

describe("song links", () => {
  it.each(["trap-140", "lofi-tape", "phonk-memphis"])("carries every note of %s, with new ids", (id) => {
    const p = template(id);
    const { code, missing } = encodeSong(p);
    console.log(`share link ${id}: ${code.length} characters`);
    const back = decodeSong(code);
    expect(missing).toEqual([]);
    expect(back.project.name).toBe(p.name);
    expect(back.project.id).not.toBe(p.id);
    expect(back.project.mixer.channels.some((c) => c.id === MASTER_ID)).toBe(true);
    expect(back.project.mixer.channels.map((c) => c.effects.length)).toEqual(p.mixer.channels.map((c) => c.effects.length));
    expect(heard(back.project)).toBe(heard(p));
  });
  it("carries slides, mutes, rolls, own lengths, chokes, Forge and the newer effects, and drops recordings from key zones", () => {
    const p = template("trap-140"), own = asset({}), factory = asset({ source: "factory", name: "Riser 2s" });
    const synth = p.channels.find((c) => c.instrument.type === "synth")!, drum = p.channels.find((c) => c.instrument.type === "drum-sound")!;
    const full: Project = {
      ...p, assets: [own, factory],
      channels: [...p.channels.map((c) => (c === synth ? { ...c, instrument: { type: "synth" as const, synthId: "forge", presetId: "", params: { f1Cut: 640 } } } : c === drum ? { ...c, chokeGroup: 2 } : c)),
        { ...drum, id: newId("ch"), name: "Zones", instrument: { type: "sampler", assetId: factory.id, params: { zones: [{ assetId: own.id, root: 72, lo: 70, hi: 80 }, { assetId: factory.id, root: 48, lo: 40, hi: 50 }] } as never } }],
      patterns: [{ ...p.patterns[0]!, channelLengths: { [drum.id]: 12 }, steps: { [drum.id]: [{ index: 0, velocity: 1, probability: 1, micro: 0, ratchet: 3, pitch: -2, pan: 0.5, every: [2, 4] }] }, notes: { [synth.id]: [{ id: "a", pitch: 60, startTick: 0, lengthTicks: 48, velocity: 1, pan: 0, probability: 1, slide: true, muted: true }] } }, ...p.patterns.slice(1)],
      mixer: { channels: p.mixer.channels.map((c) => (c.id === MASTER_ID ? { ...c, effects: [{ id: newId("fx"), type: "eq8", enabled: true, params: { b1gain: 3 }, mix: 0.5 }, { id: newId("fx"), type: "delay", enabled: true, params: {}, sync: { time: "1/8d" } }] } : c)) },
    };
    const { project: q, missing } = decodeSong(encodeSong(full).code);
    const at = (from: Project, c: { id: string }) => q.channels[from.channels.findIndex((x) => x.id === c.id)]!;
    expect(at(full, synth).instrument).toMatchObject({ synthId: "forge", params: { f1Cut: 640 } });
    expect(at(full, drum).chokeGroup).toBe(2);
    expect(q.patterns[0]!.channelLengths).toEqual({ [at(full, drum).id]: 12 });
    expect(q.patterns[0]!.steps[at(full, drum).id]).toEqual(full.patterns[0]!.steps[drum.id]);
    expect(q.patterns[0]!.notes[at(full, synth).id]![0]).toMatchObject({ slide: true, muted: true });
    expect(q.mixer.channels.find((c) => c.id === MASTER_ID)!.effects).toMatchObject([{ type: "eq8", params: { b1gain: 3 }, mix: 0.5 }, { type: "delay", sync: { time: "1/8d" } }]);
    expect(missing).toEqual(["Zones"]);
    const zones = q.channels.at(-1)!.instrument;
    expect(zones).toMatchObject({ type: "sampler", assetId: q.assets[0]!.id, params: { zones: [{ assetId: q.assets[0]!.id, root: 48 }] } });
    expect(q.assets).toHaveLength(1);
  });
  it("leaves private things behind and says which parts can't come", () => {
    const p = template("trap-140");
    const own = asset({}), factory = asset({ source: "factory", name: "Riser 2s" });
    const full: Project = {
      ...p, notes: "secret note", assets: [own, factory], ui: { production: { prompt: "secret prompt" } },
      markers: [{ id: newId("m"), name: "secret comment", tick: 0, color: "#ffffff" }],
      channels: [...p.channels,
        { ...p.channels[0]!, id: newId("ch"), name: "Vox chop", instrument: { type: "sampler", assetId: own.id, params: {} as never } },
        { ...p.channels[0]!, id: newId("ch"), name: "Rise", instrument: { type: "sampler", assetId: factory.id, params: {} as never } }],
    };
    const { code, missing } = encodeSong(full);
    expect(missing).toEqual(["Vox chop"]);
    const back = decodeSong(code);
    expect(back.missing).toEqual(["Vox chop"]);
    expect(back.project.assets.map((a) => a.name)).toEqual(["Riser 2s"]);
    const text = JSON.stringify(back);
    for (const x of ["secret", "private", full.id, own.id, p.createdAt]) expect(text).not.toContain(x);
    const out = JSON.stringify(Object.values(decodeSong(code)));
    expect(out).not.toContain(p.channels[0]!.id);
  });
  it("stops a zip bomb while it unpacks", () => {
    const bomb = deflateSync(new Uint8Array(60 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(80_000);
    expect(() => inflateCapped(bomb, 4 * 1024 * 1024)).toThrow(/too big/);
    let bin = ""; for (const b of bomb) bin += String.fromCharCode(b);
    expect(() => decodeSong(`1${btoa(bin)}`)).toThrow(/damaged|too long/);
  });
  it("refuses cut-off, foreign and oversized links with a readable reason", () => {
    const { code } = encodeSong(template("trap-140"));
    expect(() => decodeSong(code.slice(0, code.length / 2))).toThrow(/damaged or incomplete/);
    expect(() => decodeSong("")).toThrow(/damaged/);
    expect(() => decodeSong("1!!!%%")).toThrow(/damaged/);
    expect(() => decodeSong(pack("not json"))).toThrow(/damaged/);
    expect(() => decodeSong(pack({ p: { hello: 1 } }))).toThrow(/damaged/);
    expect(() => decodeSong(pack({ p: { ...template("blank"), bpm: 9e9 } }))).toThrow(/damaged/);
    expect(() => decodeSong(`2${code.slice(1)}`)).toThrow(/newer/);
    expect(() => decodeSong(`1${"A".repeat(200_000)}`)).toThrow(/too long/);
    const p = template("trap-140");
    expect(() => decodeSong(pack({ p: { ...p, loop: { enabled: true, startTick: 0, endTick: 1e12 } } }))).toThrow(/bigger than a real song/);
  });
  it("cleans names, colours and anything it doesn't know", () => {
    const p = template("trap-140");
    const evil = { ...p, name: `<img src=x onerror=alert(1)>\u202e${"x".repeat(500)}`, extra: { a: 1 }, ui: { evil: true }, notes: "hi", channels: [{ ...p.channels[0]!, color: "red;background:url(https://evil.example)" }] };
    const back = decodeSong(pack({ p: evil, missing: ["<b>x</b>", 5, { a: 1 }] })).project;
    expect(back.name.length).toBeLessThanOrEqual(80);
    expect(back.name).not.toContain("\u202e");
    expect(back.channels[0]!.color).toBe("#8a93a6");
    expect(JSON.stringify(back)).not.toMatch(/evil/);
    expect("extra" in back).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it("knows when a song is too big for a link", () => {
    const p = template("trap-140");
    const notes = Array.from({ length: 9000 }, (_, i) => ({ id: `n${i}`, pitch: (i * 7919) % 128, startTick: (i * 104729) % 6000, lengthTicks: 1 + ((i * 31) % 97), velocity: ((i * 6151) % 1000) / 1000, pan: 0, probability: 1 }));
    const big = { ...p, patterns: [{ id: newId("pat"), name: "Big", color: "#fff", lengthSteps: 256, steps: {}, notes: { [p.channels[0]!.id]: notes }, swing: 0 }] };
    const r = encodeSong(big);
    expect(r.code.length).toBeGreaterThan(MAX_LINK_CODE);
    expect(r.tooLong).toBe(true);
    expect(encodeSong(p).tooLong).toBe(false);
  });
});
