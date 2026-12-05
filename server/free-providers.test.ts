import { describe, it, expect, beforeEach } from "vitest";
import { freeChat, resetFreeCoolDown, FREE_CHAIN, PROVIDERS, type AIProviderAdapter } from "./providers";

function fake(id: string, behave: () => string | Promise<string>, calls: string[]): AIProviderAdapter {
  return {
    id, name: id, kind: "text", needsKey: false, configFields: [], capabilities: [], configured: () => true,
    testConnection: async () => ({ ok: true, message: "" }),
    chat: async () => { calls.push(id); return behave(); },
  };
}
const req = { system: "s", user: "u" };

describe("Free AI (auto) fallback chain", () => {
  beforeEach(() => resetFreeCoolDown());

  it("falls through a refusal AND a 200-with-empty-body to the next provider", async () => {
    const calls: string[] = [];
    const chain = [
      fake("a", () => { throw new Error("429 Too Many Requests"); }, calls),
      fake("b", () => "   ", calls), // silent-success failure: must not be returned as an answer
      fake("c", () => "a real answer", calls),
    ];
    const r = await freeChat(req, chain);
    expect(r).toEqual({ text: "a real answer", via: "c" });
    expect(calls).toEqual(["a", "b", "c"]);
  });

  it("negative control: a working first provider is used alone", async () => {
    const calls: string[] = [];
    const chain = [fake("a", () => "hi", calls), fake("b", () => "never", calls)];
    expect((await freeChat(req, chain)).via).toBe("a");
    expect(calls).toEqual(["a"]);
  });

  it("skips providers that just failed (cool-down), and retries them once it expires", async () => {
    let t = 0;
    const now = () => t;
    const calls: string[] = [];
    const chain = [fake("a", () => { throw new Error("401"); }, calls), fake("b", () => "ok", calls)];
    await freeChat(req, chain, now);
    calls.length = 0;
    await freeChat(req, chain, now);
    expect(calls).toEqual(["b"]); // "a" is cooling down
    t = 10 * 60_000;
    calls.length = 0;
    await freeChat(req, chain, now);
    expect(calls).toEqual(["a", "b"]);
  });

  it("all refusing → one clear error naming each provider", async () => {
    const chain = [fake("a", () => { throw new Error("401"); }, []), fake("b", () => "", [])];
    await expect(freeChat(req, chain)).rejects.toThrow(/a: Error: 401 · b: empty answer/);
  });

  it("the registry exposes 4 keyless providers + auto, and free-signup providers carry a signup link", () => {
    expect(FREE_CHAIN.map((p) => p.id)).toEqual(["kilo", "pollinations", "llm7", "ovh"]);
    for (const p of FREE_CHAIN) { expect(p.needsKey).toBe(false); expect(p.configured()).toBe(true); expect(p.tier).toBe("keyless"); }
    const freeKey = PROVIDERS.filter((p) => p.tier === "free-key");
    expect(freeKey.map((p) => p.id).sort()).toEqual(["cerebras", "gemini", "groq", "huggingface", "mistral", "nvidia", "openrouter", "sambanova"]);
    for (const p of freeKey) expect(p.signupUrl).toMatch(/^https:\/\//);
    expect(PROVIDERS.find((p) => p.id === "free-ai")?.configured()).toBe(true);
  });
});
