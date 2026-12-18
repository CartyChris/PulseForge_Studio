/**
 * On-device AI: two brains that run inside the visitor's browser, no server and no key.
 *
 *  • wllama (llama.cpp compiled to WebAssembly, MIT) running either a small Liquid AI model
 *    downloaded once from Hugging Face, or any .gguf file you add yourself (gguf-store.ts). WebGPU
 *    where the browser has it, the CPU otherwise — so it works in Chrome, Edge, Safari (iOS and
 *    the home-screen app too) and Firefox.
 *  • Chrome's built-in Gemini Nano (Prompt API, `LanguageModel`) on desktop Chrome — Chrome
 *    downloads and updates the model itself.
 *
 * Both answer the same short, schema-constrained form (shared/local-plan.ts), which the genre
 * templates then enforce, so a 350M model still produces an on-genre beat.
 *
 * Nothing loads until the person asks: the wllama library (~2 MB) and the model are fetched on
 * the first "Download" tap, so the studio itself pays nothing for this feature.
 */
import { create } from "zustand";
import { engineFiles } from "./wllama-assets";
import { importFile, importLink, isGgufId, listStored, openStored, removeStored, sweepPartial, type StoredModel } from "./gguf-store";
import type { PageChat } from "./ai-routes";
import { LOCAL_PLAN_SCHEMA, localPlanSystem, localPlanUser, parseLocalPlan, planToSpec, type PlanToSpecResult } from "../../shared/local-plan";
import type { GenreId } from "../../shared/producer";

const HF = "https://huggingface.co";

export interface LocalModel {
  id: string;
  name: string;
  /** download size, MB */
  mb: number;
  url: string;
  note: string;
  license: string;
}

/** Liquid AI's LFM family: small, fast on CPU, and good at following a JSON form. */
export const LOCAL_MODELS: LocalModel[] = [
  { id: "lfm2.5-350m", name: "LFM2.5 350M · fast", mb: 229, url: `${HF}/LiquidAI/LFM2.5-350M-GGUF/resolve/main/LFM2.5-350M-Q4_K_M.gguf`, note: "Best for phones: quick to download, plans a beat in a few seconds", license: "LFM Open License" },
  { id: "lfm2.5-1.2b", name: "LFM2.5 1.2B · balanced", mb: 731, url: `${HF}/LiquidAI/LFM2.5-1.2B-Instruct-GGUF/resolve/main/LFM2.5-1.2B-Instruct-Q4_K_M.gguf`, note: "Reads longer requests better; good on laptops and recent phones", license: "LFM Open License" },
  { id: "lfm3-1.7b", name: "LFM3 1.7B · best", mb: 1100, url: `${HF}/LiquidAI/LFM3-1.7B-GGUF/resolve/main/LFM3-1.7B-Q4_K_M.gguf`, note: "Liquid's newest small model: the most musical choices; for computers", license: "LFM Open License" },
];

export const isPhone = () => typeof navigator !== "undefined" && (/iPhone|iPad|iPod|Android/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)); // iPads say they are Macs
export function defaultModelId(): string {
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  if (isPhone() || mem < 4) return "lfm2.5-350m";
  return mem >= 8 ? "lfm3-1.7b" : "lfm2.5-1.2b";
}

// ───────────────────────────── state ─────────────────────────────

export type Phase = "idle" | "checking" | "downloading" | "loading" | "ready" | "error";
export type NanoAvail = "unknown" | "unavailable" | "downloadable" | "downloading" | "available";
export const CTX_SIZES = [2048, 4096, 8192] as const;

