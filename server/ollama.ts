/**
 * Ollama, through its own API rather than the OpenAI-compatible one. Three things only the native
 * API can do, each of which used to make local models feel broken here:
 *   • num_ctx — Ollama silently cuts a prompt to its default window; a beat plan carries the sound
 *     catalogue, so the model often never saw the actual request.
 *   • /api/tags and /api/ps — which models are installed, how big, and which are in memory now.
 *   • load / unload on demand.
 * This file has no Node-only imports, so the hosted app also runs it in the browser to reach the
 * Ollama on your own computer (the server can't).
 */
import type { ModelInfo } from "./models";

export interface OllamaChat {
  system: string;
  user: string;
  model?: string;
  maxTokens?: number;
  json?: boolean;
  jsonSchema?: object;
  signal?: AbortSignal;
}
export interface OllamaOpts { fetch?: typeof fetch; timeoutMs?: number; headers?: Record<string, string> }

export const OLLAMA_DEFAULT = "http://127.0.0.1:11434";

/** "http://host:11434/v1/" (or no scheme at all) → "http://host:11434" */
export function ollamaBase(url: string | undefined, fallback = OLLAMA_DEFAULT): string {
  let u = (url ?? "").trim();
  if (!u) return fallback;
  if (!/^https?:\/\//i.test(u)) u = `http://${u}`;
  return u.replace(/\/+$/, "").replace(/\/(v1|api)$/i, "");
}

const j = async (res: Response): Promise<any> => {
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 400);
    let msg = text;
    try { msg = (JSON.parse(text) as { error?: string }).error ?? text; } catch { /* plain text */ }
    throw new Error(`Ollama ${res.status}: ${msg || res.statusText}`);
  }
  return res.json();
};

/** Installed chat models: the ones in memory first, then most recently used/pulled. */
export async function ollamaModels(base: string, o: OllamaOpts = {}): Promise<ModelInfo[]> {
  const f = o.fetch ?? fetch;
  const t = o.timeoutMs ?? 4000;
  const get = (p: string) => f(`${base}${p}`, { headers: o.headers, signal: AbortSignal.timeout(t) }).then(j);
  const [tags, ps] = await Promise.all([get("/api/tags"), get("/api/ps").catch(() => ({ models: [] }))]);
  const loaded = new Set<string>(((ps?.models ?? []) as any[]).map((m) => String(m?.name ?? m?.model ?? "")));
  const list = ((tags?.models ?? []) as any[])
    .map((m) => ({ id: String(m?.name ?? m?.model ?? ""), at: Date.parse(m?.modified_at ?? "") || 0, m }))
    .filter((x) => x.id && !/embed|bge-|minilm/i.test(x.id) && !/bert/i.test(String(x.m?.details?.family ?? "")));
  list.sort((a, b) => Number(loaded.has(b.id)) - Number(loaded.has(a.id)) || b.at - a.at || a.id.localeCompare(b.id));
  return list.map(({ id, m }) => ({
    id,
    ...(m?.size > 0 ? { sizeBytes: Number(m.size) } : {}),
    ...(m?.details?.parameter_size ? { params: String(m.details.parameter_size) } : {}),
    ...(m?.details?.quantization_level ? { quant: String(m.details.quantization_level) } : {}),
    ...(loaded.has(id) ? { loaded: true } : {}),
  }));
}

/** "qwen3" matches "qwen3:latest" — what Ollama itself accepts. */
export const sameOllamaModel = (a: string, b: string): boolean => a === b || `${a}:latest` === b || a === `${b}:latest`;

/**
 * The window a request needs, in steps: every different num_ctx makes Ollama reload the model, so
 * there are only three sizes. ~3.2 characters a token is on the safe side for English + JSON.
 */
export function contextFor(chars: number, maxTokens: number, cap = 32768): number {
  const need = Math.ceil(chars / 3.2) + maxTokens + 256;
  for (const step of [8192, 16384, 32768]) if (need <= step) return Math.min(step, cap);
  return cap;
}

