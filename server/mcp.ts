/**
 * PulseForge for other AI apps: a small MCP server (stateless HTTP, plain JSON replies). Claude, ChatGPT or any
 * MCP client can make a beat and hand back a link that opens it, fully editable, in the studio.
 * No keys, no accounts, nothing stored: the beat is composed from rules and lives inside the link.
 *   POST /api/mcp        JSON-RPC (2025-03-26 … 2025-11-25 handshake, and the 2026-07-28 stateless form)
 *   GET  /api/beat.mid   the same beat as a MIDI file
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { buildProduction, BASS_STYLES, CHORD_STYLES, MELODY_STYLES, GENRE_IDS, GENRES, PART_ROLES, ProductionSpecSchema, SECTION_ROLES, type Production, type ProductionSpec } from "../shared/producer";
import { directFromPrompt } from "../shared/director";
import { decodeBeat, encodeBeat, MAX_BEAT_CODE } from "../shared/beat-link";
import { TICKS_PER_STEP } from "../shared/time";
import { GM_DRUM, writeMidi, type MidiTrack } from "../src/midi";

const MODERN = "2026-07-28";
const LEGACY = ["2025-11-25", "2025-06-18", "2025-03-26"];
const SERVER = { name: "pulseforge-studio", title: "PulseForge Studio", version: "1.0.0" };
const INSTRUCTIONS =
  "Make beats the user can open and edit in PulseForge Studio. Call make_beat with what they asked for in their words, plus any details you want to decide yourself (tempo, key, chords, sections, drum grids, a melody motif). Always give the user the open_url link from the result.";

const str = (description: string, extra: object = {}) => ({ type: "string", description, ...extra });
const num = (minimum: number, maximum: number, description: string) => ({ type: "number", minimum, maximum, description });
const GRID = "16 characters per bar, one per 16th note: x hit, X accent, o soft, g ghost, r/R roll, . rest";
const DRUMS = { type: "object", description: `Your own drum pattern per drum (kick, snare, clap, hat-closed, hat-open, perc, rimshot, shaker…). ${GRID}`, additionalProperties: { type: "string", maxLength: 260 } };

const TOOLS = [
  {
    name: "make_beat",
    title: "Make a beat",
    description: "Compose a complete, arranged beat (drums, bass, chords, melody, mix) and return a link that opens it in PulseForge Studio, where every note and sound can be edited, plus a MIDI download. Free, instant, and the same input with the same seed always gives the same beat.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: str("What the beat should be, in plain words, e.g. 'dark trap at 140 in F# minor with bells'", { maxLength: 2000 }),
        title: str("Song title", { maxLength: 80 }),
        genre: str("Style. See list_styles", { enum: [...GENRE_IDS] }),
        mood: str("Mood words", { maxLength: 160 }),
        bpm: num(50, 200, "Tempo"),
        key: str("Root note, e.g. C, F#, Bb", { maxLength: 3 }),
        scale: str("e.g. minor, major, dorian, phrygian, harmonic minor", { maxLength: 24 }),
        swing: num(0, 0.75, "0 is straight"),
        length: str("How long the arrangement is", { enum: ["short", "standard", "extended"] }),
        progression: { type: "array", items: { type: "string", maxLength: 8 }, minItems: 1, maxItems: 8, description: "Chords as roman numerals (i, VI, iv7) or names (Am, F#m7)" },
        sections: {
          type: "array", minItems: 1, maxItems: 16, description: "Your own arrangement, in order",
          items: {
            type: "object", required: ["name", "bars"],
            properties: {
              name: { type: "string", maxLength: 40 }, role: { type: "string", enum: [...SECTION_ROLES] }, bars: { type: "integer", minimum: 1, maximum: 32 },
              energy: { type: "number", minimum: 0, maximum: 1 }, parts: { type: "array", items: { type: "string", enum: [...PART_ROLES] } }, drums: DRUMS,
            },
          },
        },
        styles: {
          type: "object", description: "How each part plays",
          properties: { bass: { type: "string", enum: [...BASS_STYLES] }, chords: { type: "string", enum: [...CHORD_STYLES] }, melody: { type: "string", enum: [...MELODY_STYLES] } },
        },
        drums: DRUMS,
        motif: {
          type: "array", maxItems: 32, description: "A 2-bar melody idea the engine varies and fits to the chords",
          items: { type: "object", required: ["step", "degree"], properties: { step: { type: "integer", minimum: 0, maximum: 31, description: "16th note position" }, degree: { type: "integer", minimum: -7, maximum: 14, description: "Scale step: 0 is the root, 7 the octave, negative below" }, length: { type: "integer", minimum: 1, maximum: 16, description: "In 16th notes (default 2)" } } },
        },
        seed: { type: "integer", minimum: 0, maximum: 2147483647, description: "Same seed, same beat. Change it for another take" },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "list_styles",
    title: "List beat styles",
    description: "Every style make_beat knows, with its usual tempo range, keys and scales.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

/** One MIDI track per part, laid out over the whole arrangement. */
export function productionToMidi(prod: Production): ArrayBuffer {
  const tracks = PART_ROLES.map((role, i): MidiTrack => {
    const notes: MidiTrack["notes"] = [];
    for (const sec of prod.sections) {
      const part = prod.parts.find((p) => p.role === role && p.section === sec.name);
      if (!part) continue;
      const len = part.lengthSteps * TICKS_PER_STEP, start = sec.startBar * 16 * TICKS_PER_STEP, end = start + sec.bars * 16 * TICKS_PER_STEP;
      for (let at = start; at < end; at += len) {
        const pass = Math.round((at - start) / len);
        for (const [drum, hits] of Object.entries(part.drums ?? {})) {
          for (const h of hits) {
            if (h.every && pass % h.every[1] !== h.every[0] - 1) continue; // a fill that plays only on its own pass
            const t = at + h.index * TICKS_PER_STEP + h.micro;
            if (t < end) notes.push({ pitch: GM_DRUM[drum as keyof typeof GM_DRUM] ?? 37, startTick: Math.max(0, t), lengthTicks: TICKS_PER_STEP, velocity: h.velocity });
          }
        }
        for (const n of part.notes ?? []) {
          const t = at + n.startTick;
          if (t >= end) continue;
          const ringing = n.slide ? [...notes].reverse().find((x) => x.startTick < t && x.startTick + x.lengthTicks > t) : undefined;
          if (ringing) { // a slide bends the note already ringing: tie it over to the new pitch, as the studio's own export does
            const rest = ringing.startTick + ringing.lengthTicks - t;
            ringing.lengthTicks = t - ringing.startTick;
            notes.push({ pitch: n.pitch, startTick: t, lengthTicks: rest, velocity: ringing.velocity });
          } else if (!n.slide) notes.push({ pitch: n.pitch, startTick: t, lengthTicks: Math.min(n.lengthTicks, end - t), velocity: n.velocity });
        }
      }
    }
    return { name: role, channel: role === "drums" ? 9 : i, notes };
  }).filter((t) => t.notes.length);
  return writeMidi(tracks, prod.spec.bpm);
}

