/**
 * The server's AI routes, run in the page. The same system prompts, JSON repair and validators as
 * server/routes.ts and server/producer-routes.ts, given any `chat` function. Used where there is no
 * server to ask: a Claude artifact, a model running on this device, or the hosted app talking to
 * the Ollama on your own computer.
 */
import { chatWithJsonRetry } from "../../server/ai-json";
import type { AIProviderAdapter, ChatRequest } from "../../server/providers";
import { COMPOSITION_SYSTEM, EDIT_PLAN_SYSTEM, LYRICS_SYSTEM, MIX_SYSTEM, ANALYZE_SYSTEM } from "../../server/prompts";
import { PRODUCER_PLAN_SYSTEM, PRODUCER_REVISE_SYSTEM, PRODUCER_CRITIQUE_SYSTEM } from "../../server/producer-prompts";
import { validateProductionSpec } from "../../shared/producer";
import { validateProduceRevise, validateProduceCritique } from "../../shared/producer-ai";
import { validateComposition } from "../../shared/composition";
import { validateEditPlan } from "../../shared/commands";

export type PageChat = (req: ChatRequest) => Promise<string>;
type Body = Record<string, unknown>;
const s = (v: unknown, max = 60000) => (typeof v === "string" ? v.slice(0, max) : "");

/** Run one AI route with `chat`. `undefined` when the route isn't a text-AI one. */
export async function runAiRoute(path: string, body: unknown, chat: PageChat): Promise<unknown> {
  const b = (body ?? {}) as Body;
  const model = s(b.model, 120) || undefined;
  const adapter = { id: "page", name: "AI", kind: "text", capabilities: [], chat } as unknown as AIProviderAdapter;
  const json = <V>(system: string, user: string, validate: (raw: unknown) => V, maxTokens?: number) =>
    chatWithJsonRetry(adapter, system, user, model, validate, { maxTokens });
  switch (path) {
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
      return { text: await chat({ system, user: ctx ? `${ctx}\n\n${s(b.prompt, 20000)}` : s(b.prompt, 20000), model }) };
    }
    case "/ai/analyze-audio": {
      const f = s(b.features, 20000);
      const user = `${f ? `Locally computed audio features:\n${f}\n\n` : ""}${s(b.prompt, 4000) || "Analyze this audio for a music producer."}\n(Analysis is based on the computed features above; raw audio was not sent.)`;
      return { text: await chat({ system: ANALYZE_SYSTEM, user, model }), audioWasSent: false };
    }
    default:
      return undefined;
  }
}