interface OnDeviceState {
  /** the model picked: one of LOCAL_MODELS, or "gguf:…" for one of yours */
  modelId: string;
  phase: Phase;
  progress: number;
  /** models already in the browser cache (by id) */
  cached: string[];
  /** your own .gguf models on this device */
  mine: StoredModel[];
  /** a .gguf being copied or downloaded right now */
  importing: { name: string; loaded: number; total: number } | null;
  gpu: boolean;
  /** the model in memory ("" = none) */
  loadedId: string;
  /** context it was loaded with, in tokens */
  loadedCtx: number;
  /** how much of a song the model can keep in mind, in tokens */
  ctx: number;
  cpuOnly: boolean;
  /** the app was closed by the system while this model was loading last time */
  crashed: string;
  err: string;
  nano: NanoAvail;
  nanoWhy: string;
  nanoProgress: number;
  setModel(id: string): void;
  setCtx(n: number): void;
  setCpuOnly(v: boolean): void;
}

const ls = {
  get: (k: string) => { try { return localStorage.getItem(k) ?? ""; } catch { return ""; } },
  set: (k: string, v: string) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* private mode */ } },
};
const saved = ls.get("pf_local_model");
/** Set while a model goes into memory. Still set at the next start = the system closed us mid-load. */
const LOADING_KEY = "pf_local_loading";
const crashed = ls.get(LOADING_KEY);
ls.set(LOADING_KEY, "");
if (typeof addEventListener === "function") addEventListener("pagehide", () => ls.set(LOADING_KEY, "")); // left on purpose, not crashed

export const useOnDevice = create<OnDeviceState>((set) => ({
  modelId: LOCAL_MODELS.some((m) => m.id === saved) || isGgufId(saved) ? saved : (typeof navigator !== "undefined" ? defaultModelId() : "lfm2.5-350m"),
  phase: "idle",
  progress: 0,
  cached: [],
  mine: [],
  importing: null,
  gpu: false,
  loadedId: "",
  loadedCtx: 0,
  ctx: Number(ls.get("pf_local_ctx")) || (isPhone() ? 2048 : 4096),
  cpuOnly: ls.get("pf_local_cpu") === "1",
  crashed,
  err: "",
  nano: "unknown",
  nanoWhy: "",
  nanoProgress: 0,
  setModel(id) { ls.set("pf_local_model", id); set({ modelId: id, err: "" }); },
  setCtx(n) { ls.set("pf_local_ctx", String(n)); set({ ctx: n }); },
  setCpuOnly(v) { ls.set("pf_local_cpu", v ? "1" : ""); set({ cpuOnly: v }); },
}));

/** The picked model, whichever kind it is. */
export function pickedModel(id = useOnDevice.getState().modelId): { id: string; name: string; bytes: number; mine: boolean; here: boolean } | null {
  const s = useOnDevice.getState();
  const m = LOCAL_MODELS.find((x) => x.id === id);
  if (m) return { id, name: m.name.split(" ·")[0]!, bytes: m.mb * 1e6, mine: false, here: s.cached.includes(id) };
  const g = s.mine.find((x) => x.id === id);
  return g ? { id, name: g.name, bytes: g.size, mine: true, here: true } : null;
}

// ───────────────────────────── wllama ─────────────────────────────

interface WllamaLike {
  loadModel(blobs: Blob[], opts: Record<string, unknown>): Promise<void>;
  loadModelFromUrl(url: string, opts: Record<string, unknown>): Promise<void>;
  createChatCompletion(opts: Record<string, unknown>): Promise<{ choices?: Array<{ message?: { content?: string | null } }> }>;
  setCompat(c: unknown): void;
  isSupportWebGPU?(): boolean;
  exit(): Promise<void>;
}
interface WllamaModule { Wllama: new (paths: Record<string, string>, cfg?: Record<string, unknown>) => WllamaLike }

let mod: WllamaModule | null = null;
let live: { w: WllamaLike; id: string; ctx: number } | null = null;
let loading: { id: string; p: Promise<WllamaLike>; cancel: () => void } | null = null;

/**
 * iOS Safari 27 builds a 64-bit WebAssembly.Memory but cannot compile a module that uses one;
 * wllama checks only the constructor, skips its Safari build and hangs. Make the two agree.
 */