/** What was asked for, with the words read by the offline director and the explicit fields winning. */
export function specFromArgs(args: Record<string, unknown>): ProductionSpec {
  const { prompt, ...explicit } = args;
  const seed = typeof args.seed === "number" ? args.seed : Math.floor(Math.random() * 2_000_000_000);
  const heard = directFromPrompt([args.genre, typeof prompt === "string" ? prompt : "", args.mood].filter(Boolean).join(" "), seed).spec;
  return ProductionSpecSchema.parse({ ...heard, ...explicit, seed, notes: typeof prompt === "string" ? prompt.slice(0, 300) : "" });
}

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, "0")}`;

function makeBeat(args: Record<string, unknown>, base: string) {
  const parsed = specFromArgs(args);
  const prod = buildProduction(parsed);
  const code = encodeBeat(parsed);
  if (code.length > MAX_BEAT_CODE) throw new Error(`the beat is too big to fit in a link (${code.length} characters, the limit is ${MAX_BEAT_CODE}). Use fewer sections or shorter drum grids: a grid repeats, so one bar of it is enough`);
  const s = prod.spec;
  const beat = {
    title: s.title, genre: GENRES[s.genre].name, bpm: s.bpm, key: `${s.key} ${s.scale}`, seed: s.seed, bars: prod.totalBars,
    duration: clock((prod.totalBars * 4 * 60) / s.bpm),
    sections: prod.sections.map((x) => ({ name: x.name, bars: x.bars, parts: x.parts, chords: x.chords })),
    open_url: `${base}/#beat=${code}`,
    ...(code.length < 7000 ? { midi_url: `${base}/api/beat.mid?b=${code}` } : {}), // longer ones exceed what servers accept in an address
  };
  const text = [
    `"${beat.title}": ${beat.genre}, ${beat.bpm} BPM, ${beat.key}, ${beat.bars} bars (${beat.duration}).`,
    beat.sections.map((x) => `${x.name} (${x.bars} bars: ${x.parts.join(", ") || "rest"}; ${x.chords.join(" ")})`).join("\n"),
    `Open and edit it: ${beat.open_url}`,
    beat.midi_url ? `MIDI file: ${beat.midi_url}` : "",
    `Seed ${beat.seed}: use it again with changes to keep the same ideas, or a new one for another take.`,
  ].filter(Boolean).join("\n\n");
  return { content: [{ type: "text", text }], structuredContent: beat, isError: false };
}

function listStyles() {
  const styles = GENRE_IDS.map((id) => ({ id, name: GENRES[id].name, about: GENRES[id].blurb, bpm: GENRES[id].bpm, keys: GENRES[id].keys, scales: GENRES[id].scales }));
  return { content: [{ type: "text", text: styles.map((s) => `${s.id}: ${s.about} ${s.bpm[0]}-${s.bpm[1]} BPM, ${s.scales.join("/")}`).join("\n") }], structuredContent: { styles }, isError: false };
}

interface Rpc { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: any }
interface Reply { status: number; body?: object }
const fail = (id: unknown, code: number, message: string, status = 200, data?: object): Reply => ({ status, body: { jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data ? { data } : {}) } } });