/**
 * With nothing chosen: what's already in memory, else the newest model of a comfortable size. A
 * 35B model must never be started just because it was the last one pulled — that can freeze a
 * laptop — so those only run when picked by name.
 */
const COMFORTABLE = 10e9;
export function defaultOllamaModel(list: ModelInfo[]): string | undefined {
  const size = (m: ModelInfo) => m.sizeBytes ?? 0;
  return (list.find((m) => m.loaded) ?? list.find((m) => size(m) <= COMFORTABLE) ?? [...list].sort((a, b) => size(a) - size(b))[0])?.id;
}
export async function resolveOllamaModel(base: string, wanted: string | undefined, o: OllamaOpts = {}): Promise<string> {
  if (wanted) return wanted;
  const id = defaultOllamaModel(await ollamaModels(base, o));
  if (!id) throw new Error("Ollama is running but has no models yet. Pull one first, e.g. `ollama pull qwen3:4b`.");
  return id;
}

export async function ollamaChat(base: string, req: OllamaChat, o: OllamaOpts = {}): Promise<string> {
  const f = o.fetch ?? fetch;
  const model = await resolveOllamaModel(base, req.model, o);
  const maxTokens = req.maxTokens ?? 4096;
  const ask = async (think: boolean | undefined) => {
    const timeout = AbortSignal.timeout(o.timeoutMs ?? 15 * 60_000); // a big model on a laptop is slow, not stuck
    const res = await f(`${base}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json", ...o.headers },
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
        // streamed, because a silent connection is cut by Node after five minutes
        stream: true,
        keep_alive: "15m",
        ...(think === undefined ? {} : { think }),
        ...(req.jsonSchema ? { format: req.jsonSchema } : req.json ? { format: "json" } : {}),
        options: { num_ctx: contextFor(req.system.length + req.user.length, maxTokens), num_predict: maxTokens },
      }),
      signal: req.signal ? AbortSignal.any([req.signal, timeout]) : timeout,
    });
    if (!res.ok) await j(res);
    return readStream(res);
  };
  let text: string;
  try { text = await ask(false); } // no hidden thinking: it is slow and the plan is checked anyway
  catch (e) {
    const msg = String(e);
    if (/think/i.test(msg)) text = await ask(undefined);
    else if (/not found/i.test(msg)) throw new Error(`The model “${model}” isn't installed in Ollama. Pick another model, or run \`ollama pull ${model}\`.`);
    else throw e;
  }
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  if (!text) throw new Error(`${model} returned an empty answer. Try again, or pick a larger model.`);
  return text;
}

/** NDJSON chat stream → the whole answer. */
async function readStream(res: Response): Promise<string> {
  const body = res.body;
  if (!body) return String(JSON.parse(await res.text())?.message?.content ?? "");
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "", out = "";
  const line = (s: string) => {
    if (!s.trim()) return;
    const d = JSON.parse(s) as { error?: string; message?: { content?: string } };
    if (d.error) throw new Error(`Ollama: ${d.error}`);
    out += d.message?.content ?? "";
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) { line(buf.slice(0, nl)); buf = buf.slice(nl + 1); }
  }
  line(buf + dec.decode());
  return out;
}

/** Put a model in memory now (so the first beat doesn't wait), or take it out again. */
export async function ollamaSetLoaded(base: string, model: string, loaded: boolean, o: OllamaOpts = {}): Promise<void> {
  const f = o.fetch ?? fetch;
  await f(`${base}/api/generate`, {
    method: "POST",
    headers: { "content-type": "application/json", ...o.headers },
    body: JSON.stringify({ model, stream: false, keep_alive: loaded ? "30m" : 0 }),
    signal: AbortSignal.timeout(o.timeoutMs ?? 5 * 60_000),
  }).then(j);
}
