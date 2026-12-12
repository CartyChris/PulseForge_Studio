/**
 * "Which models can I pick?" — one shape for every provider, so any AI control in the app can offer
 * a real list instead of a blank box. Lists are fetched live where the vendor documents an endpoint
 * (or from Ollama's own tags), filtered to models that can actually chat, and fall back to the
 * adapter's curated suggestions when the list can't be reached.
 */
export interface ModelInfo {
  id: string;
  /** friendlier name, when the vendor gives one */
  label?: string;
  sizeBytes?: number;
  /** "8.0B" */
  params?: string;
  /** "Q4_K_M" */
  quant?: string;
  /** already in memory (Ollama) — answers without a load delay */
  loaded?: boolean;
}
export interface ModelList { models: ModelInfo[]; source: "live" | "suggested"; message?: string }

/** Ids that are never a chat model: embeddings, speech, pictures, moderation, rerankers. */
const NOT_CHAT = /(^|[-_/:.])(embed(ding)?s?|bge|minilm|e5|gte|whisper|tts|dall-e|moderation|transcribe|realtime|rerank(er)?|sora|veo|imagen|aqa|image|images|audio|guard|ocr|clip)([-_/:.\d]|$)/i;
export const isChatModel = (id: string): boolean => !NOT_CHAT.test(id);

/** Curated ids first (they are known to work well here), then the rest A→Z; duplicates dropped. */
export function rankModels(live: ModelInfo[], curated: string[] = []): ModelInfo[] {
  const seen = new Set<string>();
  const out: ModelInfo[] = [];
  const push = (m: ModelInfo) => { if (m.id && !seen.has(m.id)) { seen.add(m.id); out.push(m); } };
  for (const id of curated) { const m = live.find((x) => x.id === id); if (m) push(m); }
  for (const m of [...live].filter((x) => isChatModel(x.id)).sort((a, b) => a.id.localeCompare(b.id))) push(m);
  return out.slice(0, 600);
}

/** OpenAI-style `{data:[{id}]}`, Anthropic `{data:[{id,display_name}]}`, Gemini `{models:[{name}]}`. */
export function parseModelList(data: unknown): ModelInfo[] {
  const d = (data ?? {}) as { data?: unknown; models?: unknown };
  const raw = Array.isArray(data) ? data : Array.isArray(d.data) ? d.data : Array.isArray(d.models) ? d.models : [];
  return (raw as Array<Record<string, unknown>>).flatMap((m) => {
    const id = typeof m === "string" ? m : String(m?.id ?? m?.name ?? "").replace(/^models\//, "");
    if (!id) return [];
    const methods = (m as { supportedGenerationMethods?: unknown })?.supportedGenerationMethods;
    if (Array.isArray(methods) && !methods.includes("generateContent")) return [];
    const label = m?.display_name ?? m?.displayName;
    return [{ id, ...(typeof label === "string" && label !== id ? { label } : {}) }];
  });
}
