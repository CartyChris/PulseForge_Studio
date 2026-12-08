import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

type Call = { input: string; opts: Record<string, unknown> };
let calls: Call[] = [];
let replies: string[] = [];

beforeEach(() => {
  calls = []; replies = [];
  const sample = async (input: string, opts: Record<string, unknown>) => {
    calls.push({ input, opts });
    const text = replies.shift() ?? "ok";
    return { text, truncated: false, modelApplied: opts.model as string, modelTierApplied: opts.modelTier as string };
  };
  (globalThis as unknown as { claude: unknown }).claude = { use: async (n: string) => (n === "sample" ? sample : null) };
});
afterEach(() => { delete (globalThis as unknown as { claude?: unknown }).claude; });

describe("Claude artifact host", () => {
  it("detects the host only when window.claude exists (negative control)", async () => {
    const { isClaudeArtifactHost } = await import("./claude-host");
    expect(isClaudeArtifactHost()).toBe(true);
    delete (globalThis as unknown as { claude?: unknown }).claude;
    expect(isClaudeArtifactHost()).toBe(false);
  });

  it("plans a beat on the chosen model with the server's system prompt, and validates the spec", async () => {
    const { artifactCall, useClaudeHost } = await import("./claude-host");
    useClaudeHost.getState().setModel("claude-opus-5-5");
    replies.push('Here you go:\n```json\n{"title":"Night Ride","genre":"trap","bpm":140}\n```');
    const r = await artifactCall<{ spec: { title: string; genre: string; bpm: number } }>("/ai/produce/plan", { providerId: "claude-sub", prompt: "dark trap", catalog: "" });
    expect(r.spec.title).toBe("Night Ride");
    expect(r.spec.bpm).toBe(140);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.opts.model).toBe("claude-opus-5-5");
    expect(calls[0]!.opts.modelTier).toBe("complex");
    expect(calls[0]!.opts.cache).toBe(false);
    expect(calls[0]!.input).toContain("Make this beat: dark trap");
    expect(useClaudeHost.getState().lastApplied).toBe("claude-opus-5-5");
  });

  it("an explicit model in the request wins over the saved choice; unknown ids fall back to it", async () => {
    const { artifactCall, useClaudeHost } = await import("./claude-host");
    useClaudeHost.getState().setModel("claude-sonnet-5-5");
    replies.push("lyrics one", "lyrics two");
    await artifactCall("/ai/generate-lyrics", { providerId: "claude-sub", prompt: "a verse", model: "claude-fable-5-2" });
    await artifactCall("/ai/generate-lyrics", { providerId: "claude-sub", prompt: "a verse", model: "gpt-9" });
    expect(calls.map((c) => c.opts.model)).toEqual(["claude-fable-5-2", "claude-sonnet-5-5"]);
  });

  it("invalid JSON gets exactly one repair retry, then succeeds", async () => {
    const { artifactCall } = await import("./claude-host");
    replies.push("sorry, no json here", '{"title":"Fixed","genre":"lofi"}');
    const r = await artifactCall<{ spec: { title: string } }>("/ai/produce/plan", { providerId: "claude-sub", prompt: "chill" });
    expect(r.spec.title).toBe("Fixed");
    expect(calls).toHaveLength(2);
    expect(calls[1]!.input).toContain("Your previous response was invalid");
  });

  it("server-only features fail with a clear message, without calling Claude", async () => {
    const { artifactCall } = await import("./claude-host");
    await expect(artifactCall("/ai/generate-sound", { providerId: "x", prompt: "boom" })).rejects.toThrow(/needs the PulseForge server/);
    expect(calls).toHaveLength(0);
  });

  it("maps platform errors to plain copy", async () => {
    (globalThis as unknown as { claude: unknown }).claude = { use: async () => async () => { throw { code: "rate_limited", message: "x" }; } };
    vi.resetModules(); // the sample function is memoized per page load; start a fresh "page"
    const mod = await import("./claude-host");
    await expect(mod.claudeChat({ system: "s", user: "u" })).rejects.toThrow(/usage limit reached/);
    expect(mod.useClaudeHost.getState().status).toBe("error");
  });

  it("provider list exposes only the subscription brain with all four models", async () => {
    const { artifactCall, CLAUDE_MODELS } = await import("./claude-host");
    const r = await artifactCall<{ providers: Array<{ id: string; configured: boolean; models: string[] }> }>("/providers");
    expect(r.providers.map((p) => p.id)).toEqual(["claude-sub"]);
    expect(r.providers[0]!.configured).toBe(true);
    expect(r.providers[0]!.models).toEqual(CLAUDE_MODELS.map((m) => m.id));
    expect(CLAUDE_MODELS.map((m) => m.id)).toEqual(["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"]);
  });
});
