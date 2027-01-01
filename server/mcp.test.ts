import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./index";
import { decodeBeat, encodeBeat } from "../shared/beat-link";
import { buildProduction, ProductionSpecSchema } from "../shared/producer";
import { parseMidi } from "../src/midi";
import type { FastifyInstance } from "fastify";

let app: FastifyInstance;
beforeAll(async () => { app = await buildApp({ logger: false }); await app.ready(); });
afterAll(() => app.close());

const post = (payload: unknown, headers: Record<string, string> = {}) => app.inject({ method: "POST", url: "/api/mcp", headers: { "content-type": "application/json", host: "localhost:1", ...headers }, payload: JSON.stringify(payload) });
const rpc = async (method: string, params?: unknown, headers?: Record<string, string>) => (await post({ jsonrpc: "2.0", id: 7, method, params }, headers)).json();
const call = (args: object) => rpc("tools/call", { name: "make_beat", arguments: args });

describe("MCP endpoint", () => {
  it("shakes hands with today's clients and answers notifications with 202", async () => {
    expect((await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } })).result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "pulseforge-studio" } });
    expect((await rpc("initialize", { protocolVersion: "1999-01-01" })).result.protocolVersion).toBe("2025-11-25");
    const note = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect([note.statusCode, note.body]).toEqual([202, ""]);
    expect((await app.inject({ method: "GET", url: "/api/mcp", headers: { host: "localhost" } })).statusCode).toBe(405);
  });
  it("speaks the stateless 2026-07-28 form, and says so when a version is unknown", async () => {
    const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
    const head = (m: string) => ({ "mcp-protocol-version": "2026-07-28", "mcp-method": m });
    expect((await rpc("server/discover", { _meta }, head("server/discover"))).result).toMatchObject({ resultType: "complete", supportedVersions: expect.arrayContaining(["2026-07-28"]), cacheScope: "public" });
    const bad = await post({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta } }, head("tools/call"));
    expect([bad.statusCode, bad.json().error.code]).toEqual([400, -32020]);
    const old = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "mcp-protocol-version": "1900-01-01" });
    expect([old.statusCode, old.json().error.code]).toEqual([400, -32022]);
  });
  it("makes the beat that was asked for, and the link rebuilds it exactly", async () => {
    const { result } = await call({ prompt: "dark trap 140 bpm in F# minor with bells", seed: 5 });
    expect(result.structuredContent).toMatchObject({ bpm: 140, key: "F# minor", seed: 5, genre: "Trap" });
    const spec = decodeBeat(result.structuredContent.open_url.split("#beat=")[1]);
    expect(buildProduction(spec).sections.map((s) => s.chords)).toEqual(result.structuredContent.sections.map((s: { chords: string[] }) => s.chords));
    expect((await call({ prompt: "dark trap 140 bpm in F# minor with bells", seed: 5 })).result.structuredContent).toEqual(result.structuredContent);
  });
  it("explicit fields win over the words, and own drums and sections are used", async () => {
    const { result } = await call({ prompt: "lofi at 80 bpm", bpm: 92, sections: [{ name: "Loop", bars: 4, role: "hook" }], drums: { kick: "x...x...x...x..." }, seed: 1 });
    expect(result.structuredContent).toMatchObject({ bpm: 92, bars: 4, sections: [{ name: "Loop" }] });
    const prod = buildProduction(decodeBeat(result.structuredContent.open_url.split("#beat=")[1]));
    expect(prod.parts.find((p) => p.role === "drums")!.drums!.kick!.filter((h) => h.index < 16).map((h) => h.index)).toEqual([0, 4, 8, 12]);
  });
  it("gives the MIDI file too", async () => {
    const url = new URL((await call({ genre: "house", bpm: 124, seed: 3 })).result.structuredContent.midi_url);
    const r = await app.inject({ method: "GET", url: url.pathname + url.search, headers: { host: "localhost" } });
    expect(r.headers["content-type"]).toBe("audio/midi");
    const midi = parseMidi(new Uint8Array(r.rawPayload).buffer);
    expect(midi.bpm).toBeCloseTo(124, 1);
    expect(midi.notes.length).toBeGreaterThan(50);
  });
  it("a bad value comes back as something the model can fix; bad calls as protocol errors", async () => {
    expect((await call({ bpm: 9000 })).result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("bpm") }] });
    expect((await rpc("tools/call", { name: "rm" })).error.code).toBe(-32602);
    expect((await rpc("nope")).error.code).toBe(-32601);
    expect((await post([1])).json()[0].error.code).toBe(-32600);
    expect((await app.inject({ method: "GET", url: "/api/beat.mid?b=zzz", headers: { host: "localhost" } })).statusCode).toBe(400);
  });
  it("websites still can't call it", async () => {
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://evil.example" })).statusCode).toBe(403);
  });
});

