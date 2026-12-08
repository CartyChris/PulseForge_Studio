/**
 * Claude Artifact host: when PulseForge runs as a Claude artifact, `window.claude` exists before
 * any page script, there is no PulseForge server, and the page may not fetch other hosts.
 * This module stands in for the server's AI routes: the same system prompts, the same
 * JSON-repair helper and the same validators, with Claude (the viewer's own subscription,
 * via the artifact `sample` capability) as the only provider. Nothing else changes in the app.
 */
import { create } from "zustand";
import type { ProviderInfo } from "../api";
import { chatWithJsonRetry } from "../../server/ai-json";
import type { AIProviderAdapter, ChatRequest } from "../../server/providers";
import { COMPOSITION_SYSTEM, EDIT_PLAN_SYSTEM, LYRICS_SYSTEM, MIX_SYSTEM, ANALYZE_SYSTEM } from "../../server/prompts";
import { PRODUCER_PLAN_SYSTEM, PRODUCER_REVISE_SYSTEM, PRODUCER_CRITIQUE_SYSTEM } from "../../server/producer-prompts";
import { validateProductionSpec } from "../../shared/producer";
import { validateProduceRevise, validateProduceCritique } from "../../shared/producer-ai";
import { validateComposition } from "../../shared/composition";
import { validateEditPlan } from "../../shared/commands";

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

const adapter: AIProviderAdapter = {
  id: CLAUDE_SUB_ID,
  name: "Claude (your subscription)",
  kind: "text",
  capabilities: ["text"],
  async chat(req: ChatRequest) { return claudeChat(req); },
} as unknown as AIProviderAdapter;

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
const modelOf = (b: Body) => s(b.model, 80) || undefined;

/** Stand-in for `fetch('/api' + path)` inside the artifact. Throws a clear error for server-only features. */
export async function artifactCall<T>(path: string, body?: unknown): Promise<T> {
  const b = (body ?? {}) as Body;
  const json = async <V>(system: string, user: string, validate: (raw: unknown) => V, maxTokens?: number) =>
    chatWithJsonRetry(adapter, system, user, modelOf(b), validate, { maxTokens });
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
      case "/ai/produce/plan": {
        const user = [
          s(b.catalog, 24000) && `Sound catalog (use only these ids):\n${s(b.catalog, 24000)}`,
          s(b.context, 20000) && `Current project context:\n${s(b.context, 20000)}`,
          `Make this beat: ${s(b.prompt, 4000)}`,
        ].filter(Boolean).join("\n\n");
        return { spec: await json(PRODUCER_PLAN_SYSTEM, user, validateProductionSpec, 4000) };
      }
      case "/ai/produce/revise": {
        const user = [
          `Current production spec:\n${JSON.stringify(b.spec ?? {}).slice(0, 12000)}`,
          s(b.projectSummary) && `Live project summary (ids are real):\n${s(b.projectSummary)}`,
          s(b.catalog, 24000) && `Sound catalog:\n${s(b.catalog, 24000)}`,
          `Change request: ${s(b.prompt, 4000)}`,
        ].filter(Boolean).join("\n\n");
        return { result: await json(PRODUCER_REVISE_SYSTEM, user, validateProduceRevise, 6000) };
      }
      case "/ai/produce/critique": {
        const user = [
          `User's goal: ${s(b.goal, 4000) || "(not stated)"}`,
          `Production spec:\n${JSON.stringify(b.spec ?? {}).slice(0, 8000)}`,
          `Render measurements:\n${s(b.metrics, 8000)}`,
          s(b.projectSummary) && `Project summary (ids are real):\n${s(b.projectSummary)}`,
        ].filter(Boolean).join("\n\n");
        return { critique: await json(PRODUCER_CRITIQUE_SYSTEM, user, validateProduceCritique, 2500) };
      }
      case "/ai/compose": {
        const ctx = s(b.context, 20000);
        return { composition: await json(COMPOSITION_SYSTEM, `${ctx ? `Current project context:\n${ctx}\n\n` : ""}Request: ${s(b.prompt, 8000)}`, validateComposition) };
      }
      case "/ai/edit-plan":
        return { plan: await json(EDIT_PLAN_SYSTEM, `Project summary (ids are real — only use these):\n${s(b.projectSummary)}\n\nUser request: ${s(b.prompt, 8000)}`, validateEditPlan) };
      case "/ai/generate-lyrics":
      case "/ai/suggest-mix":
      case "/ai/analyze-project": {
        const system = path.endsWith("lyrics") ? LYRICS_SYSTEM : path.endsWith("mix") ? MIX_SYSTEM : ANALYZE_SYSTEM;
        const ctx = s(b.context);
        return { text: await claudeChat({ system, user: ctx ? `${ctx}\n\n${s(b.prompt, 20000)}` : s(b.prompt, 20000), model: modelOf(b) }) };
      }
      case "/ai/analyze-audio": {
        const f = s(b.features, 20000);
        const user = `${f ? `Locally computed audio features:\n${f}\n\n` : ""}${s(b.prompt, 4000) || "Analyze this audio for a music producer."}\n(Analysis is based on the computed features above; raw audio was not sent.)`;
        return { text: await claudeChat({ system: ANALYZE_SYSTEM, user, model: modelOf(b) }), audioWasSent: false };
      }
      default:
        throw new Error("This feature needs the PulseForge server (AI audio generation, stem separation, sample-pack downloads). Use it at pulseforge-studio-app.vercel.app; everything else works here.");
    }
  })();
  return out as T;
}
