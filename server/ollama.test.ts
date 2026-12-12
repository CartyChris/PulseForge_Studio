import { describe, it, expect } from "vitest";
import { ollamaBase, ollamaModels, ollamaChat, contextFor, sameOllamaModel, ollamaSetLoaded, defaultOllamaModel } from "./ollama";
import { isChatModel, parseModelList, rankModels } from "./models";

type Call = { url: string; body: any };
/** A fake Ollama: answers /api/tags, /api/ps, /api/chat (streamed NDJSON) and /api/generate. */
function fake(opts: { tags?: any[]; ps?: any[]; chat?: (body: any) => { status?: number; lines: any[] }; split?: boolean } = {}) {
  const calls: Call[] = [];
  const f = (async (url: any, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const path = new URL(String(url)).pathname;
    calls.push({ url: String(url), body });
    if (path === "/api/tags") return Response.json({ models: opts.tags ?? [] });
    if (path === "/api/ps") return Response.json({ models: opts.ps ?? [] });
    if (path === "/api/generate") return Response.json({ done: true });
    const r = opts.chat!(body);
    if (r.status && r.status >= 400) return new Response(JSON.stringify(r.lines[0]), { status: r.status });
    const text = r.lines.map((l) => JSON.stringify(l)).join("\n");
    const bytes = new TextEncoder().encode(text);
    const cut = opts.split ? 7 : bytes.length;
    return new Response(new ReadableStream({ start(c) { for (let i = 0; i < bytes.length; i += cut) c.enqueue(bytes.slice(i, i + cut)); c.close(); } }));
  }) as typeof fetch;
  return { f, calls };
}
const T = (name: string, at: string, extra: any = {}) => ({ name, modified_at: at, size: 1e9, details: { parameter_size: "4B", quantization_level: "Q4_K_M", family: "qwen3" }, ...extra });