describe("beat links", () => {
  it("survive any title, and junk is refused", () => {
    const spec = ProductionSpecSchema.parse({ title: "Über — 夜 🎧", genre: "lofi", seed: 9 });
    expect(decodeBeat(encodeBeat(spec))).toEqual(spec);
    for (const junk of ["", "!!", btoa('{"bpm":9999}'), btoa("[]"), "a".repeat(70_000)]) expect(() => decodeBeat(junk)).toThrow(/link/);
  });
});

describe("review fixes", () => {
  it("a beat too big for a link is refused with advice, not handed out broken", async () => {
    const bar = "x...x...x...x...".repeat(16), drums = Object.fromEntries(["kick", "snare", "hat-closed", "hat-open", "clap", "perc", "rimshot", "shaker", "ride", "tom-low", "tom-mid", "tom-high", "cowbell", "crash", "tambourine"].map((d) => [d, bar]));
    const sections = Array.from({ length: 16 }, (_, i) => ({ name: `Section ${i}`, role: "verse", bars: 16, energy: 0.7, drums }));
    const { result } = await call({ genre: "trap", seed: 1, sections, motif: Array.from({ length: 16 }, (_, i) => ({ step: i, degree: i % 7 })) });
    expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("too big") }] });
  });
  it("motif note lengths arrive", async () => {
    const { result } = await call({ genre: "trap", seed: 1, motif: [{ step: 0, degree: 0, length: 8 }] });
    expect(decodeBeat(result.structuredContent.open_url.split("#beat=")[1]).motif).toEqual([{ step: 0, degree: 0, length: 8 }]);
  });
  it("the MIDI file plays fills only on their pass, and slides as tied notes", async () => {
    const { productionToMidi } = await import("./mcp");
    const prod = buildProduction(ProductionSpecSchema.parse({ genre: "boom-bap", seed: 5, sections: [{ name: "Verse", role: "verse", bars: 16, energy: 0.7 }, { name: "Out", role: "outro", bars: 4, energy: 0.3 }] }));
    const part = prod.parts.find((p) => p.role === "drums" && p.section === "Verse")!;
    const only = Object.values(part.drums!).flat().filter((h) => h.every);
    expect(only.length).toBeGreaterThan(0);
    const fillTicks = new Set(only.map((h) => h.index * 24 + h.micro));
    const midi = parseMidi(productionToMidi(prod));
    const loop = part.lengthSteps * 24;
    const passesWithFill = new Set(midi.notes.filter((n) => n.startTick < 16 * 384 && fillTicks.has(n.startTick % loop) && [45, 47, 50].includes(n.pitch)).map((n) => Math.floor(n.startTick / loop)));
    expect([...passesWithFill]).toEqual([16 * 384 / loop - 1]);
    // an 808 from 0 to 96 that slides to a fifth up at 48: one note, then the same note's second half at the new pitch
    const slid = { ...prod, sections: [{ ...prod.sections[0]!, bars: 1, startBar: 0 }], parts: [{ role: "bass" as const, section: prod.sections[0]!.name, lengthSteps: 16, notes: [{ pitch: 36, startTick: 0, lengthTicks: 96, velocity: 0.9 }, { pitch: 43, startTick: 48, lengthTicks: 48, velocity: 0.9, slide: true }] }] };
    expect(parseMidi(productionToMidi(slid)).notes.map((n) => [n.pitch, n.startTick, n.lengthTicks])).toEqual([[36, 0, 48], [43, 48, 48]]);
  });
  it("a body that isn't JSON gets a JSON-RPC parse error", async () => {
    const r = await app.inject({ method: "POST", url: "/api/mcp", headers: { "content-type": "application/json", host: "localhost" }, payload: "{bad" });
    expect([r.statusCode, r.json().error?.code]).toEqual([400, -32700]);
  });
});