export function guardMemory64(G: { WebAssembly?: typeof WebAssembly } = globalThis): boolean {
  const WA = G.WebAssembly;
  if (!WA) return false;
  try {
    if (WA.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, 4, 1]))) return false;
    const M = WA.Memory;
    try { new M({ address: "i64", initial: BigInt(1) } as unknown as WebAssembly.MemoryDescriptor); } catch { return false; }
    const P = function (d: WebAssembly.MemoryDescriptor & { address?: string; index?: string }) {
      if (d && (d.address === "i64" || d.index === "i64")) throw new TypeError("64-bit WebAssembly memory cannot be used in this browser");
      return new M(d);
    } as unknown as typeof WebAssembly.Memory;
    P.prototype = M.prototype;
    (WA as { Memory: typeof WebAssembly.Memory }).Memory = P;
    return true;
  } catch { return false; }
}

async function wllamaModule(): Promise<WllamaModule> {
  if (mod) return mod;
  guardMemory64();
  mod = (await import(/* @vite-ignore */ (await engineFiles()).js)) as WllamaModule;
  return mod;
}

/** GPU everywhere it works, then partly, then CPU; a smaller context last. */
export function loadTries(ctx = 2048, cpuOnly = false): Array<{ gpu: number | null; ctx: number }> {
  const hasGpu = !cpuOnly && typeof navigator !== "undefined" && "gpu" in navigator;
  const small = Math.min(ctx, 2048);
  const gpu = hasGpu ? [{ gpu: null, ctx }, ...(ctx > small ? [{ gpu: null, ctx: small }] : []), { gpu: 16, ctx: small }] : [];
  return [...gpu, ...(hasGpu || ctx === small ? [] : [{ gpu: 0, ctx }]), { gpu: 0, ctx: small }, { gpu: 0, ctx: 1536 }];
}

async function newWllama(onFatal: (e: Error) => void): Promise<WllamaLike> {
  const m = await wllamaModule();
  const f = await engineFiles();
  const log = (x: unknown) => { const s = String(x ?? ""); if (/Aborted\(/.test(s)) onFatal(new Error(s.slice(0, 240))); };
  const w = new m.Wllama({ default: f.wasm }, { suppressNativeLog: true, parallelDownloads: 3, logger: { debug() {}, log, warn: log, error: log } });
  if (f.compat) w.setCompat(f.compat);
  return w;
}

/** wllama keeps a download as `<sha1 of the link>_<file name>` plus a metadata file once complete. */
async function cacheKey(url: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(url)));
  return `${[...h].map((b) => b.toString(16).padStart(2, "0")).join("")}_${url.split("/").pop()}`;
}
async function cacheDir(): Promise<FileSystemDirectoryHandle | null> {
  try { return await (await navigator.storage.getDirectory()).getDirectoryHandle("cache"); } catch { return null; }
}

/** Which models are on this device: downloaded ones and your own. Touches only local storage. */
export async function refreshCached(): Promise<string[]> {
  const d = await cacheDir();
  const cached: string[] = [];
  if (d) {
    for (const m of LOCAL_MODELS) {
      try { await d.getFileHandle(`__metadata__${await cacheKey(m.url)}`); cached.push(m.id); } catch { /* not downloaded */ }
    }
  }
  const mine = await listStored().catch(() => [] as StoredModel[]);
  useOnDevice.setState({ cached, mine });
  return cached;
}

export async function removeCached(id: string): Promise<void> {
  if (useOnDevice.getState().loadedId === id || loading?.id === id) await unloadLocalModel();
  if (isGgufId(id)) {
    await removeStored(id);
    if (useOnDevice.getState().modelId === id) useOnDevice.getState().setModel(defaultModelId());
  } else {
    const model = LOCAL_MODELS.find((x) => x.id === id);
    const d = await cacheDir();
    if (model && d) { const k = await cacheKey(model.url); for (const n of [`__metadata__${k}`, k]) { try { await d.removeEntry(n); } catch { /* not there */ } } }
  }
  await refreshCached();
}

// ───────────────────────────── your own .gguf ─────────────────────────────

let importCtl: AbortController | null = null;
export const cancelImport = (): void => importCtl?.abort();

