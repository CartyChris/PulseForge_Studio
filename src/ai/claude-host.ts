/**
 * Claude Artifact host: when PulseForge runs as a Claude artifact, `window.claude` exists before
 * any page script, there is no PulseForge server, and the page may not fetch other hosts.
 * This module stands in for the server's AI routes: the same system prompts, the same
 * JSON-repair helper and the same validators, with Claude (the viewer's own subscription,
 * via the artifact `sample` capability) as the only provider. Nothing else changes in the app.
 */
import { create } from "zustand";
import type { ProviderInfo } from "../api";
import type { ChatRequest } from "../../server/providers";
import { runAiRoute } from "./ai-routes";

export const CLAUDE_SUB_ID = "claude-sub";

export interface ClaudeModel { id: string; label: string; tier: "quick" | "default" | "complex"; blurb: string }
/** Newest first. Fable 5.2 is listed last because on some plans it draws on usage credits. */
export const CLAUDE_MODELS: ClaudeModel[] = [
  { id: "claude-opus-5-5", label: "Opus 5.5", tier: "complex", blurb: "Best arrangements and mix reasoning; slower" },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5", tier: "default", blurb: "Balanced: fast and musical (recommended)" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5", tier: "quick", blurb: "Fastest; good for quick beats and edits" },
  { id: "claude-fable-5-2", label: "Fable 5.2", tier: "complex", blurb: "Most capable; may use usage credits on your plan" },
];
const DEFAULT_MODEL = "claude-sonnet-5-5";
const MODEL_KEY = "pf.claudeModel";

type Sample = ((input: string, opts?: Record<string, unknown>) => Promise<{ text: string; truncated: boolean; modelApplied?: string; modelTierApplied?: string }>) & { limits?: () => Promise<unknown> };
type Downloads = { save(file: { filename: string; data: Blob | string }): Promise<unknown> };
type ClaudeGlobal = { use(name: string): Promise<unknown> };

const g = () => (globalThis as unknown as { claude?: ClaudeGlobal }).claude;

/** True when running inside a Claude artifact viewer (window.claude is injected before page scripts). */
export function isClaudeArtifactHost(): boolean {
  return typeof g()?.use === "function";
}

let samplePromise: Promise<Sample | null> | null = null;
export function getSample(): Promise<Sample | null> {
  samplePromise ??= (g()?.use("sample") as Promise<Sample | null> | undefined)?.catch(() => null) ?? Promise.resolve(null);
  return samplePromise;
}
let downloadsPromise: Promise<Downloads | null> | null = null;
export function getDownloads(): Promise<Downloads | null> {
  downloadsPromise ??= (g()?.use("downloads") as Promise<Downloads | null> | undefined)?.catch(() => null) ?? Promise.resolve(null);
  return downloadsPromise;
}

const readModel = (): string => {
  try { return localStorage.getItem(MODEL_KEY) || DEFAULT_MODEL; } catch { return DEFAULT_MODEL; }
};

interface ClaudeHostState {
  model: string;
  /** what actually answered last time (the platform falls back to a tier if a model is unavailable) */
  lastApplied: string | null;
  lastMs: number | null;
  calls: number;
  status: "idle" | "thinking" | "error";
  error: string | null;
  setModel(id: string): void;
}
export const useClaudeHost = create<ClaudeHostState>((set) => ({
  model: readModel(),
  lastApplied: null,
  lastMs: null,
  calls: 0,
  status: "idle",
  error: null,
  setModel(id) {
    try { localStorage.setItem(MODEL_KEY, id); } catch { /* storage may be blocked; choice lasts this visit */ }
    set({ model: id });
  },
}));

const ERR_COPY: Record<string, string> = {
  not_granted: "Claude access was declined for this artifact. Allow it from the prompt to use AI.",
  sampling_disabled: "Claude isn't available for this account here.",
  rate_limited: "Claude usage limit reached for now. Try again later or pick a lighter model (Haiku).",
  session_expired: "Your Claude session expired. Sign in again.",
  refused: "Claude declined that request. Try rewording it.",
  empty_completion: "Claude returned nothing. Try a shorter request.",
  prompt_too_large: "That request was too large. Try a shorter prompt.",
};