export function answer(msg: Rpc, headers: Record<string, unknown>, base: string): Reply {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return fail(null, -32600, "Not a JSON-RPC 2.0 request", 400);
  if (msg.id === undefined) return { status: 202 }; // notifications need no answer
  const id = msg.id, params = msg.params ?? {};
  const asked = params._meta?.["io.modelcontextprotocol/protocolVersion"] ?? (msg.method === "initialize" ? undefined : headers["mcp-protocol-version"]);
  const modern = asked === MODERN;
  if (asked !== undefined && !modern && !LEGACY.includes(asked)) return fail(id, -32022, "Unsupported protocol version", 400, { supported: [MODERN, ...LEGACY], requested: String(asked).slice(0, 40) });
  if (modern) {
    const wrong = headers["mcp-protocol-version"] !== MODERN ? "MCP-Protocol-Version" : headers["mcp-method"] !== msg.method ? "Mcp-Method" : msg.method === "tools/call" && headers["mcp-name"] !== params.name ? "Mcp-Name" : "";
    if (wrong) return fail(id, -32020, `Header mismatch: ${wrong} must match the request body`, 400);
  }
  const ok = (result: object): Reply => ({ status: 200, body: { jsonrpc: "2.0", id, result: { resultType: "complete", ...result } } });
  const cache = { ttlMs: 3_600_000, cacheScope: "public" };
  switch (msg.method) {
    case "initialize":
      return ok({ protocolVersion: LEGACY.includes(params.protocolVersion) ? params.protocolVersion : LEGACY[0], capabilities: { tools: {} }, serverInfo: SERVER, instructions: INSTRUCTIONS });
    case "server/discover":
      return ok({ supportedVersions: [MODERN, ...LEGACY], capabilities: { tools: {} }, _meta: { "io.modelcontextprotocol/serverInfo": SERVER }, instructions: INSTRUCTIONS, ...cache });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS, ...cache });
    case "tools/call": {
      if (!TOOLS.some((t) => t.name === params.name)) return fail(id, -32602, `Unknown tool: ${String(params.name).slice(0, 80)}`);
      if (params.name === "list_styles") return ok(listStyles());
      const args = params.arguments ?? {};
      if (typeof args !== "object" || Array.isArray(args)) return fail(id, -32602, "arguments must be an object");
      try {
        return ok(makeBeat(args, base));
      } catch (e) {
        // the model can read this and try again
        const issue = (e as { issues?: Array<{ path: Array<string | number>; message: string }> }).issues?.[0];
        return ok({ content: [{ type: "text", text: `Couldn't make that beat: ${issue ? `${issue.path.join(".")}: ${issue.message}` : (e as Error).message}` }], isError: true });
      }
    }
    default:
      return fail(id, -32601, `Unknown method: ${msg.method.slice(0, 80)}`, modern ? 404 : 200);
  }
}

const baseUrl = (req: FastifyRequest): string => {
  const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost").split(",")[0]!.trim();
  return `${process.env.PF_SERVERLESS === "1" ? "https" : "http"}://${/^[\w.:[\]-]+$/.test(host) ? host : "localhost"}`;
};

export function registerMcpRoutes(app: FastifyInstance): void {
  app.register(async (scope) => {
    // a body that isn't JSON gets a JSON-RPC answer a client can read, not the web server's own error
    scope.setErrorHandler((err, _req, reply) => {
      const parse = (err as { code?: string }).code === "FST_ERR_CTP_INVALID_JSON_BODY" || (err as { code?: string }).code === "FST_ERR_CTP_EMPTY_JSON_BODY";
      return parse ? reply.code(400).send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) : reply.send(err);
    });
    scope.post("/api/mcp", { bodyLimit: 256 * 1024 }, mcpPost);
  });
  async function mcpPost(req: FastifyRequest, reply: FastifyReply) {
    const body = req.body as Rpc | Rpc[];
    if (Array.isArray(body)) { // only the 2025-03-26 clients send batches
      if (!body.length || body.length > 10) return reply.code(400).send(fail(null, -32600, "Send 1 to 10 requests at once").body);
      const out = body.map((m) => answer(m, req.headers, baseUrl(req)).body).filter(Boolean);
      return out.length ? out : reply.code(202).send();
    }
    const r = answer(body, req.headers, baseUrl(req));
    return reply.code(r.status).send(r.body);
  }
  app.route({ method: ["GET", "DELETE"], url: "/api/mcp", handler: async (_req, reply) => reply.code(405).header("allow", "POST").send({ error: "This is PulseForge's MCP address. Add it to an AI app as a connector; it answers POST requests." }) });

  app.get("/api/beat.mid", async (req, reply) => {
    try {
      const prod = buildProduction(decodeBeat(String((req.query as { b?: unknown }).b ?? "")));
      const name = prod.spec.title.replace(/[^\w -]/g, "").trim().slice(0, 60) || "beat";
      return reply.header("content-type", "audio/midi").header("content-disposition", `attachment; filename="${name}.mid"`).send(Buffer.from(productionToMidi(prod)));
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
}