async function importing<T>(name: string, total: number, work: (o: { signal: AbortSignal; onProgress: (l: number, t: number) => void }) => Promise<T>): Promise<T> {
  if (importCtl) throw new Error("Another model is being added. Wait for it, or cancel it first.");
  const ctl = (importCtl = new AbortController());
  useOnDevice.setState({ importing: { name, loaded: 0, total } });
  try {
    await sweepPartial().catch(() => 0);
    return await work({ signal: ctl.signal, onProgress: (loaded, t) => useOnDevice.setState({ importing: { name, loaded, total: t || total } }) });
  } finally { importCtl = null; useOnDevice.setState({ importing: null }); await refreshCached(); }
}

/** Add a .gguf file from this device and pick it. */
export async function addGgufFile(file: File): Promise<{ model: StoredModel; note?: string }> {
  const r = await importing(file.name, file.size, (o) => importFile(file, o));
  useOnDevice.getState().setModel(r.model.id);
  return r;
}
/** Download a .gguf from a link onto this device and pick it. */
export async function addGgufLink(url: string): Promise<StoredModel> {
  const model = await importing(url.split("/").pop() ?? "model", 0, (o) => importLink(url, o));
  useOnDevice.getState().setModel(model.id);
  return model;
}

// ───────────────────────────── load / unload ─────────────────────────────

/** Take the model out of memory (or stop it loading). The file stays on the device. */
export async function unloadLocalModel(): Promise<void> {
  loading?.cancel();
  const l = live;
  live = null;
  ls.set(LOADING_KEY, "");
  useOnDevice.setState({ phase: "idle", loadedId: "", loadedCtx: 0, progress: 0, err: "" });
  try { await l?.w.exit(); } catch { /* its worker is already gone */ }
}

/** Put the picked model in memory, downloading it first if it's one of ours. Safe to call repeatedly. */
export function ensureLocalModel(id = useOnDevice.getState().modelId): Promise<WllamaLike> {
  if (live?.id === id) return Promise.resolve(live.w);
  if (loading?.id === id) return loading.p;
  const before = loading;
  before?.cancel();
  let cancelled = false;
  const net = new AbortController(); // Cancel stops the download too, not just the waiting for it
  let stop: (e: Error) => void = () => {};
  const stopped = new Promise<never>((_, rej) => { stop = rej; });
  stopped.catch(() => {}); // only ever raced against
  const job = { id, p: null as unknown as Promise<WllamaLike>, cancel: () => { cancelled = true; net.abort(); stop(new Error("cancelled")); } };
  loading = job;
  job.p = (async (): Promise<WllamaLike> => {
    await before?.p.catch(() => {});
    if (cancelled) throw new Error("cancelled");
    const model = LOCAL_MODELS.find((x) => x.id === id);
    const { ctx, cpuOnly, cached } = useOnDevice.getState();
    const fromDisk = !model || cached.includes(id);
    useOnDevice.setState({ phase: fromDisk ? "loading" : "downloading", progress: 0, err: "", crashed: "" });
    try {
      if (live) { const l = live; live = null; useOnDevice.setState({ loadedId: "" }); try { await l.w.exit(); } catch { /* gone */ } }
      if (!model && !isGgufId(id)) throw new Error(`unknown model ${id}`);
      const blob = model ? null : await openStored(id);
      let last: unknown = null;
      for (const t of loadTries(ctx, cpuOnly)) {
        let fatal: (e: Error) => void = () => {};
        const died = new Promise<never>((_, rej) => { fatal = rej; });
        died.catch(() => {});
        const w = await newWllama((e) => fatal(e));
        if (cancelled) throw new Error("cancelled");
        if (fromDisk) ls.set(LOADING_KEY, pickedModel(id)?.name ?? "The model");
        // one conversation at a time: the default of four would cost a phone memory for nothing
        const opts = { n_ctx: t.ctx, n_parallel: 1, ...(t.gpu === null ? {} : { n_gpu_layers: t.gpu }) };
        try {
          await Promise.race([
            blob
              ? w.loadModel([blob], opts)
              : w.loadModelFromUrl(model!.url, {
                  ...opts, useCache: true, signal: net.signal,
                  progressCallback: ({ loaded, total }: { loaded: number; total: number }) => {
                    if (cancelled) return;
                    const done = total ? loaded / total : 0;
                    useOnDevice.setState({ progress: done, phase: done >= 0.999 ? "loading" : "downloading" });
                  },
                }),
            died, stopped,
          ]);
          let gpu = false;
          try { gpu = t.gpu !== 0 && !!w.isSupportWebGPU?.(); } catch { /* unknown */ }
          live = { w, id, ctx: t.ctx };
          useOnDevice.setState({ phase: "ready", progress: 1, gpu, loadedId: id, loadedCtx: t.ctx, ...(model ? { cached: [...new Set([...useOnDevice.getState().cached, id])] } : {}) });
          return w;
        } catch (e) {
          last = e;
          try { await w.exit(); } catch { /* never started */ }
          if (cancelled || /abort(ed)?$|network|fetch|40\d|50\d|quota|unknown model architecture/i.test(String(e))) break; // another GPU setting won't help
        }
      }
      throw last ?? new Error("could not load the model");
    } catch (e) {
      const msg = String(e instanceof Error ? e.message : e);
      if (!cancelled) useOnDevice.setState({ phase: "error", loadedId: "", err: loadError(msg) });
      throw cancelled ? new Error("cancelled") : new Error(loadError(msg));
    } finally {
      ls.set(LOADING_KEY, "");
      if (loading === job) loading = null;
    }
  })();
  return job.p;
}