describe("Ollama adapter", () => {
  it("accepts any way people write the address", () => {
    expect(ollamaBase("http://localhost:11434/v1/")).toBe("http://localhost:11434");
    expect(ollamaBase("my-mac.tail.ts.net")).toBe("http://my-mac.tail.ts.net");
    expect(ollamaBase("https://x.ts.net/api")).toBe("https://x.ts.net");
    expect(ollamaBase("")).toBe("http://127.0.0.1:11434");
  });

  it("lists loaded models first, then newest, with sizes; hides embedding models", async () => {
    const { f } = fake({
      tags: [T("old:7b", "2026-01-01"), T("new:4b", "2026-11-01"), T("nomic-embed-text:latest", "2026-12-01"), T("hot:3b", "2025-01-01"), T("bertish", "2026-12-02", { details: { family: "bert" } })],
      ps: [{ name: "hot:3b" }],
    });
    const list = await ollamaModels("http://x:1", { fetch: f });
    expect(list.map((m) => m.id)).toEqual(["hot:3b", "new:4b", "old:7b"]);
    expect(list[0]).toMatchObject({ loaded: true, sizeBytes: 1e9, params: "4B", quant: "Q4_K_M" });
    expect(list[1]!.loaded).toBeUndefined();
  });

  it("sends the chosen model and a context window big enough for the whole prompt", async () => {
    const { f, calls } = fake({ chat: () => ({ lines: [{ message: { content: "he" } }, { message: { content: "llo" }, done: true }] }), split: true });
    const out = await ollamaChat("http://x:1", { system: "s".repeat(4000), user: "u".repeat(30000), model: "qwen3:8b", maxTokens: 4000, json: true }, { fetch: f });
    expect(out).toBe("hello"); // reassembled although every chunk splits a line
    const b = calls.at(-1)!.body;
    expect(b.model).toBe("qwen3:8b");
    expect(b.format).toBe("json");
    expect(b.options.num_ctx).toBe(16384);
    expect(b.options.num_ctx).toBeGreaterThanOrEqual(34000 / 4 + 4000);
  });

  it("with nothing chosen uses an installed model instead of guessing", async () => {
    const { f, calls } = fake({ tags: [T("gemma3:4b", "2026-11-01")], chat: () => ({ lines: [{ message: { content: "ok" } }] }) });
    await ollamaChat("http://x:1", { system: "s", user: "u" }, { fetch: f });
    expect(calls.at(-1)!.body.model).toBe("gemma3:4b");
    const none = fake({ tags: [] });
    await expect(ollamaChat("http://x:1", { system: "s", user: "u" }, { fetch: none.f })).rejects.toThrow(/no models yet/);
  });

  it("never starts a huge model on its own, only when it's picked (or already in memory)", () => {
    const big = { id: "big:35b", sizeBytes: 37e9 }, small = { id: "small:4b", sizeBytes: 3e9 }, mid = { id: "mid:20b", sizeBytes: 14e9 };
    expect(defaultOllamaModel([big, small])).toBe("small:4b"); // newest first, but too big
    expect(defaultOllamaModel([{ ...big, loaded: true }, small])).toBe("big:35b");
    expect(defaultOllamaModel([big, mid])).toBe("mid:20b"); // all big: the least bad
    expect(defaultOllamaModel([small, big])).toBe("small:4b");
    expect(defaultOllamaModel([])).toBeUndefined();
  });

  it("a model that can't turn thinking off is asked again; a missing model says how to get it; an empty answer is an error", async () => {
    let n = 0;
    const a = fake({ chat: (b) => (++n && "think" in b ? { status: 400, lines: [{ error: "\"m\" does not support thinking" }] } : { lines: [{ message: { content: "<think>hmm</think>done" } }] }) });
    expect(await ollamaChat("http://x:1", { system: "s", user: "u", model: "m" }, { fetch: a.f })).toBe("done");
    expect(n).toBe(2);
    const b = fake({ chat: () => ({ status: 404, lines: [{ error: "model 'm' not found" }] }) });
    await expect(ollamaChat("http://x:1", { system: "s", user: "u", model: "m" }, { fetch: b.f })).rejects.toThrow(/ollama pull m/);
    const c = fake({ chat: () => ({ lines: [{ message: { content: "" }, done: true }] }) });
    await expect(ollamaChat("http://x:1", { system: "s", user: "u", model: "m" }, { fetch: c.f })).rejects.toThrow(/empty answer/);
    const d = fake({ chat: () => ({ lines: [{ message: { content: "half" } }, { error: "out of memory" }] }) });
    await expect(ollamaChat("http://x:1", { system: "s", user: "u", model: "m" }, { fetch: d.f })).rejects.toThrow(/out of memory/);
  });

  it("loads and unloads", async () => {
    const { f, calls } = fake();
    await ollamaSetLoaded("http://x:1", "m", true, { fetch: f });
    await ollamaSetLoaded("http://x:1", "m", false, { fetch: f });
    expect(calls.map((c) => c.body.keep_alive)).toEqual(["30m", 0]);
  });

  it("context sizes come in few steps, so Ollama rarely reloads", () => {
    expect(contextFor(100, 500)).toBe(8192);
    expect(contextFor(1e6, 500)).toBe(32768);
    expect(contextFor(1e6, 500, 16384)).toBe(16384);
    expect(sameOllamaModel("qwen3", "qwen3:latest")).toBe(true);
    expect(sameOllamaModel("qwen3:4b", "qwen3:8b")).toBe(false);
  });
});

describe("model lists", () => {
  it("keeps chat models and drops the rest", () => {
    for (const ok of ["gpt-4o", "claude-opus-5-5", "gemini-3-flash", "meta-llama/Llama-3.3-70B", "qwen3:8b", "openai/gpt-oss-120b:free"]) expect(isChatModel(ok), ok).toBe(true);
    for (const no of ["text-embedding-3-large", "whisper-1", "tts-1-hd", "dall-e-3", "omni-moderation-latest", "gpt-4o-realtime", "gpt-image-1", "imagen-4", "gpt-4o-transcribe", "cohere/rerank-v3"]) expect(isChatModel(no), no).toBe(false);
  });
  it("reads every vendor's shape; suggestions lead", () => {
    expect(parseModelList({ data: [{ id: "a" }, { id: "b", display_name: "Bee" }] })).toEqual([{ id: "a" }, { id: "b", label: "Bee" }]);
    expect(parseModelList({ models: [{ name: "models/g", supportedGenerationMethods: ["generateContent"] }, { name: "models/e", supportedGenerationMethods: ["embedContent"] }] })).toEqual([{ id: "g" }]);
    expect(parseModelList([{ id: "x" }])).toEqual([{ id: "x" }]);
    expect(parseModelList(null)).toEqual([]);
    expect(rankModels([{ id: "c" }, { id: "a" }, { id: "b" }, { id: "a" }], ["b", "gone"]).map((m) => m.id)).toEqual(["b", "a", "c"]);
  });
});