/** One Claude call on the viewer's subscription. Memoryless: the system prompt rides in the input. */
export async function claudeChat(req: Pick<ChatRequest, "system" | "user" | "model">): Promise<string> {
  const sample = await getSample();
  if (!sample) throw new Error("Claude isn't reachable from this view");
  const st = useClaudeHost.getState();
  const id = req.model && CLAUDE_MODELS.some((m) => m.id === req.model) ? req.model : st.model;
  const tier = CLAUDE_MODELS.find((m) => m.id === id)?.tier ?? "default";
  const t0 = performance.now();
  useClaudeHost.setState({ status: "thinking", error: null });
  try {
    const input = `${req.system}\n\n---\n\n${req.user}`;
    const r = await sample(input, { model: id, modelTier: tier, cache: false });
    useClaudeHost.setState((s) => ({ status: "idle", lastApplied: r.modelApplied ?? `${r.modelTierApplied ?? tier} tier`, lastMs: Math.round(performance.now() - t0), calls: s.calls + 1 }));
    return r.text;
  } catch (e) {
    const code = (e as { code?: string }).code ?? "upstream_error";
    const msg = ERR_COPY[code] ?? `Claude call failed (${code})`;
    useClaudeHost.setState({ status: "error", error: msg });
    throw new Error(msg);
  }
}

export function claudeProviderInfo(): ProviderInfo {
  return {
    id: CLAUDE_SUB_ID,
    name: "Claude (your subscription)",
    kind: "text",
    capabilities: ["text", "composition", "edit-plan", "producer"],
    configured: true,
    hasKey: true,
    needsKey: false,
    tier: "paid",
    hint: "Runs on your Claude plan's usage through this artifact. No API key.",
    models: CLAUDE_MODELS.map((m) => m.id),
    configFields: ["model"],
    config: { model: useClaudeHost.getState().model },
  };
}

type Body = Record<string, unknown>;
const s = (v: unknown, max = 60000) => (typeof v === "string" ? v.slice(0, max) : "");

/** Stand-in for `fetch('/api' + path)` inside the artifact. Throws a clear error for server-only features. */
export async function artifactCall<T>(path: string, body?: unknown): Promise<T> {
  const b = (body ?? {}) as Body;
  const out = await (async (): Promise<unknown> => {
    switch (path) {
      case "/health": return { ok: true, mode: "artifact", version: "artifact" };
      case "/providers": return { providers: [claudeProviderInfo()] };
      case "/providers/test": {
        const text = await claudeChat({ system: "Reply with exactly: ok", user: "ping", model: "claude-haiku-5-5" });
        return { ok: /ok/i.test(text), message: `Claude answered (${useClaudeHost.getState().lastApplied ?? "?"})`, models: CLAUDE_MODELS.map((m) => m.id) };
      }
      case "/providers/config": {
        const m = s((b.config as Body | undefined)?.model, 80);
        if (m) useClaudeHost.getState().setModel(m);
        return { ok: true };
      }
      case "/providers/secret": return { ok: true };
      case "/connections": return { serverless: true, clis: [], local: [], envKeys: [], importedFromShell: [] };
      case "/connections/rescan": return { ok: true };
      case "/jobs": return { jobs: [] };
      case `/providers/${CLAUDE_SUB_ID}/models`: return { models: CLAUDE_MODELS.map((m) => ({ id: m.id, label: m.label })), source: "live" };
      default: {
        const r = await runAiRoute(path, b, claudeChat);
        if (r !== undefined) return r;
        throw new Error("This feature needs the PulseForge server (AI audio generation, stem separation, sample-pack downloads). Use it at pulseforge-studio-app.vercel.app; everything else works here.");
      }
    }
  })();
  return out as T;
}
