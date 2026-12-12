/**
 * The llama.cpp engine (wllama), fetched once and then kept in this browser's cache — so a model
 * already on your phone runs in a plane. Plain CDN addresses can't promise that; blob addresses
 * made from our own cached copy can.
 */
const VER = "3.13.0";
const CDN = "https://cdn.jsdelivr.net/npm/@wllama";
const URLS = {
  js: `${CDN}/wllama@${VER}/esm/index.js`,
  wasm: `${CDN}/wllama@${VER}/esm/wasm/wllama.wasm`,
  // Safari: no JSPI / 64-bit memory, so it runs the compatibility build
  compatJs: `${CDN}/wllama-compat@${VER}/wasm/wllama.js`,
  compatWasm: `${CDN}/wllama-compat@${VER}/wasm/wllama.wasm`,
};
const CACHE = `pf-wllama-${VER}`;

async function bytes(url: string): Promise<ArrayBuffer> {
  let cache: Cache | null = null;
  try { cache = await caches.open(CACHE); } catch { /* private mode or file:// */ }
  const hit = await cache?.match(url).catch(() => undefined);
  if (hit) return hit.arrayBuffer();
  const res = await fetch(url).catch(() => { throw new Error("The AI engine has to be downloaded once (about 19 MB). Connect to the internet, then load the model again."); });
  if (!res.ok) throw new Error(`Couldn't download the AI engine (HTTP ${res.status}).`);
  const buf = await res.arrayBuffer();
  try { await cache?.put(url, new Response(buf.slice(0), { headers: { "content-type": url.endsWith(".wasm") ? "application/wasm" : "text/javascript" } })); } catch { /* no room: works, just not offline */ }
  return buf;
}
const blobUrl = (buf: ArrayBuffer, type: string) => URL.createObjectURL(new Blob([buf], { type }));

export interface EngineFiles {
  /** module to import() */
  js: string;
  wasm: string;
  compat: { worker: { code: string }; wasm: string } | null;
}

/** wllama's own test for needing the compatibility build (run after guardMemory64). */
function needCompat(): boolean {
  if (/Firefox\//.test(navigator.userAgent)) return false; // wllama runs Firefox on the normal build
  if (!(WebAssembly as unknown as { Suspending?: unknown }).Suspending) return true;
  try { new WebAssembly.Memory({ address: "i64", initial: BigInt(1) } as unknown as WebAssembly.MemoryDescriptor); return false; } catch { return true; }
}

let files: Promise<EngineFiles> | null = null;
export function engineFiles(): Promise<EngineFiles> {
  files ??= (async () => {
    const compat = needCompat();
    const [js, wasm, cjs] = await Promise.all([bytes(URLS.js), bytes(compat ? URLS.compatWasm : URLS.wasm), compat ? bytes(URLS.compatJs) : null]);
    const w = blobUrl(wasm, "application/wasm");
    void caches?.keys?.().then((ks) => ks.filter((k) => k.startsWith("pf-wllama-") && k !== CACHE).forEach((k) => void caches.delete(k))).catch(() => {});
    return { js: blobUrl(js, "text/javascript"), wasm: w, compat: cjs ? { worker: { code: new TextDecoder().decode(cjs) }, wasm: w } : null };
  })().catch((e: unknown) => { files = null; throw e; });
  return files;
}