/** What went wrong, in words that say what to do next. */
function loadError(msg: string): string {
  if (/quota/i.test(msg)) return "This browser is out of storage for the model. Free some space or pick a smaller one.";
  if (/unknown model architecture/i.test(msg)) return "This model's type is too new (or too unusual) for the engine in this app. Try a different model.";
  if (/memory|out of bounds|Array buffer allocation|RangeError|OOM/i.test(msg)) return "Not enough memory for this model here. Pick a smaller one, or a smaller context.";
  return msg.slice(0, 220);
}

export const localModelReady = () => useOnDevice.getState().phase === "ready";

/** Make a prompt fit the model's window: the instructions stay whole, the middle of the song data goes first. */
export function fitPrompt(system: string, user: string, ctx: number, maxTokens: number): { system: string; user: string } {
  const room = Math.max(600, (ctx - maxTokens - 64) * 3); // ~3 characters a token, on the safe side for JSON
  if (system.length + user.length <= room) return { system, user };
  const sys = system.length > room * 0.7 ? system.slice(0, Math.floor(room * 0.7)) : system;
  const left = room - sys.length;
  if (user.length <= left) return { system: sys, user };
  const headLen = Math.floor(left * 0.3); // the request itself is at the end of the message
  return { system: sys, user: `${user.slice(0, headLen)}\n…\n${user.slice(user.length - (left - headLen - 3))}` };
}

/** Reasoning models think out loud first; only the answer is wanted. */
export const dropThinking = (text: string): string => text.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*<\/think>/i, "").trim();

/** The engine died mid-answer: say why, or "" when it is still running. */
export function engineStopped(err: string): string {
  if (/memory|allocation|out of bounds|device.?lost|unreachable|OOM/i.test(err)) return "The model ran out of memory and stopped. Load it again, or pick a smaller model or context.";
  // an exception inside the engine surfaces as a nonsense array length (it reads its own request back)
  if (/crash|abort|RuntimeError|RangeError/i.test(err)) return "The model's engine hit an error and stopped. Press Load to start it again, or try a different model.";
  return "";
}

interface AskOpts { maxTokens?: number; schema?: object; json?: boolean; temperature?: number; signal?: AbortSignal }

