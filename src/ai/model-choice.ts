/**
 * The model chosen for each AI provider. One small map, kept in this browser and read by the API
 * client on every AI call — so a model picked anywhere is the model used everywhere.
 * No imports on purpose: api.ts depends on this file.
 */
const KEY = "pf_models";
let cache: Record<string, string> | null = null;

export function chosenModels(): Record<string, string> {
  if (cache) return cache;
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    cache = v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string" && !!e[1])) : {};
  } catch { cache = {}; }
  return cache;
}
export const modelFor = (providerId: string): string | undefined => chosenModels()[providerId] || undefined;
/** Empty model = back to the provider's default. */
export function saveModelChoice(providerId: string, model: string): Record<string, string> {
  const next = { ...chosenModels() };
  const m = model.trim().slice(0, 120);
  if (m) next[providerId] = m; else delete next[providerId];
  cache = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* private mode: lasts this visit */ }
  return next;
}
/** An AI request with the chosen model filled in (an explicit model always wins). */
export function withChosenModel<T>(body: T): T {
  const b = body as { providerId?: unknown; model?: unknown } | null;
  if (!b || typeof b !== "object" || typeof b.providerId !== "string" || b.model) return body;
  const model = modelFor(b.providerId);
  return model ? { ...body, model } : body;
}
/** tests */
export function resetModelChoice(): void { cache = null; }
