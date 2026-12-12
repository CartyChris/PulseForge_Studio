/**
 * Ollama and LM Studio from the *hosted* app. The hosted server can't see your computer, but this
 * page can: it asks the model server directly. Nothing is probed until you connect one (a browser
 * may ask permission to reach your local network), and the address is kept in this browser only.
 */
import type { ChatRequest } from "../../server/providers";
import { ollamaBase, ollamaChat, ollamaModels, ollamaSetLoaded } from "../../server/ollama";
import { parseModelList, rankModels, type ModelInfo } from "../../server/models";

export type LocalServerId = "ollama" | "lmstudio";
export const isLocalServer = (id: string): id is LocalServerId => id === "ollama" || id === "lmstudio";
const KEY = "pf_local_servers";
const DEFAULTS: Record<LocalServerId, string> = { ollama: "http://localhost:11434", lmstudio: "http://localhost:1234" };

const read = (): Partial<Record<LocalServerId, string>> => { try { return JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {}; } catch { return {}; } };
export const localServerUrl = (id: LocalServerId): string => ollamaBase(read()[id], DEFAULTS[id]);
export const localServerOn = (id: LocalServerId): boolean => !!read()[id];
export function setLocalServer(id: LocalServerId, url: string | null): void {
  const all = read();
  if (url === null) delete all[id]; else all[id] = ollamaBase(url, DEFAULTS[id]);
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* lasts this visit */ }
}

/** Which part of the network an address is on — Chrome wants to be told before it lets a page in. */
export function addressSpace(url: string): "loopback" | "local" | undefined {
  let h = "";
  try { h = new URL(url).hostname.replace(/^\[|\]$/g, ""); } catch { return undefined; }
  if (h === "localhost" || h.endsWith(".localhost") || h === "::1" || /^127\./.test(h)) return "loopback";
  if (h.endsWith(".local") || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h)) return "local";
  return undefined;
}
const lanFetch: typeof fetch = (input, init) => {
  const space = addressSpace(String(input));
  return fetch(input, space ? ({ ...init, targetAddressSpace: space } as RequestInit) : init);
};

/** A failed cross-origin fetch only says "failed": explain what usually causes it, and the fix. */
export function explainLocalFailure(e: unknown, id: LocalServerId, url: string, page: { protocol: string; origin: string } = location): string {
  const name = id === "ollama" ? "Ollama" : "LM Studio";
  const msg = String(e instanceof Error ? e.message : e);
  if (!/failed to fetch|load failed|networkerror|timeout|timed out|aborted/i.test(msg)) return msg;
  if (page.protocol === "https:" && url.startsWith("http:") && addressSpace(url) !== "loopback")
    return `This browser won't open a plain http address from a secure page. Use an https address for ${name} (for example one from Tailscale Serve).`;
  return id === "ollama"
    ? `Couldn't reach Ollama at ${url}. Check that it's running, and that it allows this site: run  launchctl setenv OLLAMA_ORIGINS "${page.origin}"  in Terminal, then quit and reopen Ollama.`
    : `Couldn't reach LM Studio at ${url}. In LM Studio → Developer, start the server and turn on “Enable CORS”.`;
}

export async function localServerModels(id: LocalServerId): Promise<ModelInfo[]> {
  const url = localServerUrl(id);
  try {
    if (id === "ollama") return await ollamaModels(url, { fetch: lanFetch, timeoutMs: 6000 });
    const res = await lanFetch(`${url}/v1/models`, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error(`LM Studio ${res.status}`);
    return rankModels(parseModelList(await res.json()));
  } catch (e) { throw new Error(explainLocalFailure(e, id, url)); }
}

export async function localServerChat(id: LocalServerId, req: ChatRequest): Promise<string> {
  const url = localServerUrl(id);
  try {
    if (id === "ollama") return await ollamaChat(url, req, { fetch: lanFetch });
    const res = await lanFetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: req.model || "local-model", max_tokens: req.maxTokens ?? 4096, messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }] }),
      signal: req.signal,
    });
    if (!res.ok) throw new Error(`LM Studio ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const d = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const text = d.choices?.[0]?.message?.content ?? "";
    if (!text.trim()) throw new Error("LM Studio returned an empty answer. Try again, or pick another model.");
    return text;
  } catch (e) { throw new Error(explainLocalFailure(e, id, url)); }
}

export async function localServerLoad(model: string, loaded: boolean): Promise<void> {
  const url = localServerUrl("ollama");
  try { await ollamaSetLoaded(url, model, loaded, { fetch: lanFetch }); }
  catch (e) { throw new Error(explainLocalFailure(e, "ollama", url)); }
}