async function askModel(system: string, user: string, o: AskOpts): Promise<string> {
  // a question never starts a download of hundreds of megabytes by itself: that is what Get is for
  const id = useOnDevice.getState().modelId;
  if (live?.id !== id && loading?.id !== id && !pickedModel(id)?.here) {
    await refreshCached();
    if (!pickedModel(id)?.here) throw new Error("No model is on this device yet. Open Choose your AI and press Get, or add a .gguf file.");
  }
  const w = await ensureLocalModel();
  const ctx = live?.ctx ?? 2048;
  const maxTokens = Math.min(o.maxTokens ?? 900, Math.floor(ctx * 0.45));
  const fit = fitPrompt(system, user, ctx, maxTokens);
  const format = o.schema ? { type: "json_schema", json_schema: { name: "answer", schema: o.schema, strict: true } } : o.json ? { type: "json_object" } : null;
  const run = async (constrained: boolean) => {
    const r = await w.createChatCompletion({
      messages: [{ role: "system", content: fit.system }, { role: "user", content: fit.user }],
      stream: false, temperature: o.temperature ?? 0.6, max_tokens: maxTokens, abortSignal: o.signal,
      chat_template_kwargs: { enable_thinking: false },
      ...(constrained && format ? { response_format: format } : {}),
    });
    return dropThinking(r.choices?.[0]?.message?.content ?? "");
  };
  try { return await run(true); }
  catch (e) {
    if (o.signal?.aborted) throw e;
    // a build that cannot turn the schema into a grammar: ask again unconstrained, the validators still guard it
    if (format && /grammar|schema|response_format/i.test(String(e))) return run(false);
    const why = engineStopped(String(e));
    if (!why) throw e;
    await unloadLocalModel(); // its engine is dead: free the memory it still holds
    throw new Error(why);
  }
}

const askWllama = (system: string, user: string, signal?: AbortSignal) => askModel(system, user, { schema: LOCAL_PLAN_SCHEMA, maxTokens: 320, signal });

/** Chat with a brain in this browser: the same shape as a server provider, for lyrics, ideas, edits and mix advice. */
export function onDeviceChat(id: string): PageChat {
  return async (req) => {
    const text = id === NANO_ID
      ? await askNano(req.system, req.user, { json: req.json, signal: req.signal })
      : await askModel(req.system, req.user, { json: req.json, maxTokens: req.maxTokens, signal: req.signal });
    if (!text.trim()) throw new Error("The model returned an empty answer. Try again, or pick a larger model.");
    return text;
  };
}

// ───────────────────────────── Gemini Nano (Chrome) ─────────────────────────────

const NANO_OPTS = { expectedInputs: [{ type: "text", languages: ["en"] }], expectedOutputs: [{ type: "text", languages: ["en"] }] };
interface NanoSession { prompt(text: string, opts?: Record<string, unknown>): Promise<string>; destroy(): void }
interface NanoApi {
  availability(o: unknown): Promise<string>;
  create(o: unknown): Promise<NanoSession>;
}
const nanoApi = (): NanoApi | null => ((globalThis as { LanguageModel?: NanoApi }).LanguageModel ?? null);

