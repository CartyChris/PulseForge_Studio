/**
 * On-device AI: two brains that run inside the visitor's browser, no server and no key.
 *
 *  • wllama (llama.cpp compiled to WebAssembly, MIT) running a small Liquid AI model downloaded
 *    once from Hugging Face and kept in the browser's cache. WebGPU where the browser has it,
 *    the CPU otherwise — so it works in Chrome, Edge, Safari (iOS too) and Firefox.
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
import { LOCAL_PLAN_SCHEMA, localPlanSystem, localPlanUser, parseLocalPlan, planToSpec, type PlanToSpecResult } from "../../shared/local-plan";
import type { GenreId } from "../../shared/producer";

const WLLAMA_VER = "3.13.0";
const WLLAMA_CDN = `https://cdn.jsdelivr.net/npm/@wllama/wllama@${WLLAMA_VER}/esm/`;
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

export const isPhone = () => typeof navigator !== "undefined" && /iPhone|iPad|iPod|Android/.test(navigator.userAgent);
export function defaultModelId(): string {
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  if (isPhone() || mem < 4) return "lfm2.5-350m";
  return mem >= 8 ? "lfm3-1.7b" : "lfm2.5-1.2b";
}

// ───────────────────────────── state ─────────────────────────────

export type Phase = "idle" | "checking" | "downloading" | "loading" | "ready" | "error";
export type NanoAvail = "unknown" | "unavailable" | "downloadable" | "downloading" | "available";

interface OnDeviceState {
  modelId: string;
  phase: Phase;
  progress: number;
  /** models already in the browser cache (by id) */
  cached: string[];
  gpu: boolean;
  /** the model actually running (may differ from the picker) */
  loadedId: string;
  err: string;
  nano: NanoAvail;
  nanoWhy: string;
  nanoProgress: number;
  setModel(id: string): void;
}

const saved = (() => { try { return localStorage.getItem("pf_local_model") ?? ""; } catch { return ""; } })();

export const useOnDevice = create<OnDeviceState>((set) => ({
  modelId: LOCAL_MODELS.some((m) => m.id === saved) ? saved : (typeof navigator !== "undefined" ? defaultModelId() : "lfm2.5-350m"),
  phase: "idle",
  progress: 0,
  cached: [],
  gpu: false,
  loadedId: "",
  err: "",
  nano: "unknown",
  nanoWhy: "",
  nanoProgress: 0,
  setModel(id) { try { localStorage.setItem("pf_local_model", id); } catch {} set({ modelId: id }); },
}));

// ───────────────────────────── wllama ─────────────────────────────

interface WllamaLike {
  loadModelFromUrl(url: string, opts: Record<string, unknown>): Promise<void>;
  createChatCompletion(opts: Record<string, unknown>): Promise<{ choices?: Array<{ message?: { content?: string | null } }> }>;
  isSupportWebGPU?(): boolean;
  exit(): Promise<void>;
  modelManager?: { getModels(): Promise<Array<{ url: string; remove(): Promise<void> }>> };
}
interface WllamaModule { Wllama: new (paths: Record<string, string>, cfg?: Record<string, unknown>) => WllamaLike }

let mod: WllamaModule | null = null;
let live: { w: WllamaLike; id: string } | null = null;
let loading: Promise<WllamaLike> | null = null;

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
  mod = (await import(/* @vite-ignore */ `${WLLAMA_CDN}index.js`)) as WllamaModule;
  return mod;
}

/** GPU everywhere it works, then partly, then CPU; a smaller context last. */
export function loadTries(): Array<{ gpu: number | null; ctx: number }> {
  const hasGpu = typeof navigator !== "undefined" && "gpu" in navigator;
  return hasGpu ? [{ gpu: null, ctx: 2048 }, { gpu: 16, ctx: 2048 }, { gpu: 0, ctx: 2048 }, { gpu: 0, ctx: 1536 }] : [{ gpu: 0, ctx: 2048 }, { gpu: 0, ctx: 1536 }];
}