/** Can this browser have Chrome's model, and if not, why — in words a person can act on. */
export function nanoSupport(ua = typeof navigator !== "undefined" ? navigator.userAgent : "", hasApi = !!nanoApi()): { ok: boolean; why: string } {
  if (hasApi) return { ok: true, why: "" };
  if (/iPhone|iPad|iPod/.test(ua)) return { ok: false, why: "Gemini Nano is a desktop Chrome feature — not on iPhone or iPad. Use the downloadable model instead." };
  if (/Android/.test(ua)) return { ok: false, why: "Chrome on Android doesn't offer Gemini Nano to websites yet. Use the downloadable model instead." };
  if (/Edg\//.test(ua)) return { ok: false, why: "Edge doesn't offer Gemini Nano. Open the studio in desktop Chrome, or use the downloadable model." };
  if (/Chrome\//.test(ua)) return { ok: false, why: "This Chrome doesn't expose its built-in AI yet: update Chrome (138+), or enable chrome://flags/#prompt-api-for-gemini-nano." };
  return { ok: false, why: "Gemini Nano is built into desktop Chrome only. Use the downloadable model in this browser." };
}

export async function nanoCheck(): Promise<NanoAvail> {
  const s = nanoSupport();
  if (!s.ok) { useOnDevice.setState({ nano: "unavailable", nanoWhy: s.why }); return "unavailable"; }
  try {
    const a = await nanoApi()!.availability(NANO_OPTS);
    const nano: NanoAvail = a === "available" || a === "readily" ? "available" : a === "downloadable" || a === "after-download" ? "downloadable" : a === "downloading" ? "downloading" : "unavailable";
    useOnDevice.setState({ nano, nanoWhy: nano === "unavailable" ? "Chrome says its model can't run on this device (it needs about 22 GB free disk and 4 GB+ of GPU memory or 16 GB RAM)." : "" });
    return nano;
  } catch (e) {
    useOnDevice.setState({ nano: "unavailable", nanoWhy: String(e instanceof Error ? e.message : e).slice(0, 200) });
    return "unavailable";
  }
}

/** Must run from a tap: Chrome only starts the download with user activation. */
export async function nanoDownload(): Promise<void> {
  const api = nanoApi();
  if (!api) return;
  useOnDevice.setState({ nano: "downloading", nanoProgress: 0 });
  try {
    const s = await api.create({ ...NANO_OPTS, monitor(m: EventTarget) { m.addEventListener("downloadprogress", (e) => useOnDevice.setState({ nanoProgress: (e as ProgressEvent).loaded || 0 })); } });
    s.destroy();
  } catch (e) {
    useOnDevice.setState({ nanoWhy: String(e instanceof Error ? e.message : e).slice(0, 200) });
  }
  await nanoCheck();
}

async function askNano(system: string, user: string, { schema, json, signal }: { schema?: object; json?: boolean; signal?: AbortSignal } = {}): Promise<string> {
  const api = nanoApi();
  if (!api) throw new Error(nanoSupport().why);
  if (useOnDevice.getState().nano !== "available" && (await nanoCheck()) !== "available") throw new Error("Chrome's built-in model is not downloaded yet — tap “Get Gemini Nano” first.");
  const s = await api.create({ ...NANO_OPTS, initialPrompts: [{ role: "system", content: system }], ...(signal ? { signal } : {}) });
  try {
    if (!schema) return await s.prompt(json ? `${user}\nAnswer with the JSON object only.` : user, signal ? { signal } : {});
    try { return await s.prompt(user, { responseConstraint: schema, ...(signal ? { signal } : {}) }); }
    catch (e) {
      if (signal?.aborted) throw e;
      if (/responseConstraint|schema|not supported|NotSupported/i.test(String(e))) return await s.prompt(`${user}\nAnswer with the JSON object only.`, signal ? { signal } : {});
      throw e;
    }
  } finally { try { s.destroy(); } catch {} }
}

// ───────────────────────────── the brains ─────────────────────────────

export const ONDEVICE_ID = "ondevice";
export const NANO_ID = "chrome-nano";
export const isClientBrain = (id: string) => id === ONDEVICE_ID || id === NANO_ID;

/** Plan a beat on this device. pinnedGenre = a genre chip the person chose. */
export async function planOnDevice(brain: string, prompt: string, opts: { pinnedGenre?: GenreId; seed?: number; signal?: AbortSignal } = {}): Promise<PlanToSpecResult & { raw: string }> {
  const system = localPlanSystem(opts.pinnedGenre);
  const user = localPlanUser(prompt);
  const raw = brain === NANO_ID ? await askNano(system, user, { schema: LOCAL_PLAN_SCHEMA, signal: opts.signal }) : await askWllama(system, user, opts.signal);
  const res = planToSpec(parseLocalPlan(raw), prompt, { pinnedGenre: opts.pinnedGenre, seed: opts.seed });
  return { ...res, raw };
}