function newWllama(m: WllamaModule, onFatal: (e: Error) => void): WllamaLike {
  const log = (x: unknown) => { const s = String(x ?? ""); if (/Aborted\(/.test(s)) onFatal(new Error(s.slice(0, 240))); };
  return new m.Wllama({ default: `${WLLAMA_CDN}wasm/wllama.wasm` }, { suppressNativeLog: true, parallelDownloads: 3, logger: { debug() {}, log, warn: log, error: log } });
}

/** Which models are already downloaded into this browser. */
export async function refreshCached(): Promise<string[]> {
  try {
    const m = await wllamaModule();
    const w = live?.w ?? newWllama(m, () => {});
    const urls = new Set((await w.modelManager?.getModels() ?? []).map((x) => x.url));
    const cached = LOCAL_MODELS.filter((x) => urls.has(x.url)).map((x) => x.id);
    useOnDevice.setState({ cached });
    return cached;
  } catch { return useOnDevice.getState().cached; }
}

export async function removeCached(id: string): Promise<void> {
  const model = LOCAL_MODELS.find((x) => x.id === id);
  if (!model) return;
  if (live?.id === id) { try { await live.w.exit(); } catch {} live = null; useOnDevice.setState({ phase: "idle" }); }
  const m = await wllamaModule();
  const w = newWllama(m, () => {});
  for (const x of await w.modelManager?.getModels() ?? []) if (x.url === model.url) await x.remove();
  await refreshCached();
}

/** Download (once) and load the chosen model. Safe to call repeatedly. */
export function ensureLocalModel(id = useOnDevice.getState().modelId): Promise<WllamaLike> {
  if (live?.id === id) return Promise.resolve(live.w);
  if (loading) return loading;
  const model = LOCAL_MODELS.find((x) => x.id === id);
  if (!model) return Promise.reject(new Error(`unknown model ${id}`));
  loading = (async () => {
    useOnDevice.setState({ phase: "downloading", progress: 0, err: "" });
    try {
      if (live) { try { await live.w.exit(); } catch {} live = null; }
      const m = await wllamaModule();
      let last: unknown = null;
      for (const t of loadTries()) {
        let fatal: ((e: Error) => void) | null = null;
        const died = new Promise<never>((_, rej) => { fatal = rej; });
        const w = newWllama(m, (e) => fatal?.(e));
        try {
          await Promise.race([
            w.loadModelFromUrl(model.url, {
              n_ctx: t.ctx, ...(t.gpu === null ? {} : { n_gpu_layers: t.gpu }), useCache: true,
              progressCallback: ({ loaded, total }: { loaded: number; total: number }) => {
                const p = total ? loaded / total : 0;
                useOnDevice.setState({ progress: p, phase: p >= 0.999 ? "loading" : "downloading" });
              },
            }),
            died,
          ]);
          let gpu = false;
          try { gpu = t.gpu !== 0 && !!w.isSupportWebGPU?.(); } catch {}
          live = { w, id };
          useOnDevice.setState({ phase: "ready", progress: 1, gpu, loadedId: id, cached: [...new Set([...useOnDevice.getState().cached, id])] });
          return w;
        } catch (e) {
          last = e;
          try { await w.exit(); } catch {}
          if (/abort|network|fetch|40\d|50\d|quota/i.test(String(e))) break; // a download problem: another GPU setting will not help
        }
      }
      throw last ?? new Error("could not load the model");
    } catch (e) {
      const msg = String(e instanceof Error ? e.message : e);
      useOnDevice.setState({ phase: "error", err: /quota/i.test(msg) ? "This browser is out of storage for the model — free some space or pick a smaller one." : msg.slice(0, 200) });
      throw e;
    } finally {
      loading = null;
    }
  })();
  return loading;
}

export const localModelReady = () => useOnDevice.getState().phase === "ready";

async function askWllama(system: string, user: string, signal?: AbortSignal): Promise<string> {
  const w = await ensureLocalModel();
  const run = async (constrained: boolean) => {
    const r = await w.createChatCompletion({
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
      stream: false, temperature: 0.6, max_tokens: 260, abortSignal: signal,
      ...(constrained ? { response_format: { type: "json_schema", json_schema: { name: "beat_plan", schema: LOCAL_PLAN_SCHEMA, strict: true } } } : {}),
    });
    return r.choices?.[0]?.message?.content ?? "";
  };
  try { return await run(true); }
  catch (e) {
    if (signal?.aborted) throw e;
    // a build that cannot turn the schema into a grammar: ask again unconstrained, the parser + templates still guard it
    if (/grammar|schema|response_format/i.test(String(e))) return run(false);
    if (/crash|abort|RuntimeError|unreachable|memory|device.?lost/i.test(String(e))) { live = null; useOnDevice.setState({ phase: "idle" }); }
    throw e;
  }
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

async function askNano(system: string, user: string, signal?: AbortSignal): Promise<string> {
  const api = nanoApi();
  if (!api) throw new Error(nanoSupport().why);
  if (useOnDevice.getState().nano !== "available" && (await nanoCheck()) !== "available") throw new Error("Chrome's built-in model is not downloaded yet — tap “Get Gemini Nano” first.");
  const s = await api.create({ ...NANO_OPTS, initialPrompts: [{ role: "system", content: system }], ...(signal ? { signal } : {}) });
  try {
    try { return await s.prompt(user, { responseConstraint: LOCAL_PLAN_SCHEMA, ...(signal ? { signal } : {}) }); }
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
  const raw = brain === NANO_ID ? await askNano(system, user, opts.signal) : await askWllama(system, user, opts.signal);
  const res = planToSpec(parseLocalPlan(raw), prompt, { pinnedGenre: opts.pinnedGenre, seed: opts.seed });
  return { ...res, raw };
}
