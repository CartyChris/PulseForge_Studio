/**
 * Your own .gguf models, kept on this device. Files live in the browser's private file system
 * (OPFS) under /pf-models, each with a small .json card written only after the whole model has
 * been saved — so a half-finished copy never shows up as a model.
 *
 * Copying runs in a worker: Safari only allows writing to OPFS from one, and a gigabyte copied on
 * the main thread would freeze the music.
 */
import { parseGgufHeader, quantFromName, readGguf, fmtBytes, type GgufInfo } from "../../shared/gguf";

const DIR = "pf-models";

export interface StoredModel {
  /** "gguf:…" */
  id: string;
  name: string;
  fileName: string;
  size: number;
  arch?: string;
  params?: string;
  quant?: string;
  contextLength?: number;
  source: "file" | "link";
  url?: string;
  addedAt: number;
  /** false = only in memory for this visit (browser wouldn't store it) */
  saved: boolean;
}

export const isGgufId = (id: string): boolean => id.startsWith("gguf:");

/** Runs in a worker. Plain JS on purpose: it is stringified. */
const WORKER = `
let stop = false, ctl = null;
self.onmessage = async (e) => {
  const m = e.data;
  if (m.op === "cancel") { stop = true; if (ctl) ctl.abort(); return; }
  let dir = null, h = null;
  try {
    dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(m.dir, { create: true });
    const write = async (name, pull) => {
      const fh = await dir.getFileHandle(name, { create: true });
      h = await fh.createSyncAccessHandle();
      await h.truncate(0);
      let at = 0;
      for (;;) {
        if (stop) throw new Error("cancelled");
        const buf = await pull(at);
        if (!buf || !buf.byteLength) break;
        for (let w = 0; w < buf.byteLength;) {
          const n = h.write(w ? buf.subarray(w) : buf, { at: at + w });
          if (!(n > 0)) throw new Error("quota");
          w += n;
        }
        at += buf.byteLength;
      }
      await h.flush();
      await h.close();
      h = null;
      return at;
    };
    let total = 0, last = 0;
    const tick = (loaded) => { const t = Date.now(); if (t - last > 120) { last = t; self.postMessage({ progress: loaded, total }); } };
    let size;
    if (m.file) {
      total = m.file.size;
      size = await write(m.name, async (at) => { tick(at); return at < total ? new Uint8Array(await m.file.slice(at, at + (4 << 20)).arrayBuffer()) : null; });
      if (size !== total) throw new Error("only " + size + " of " + total + " bytes could be read");
    } else {
      ctl = new AbortController();
      const res = await fetch(m.url, { signal: ctl.signal });
      if (!res.ok || !res.body) throw new Error("HTTP " + res.status);
      total = Number(res.headers.get("content-length")) || 0;
      const rd = res.body.getReader();
      let checked = false;
      size = await write(m.name, async (at) => {
        tick(at);
        const { value, done } = await rd.read();
        if (done) return null;
        if (!checked && value.byteLength >= 4) { checked = true; if (String.fromCharCode(value[0], value[1], value[2], value[3]) !== "GGUF") throw new Error("notgguf"); }
        return value;
      });
      if (total && size !== total) throw new Error("the download stopped early");
    }
    const card = Object.assign({}, m.card, { size });
    const bytes = new TextEncoder().encode(JSON.stringify(card));
    let sent = false;
    await write(m.name + ".json", async () => (sent ? null : ((sent = true), bytes)));
    self.postMessage({ done: card });
  } catch (err) {
    try { if (h) await h.close(); } catch (_) {}
    if (ctl) ctl.abort();
    for (const n of [m.name, m.name + ".json"]) { try { if (dir) await dir.removeEntry(n); } catch (_) {} }
    self.postMessage({ error: stop ? "cancelled" : String((err && (err.name === "QuotaExceededError" ? "quota" : err.message)) || err) });
  }
};`;

const dir = async (create = false): Promise<FileSystemDirectoryHandle | null> => {
  try { return await (await navigator.storage.getDirectory()).getDirectoryHandle(DIR, { create }); } catch { return null; }
};
export const canStore = (): boolean => typeof navigator !== "undefined" && !!navigator.storage && typeof navigator.storage.getDirectory === "function" && typeof Worker !== "undefined";

/** Models held only in memory (private browsing, or storage full). */
const session = new Map<string, { card: StoredModel; blob: Blob }>();

const safe = (s: string) => s.replace(/\.gguf$/i, "").replace(/[^\w.-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 80) || "model";
const fileOf = (id: string) => `${id.slice("gguf:".length)}.gguf`;

/** Same file added twice = same id, so it replaces rather than duplicates. */
export const ggufId = (fileName: string, size: number): string => `gguf:${safe(fileName)}-${size.toString(36)}`;

export function cardFor(fileName: string, size: number, info: GgufInfo, source: StoredModel["source"], url?: string): StoredModel {
  const base = fileName.replace(/\.gguf$/i, "");
  return {
    id: ggufId(fileName, size), name: base, fileName, size,
    arch: info.arch, params: info.sizeLabel, quant: quantFromName(base) ?? info.quant, contextLength: info.contextLength,
    source, ...(url ? { url } : {}), addedAt: Date.now(), saved: true,
  };
}

export async function listStored(): Promise<StoredModel[]> {
  const out = [...session.values()].map((s) => s.card);
  const d = canStore() ? await dir() : null;
  if (d) {
    const files = new Map<string, FileSystemFileHandle>();
    for await (const [name, h] of (d as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) if (h.kind === "file") files.set(name, h as FileSystemFileHandle);
    for (const [name, h] of files) {
      if (!name.endsWith(".gguf.json")) continue;
      try {
        const card = JSON.parse(await (await h.getFile()).text()) as StoredModel;
        const model = files.get(name.slice(0, -5));
        if (model && card.id && (await model.getFile()).size === card.size) out.push({ ...card, saved: true });
      } catch { /* an unreadable card is just not listed */ }
    }
  }
  return out.sort((a, b) => b.addedAt - a.addedAt);
}

export async function openStored(id: string): Promise<Blob> {
  const mem = session.get(id);
  if (mem) return mem.blob;
  try {
    const d = await dir();
    if (!d) throw new Error("no storage");
    return await (await d.getFileHandle(fileOf(id))).getFile();
  } catch { throw new Error("That model isn't on this device any more. Add the .gguf file again."); }
}

export async function removeStored(id: string): Promise<void> {
  session.delete(id);
  const d = await dir();
  if (!d) return;
  // the card first: if we're interrupted, the model simply stops being listed
  for (const n of [`${fileOf(id)}.json`, fileOf(id)]) { try { await d.removeEntry(n); } catch { /* already gone */ } }
}

/** Delete model files that have no card: an import cut off by closing the app. */
export async function sweepPartial(): Promise<number> {
  const d = canStore() ? await dir() : null;
  if (!d) return 0;
  const names: string[] = [];
  for await (const name of (d as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
  let n = 0;
  for (const name of names) {
    if (!name.endsWith(".gguf") || names.includes(`${name}.json`)) continue;
    try { await d.removeEntry(name); n++; } catch { /* another tab is writing it */ }
  }
  return n;
}

export interface ImportOpts { onProgress?: (loaded: number, total: number) => void; signal?: AbortSignal }

function runWorker(msg: Record<string, unknown>, o: ImportOpts): Promise<StoredModel> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([WORKER], { type: "text/javascript" }));
    const w = new Worker(url);
    const end = () => { w.terminate(); URL.revokeObjectURL(url); o.signal?.removeEventListener("abort", cancel); };
    const cancel = () => w.postMessage({ op: "cancel" });
    o.signal?.addEventListener("abort", cancel);
    w.onmessage = (e: MessageEvent<{ progress?: number; total?: number; done?: StoredModel; error?: string }>) => {
      const d = e.data;
      if (d.done) { end(); resolve(d.done); }
      else if (d.error) { end(); reject(new Error(d.error)); }
      else if (d.progress !== undefined) o.onProgress?.(d.progress, d.total ?? 0);
    };
    w.onerror = (e) => { end(); reject(new Error(e.message || "couldn't write to this browser's storage")); };
    w.postMessage({ dir: DIR, ...msg });
  });
}

async function roomFor(bytes: number): Promise<string | null> {
  try {
    await navigator.storage.persist?.(); // ask the browser not to clear it when space runs low
    const { quota, usage } = await navigator.storage.estimate();
    if (quota && quota - (usage ?? 0) < bytes) return `Not enough browser storage: this model needs ${fmtBytes(bytes)} and ${fmtBytes(Math.max(0, quota - (usage ?? 0)))} is free.`;
  } catch { /* unknown: just try */ }
  return null;
}

/** Add a .gguf the person picked. Falls back to keeping it in memory when it can't be stored. */
export async function importFile(file: File, o: ImportOpts = {}): Promise<{ model: StoredModel; note?: string }> {
  const info = await readGguf(file);
  if (info.problem) throw new Error(info.problem);
  const card = cardFor(file.name, file.size, info, "file");
  const keepInMemory = (why: string) => {
    const model = { ...card, saved: false };
    session.set(model.id, { card: model, blob: file });
    return { model, note: `${why} It will work until you close the app.` };
  };
  if (!canStore()) return keepInMemory("This browser can't store models.");
  const noRoom = await roomFor(file.size);
  if (noRoom) return keepInMemory(noRoom);
  try { return { model: await runWorker({ name: fileOf(card.id), file, card }, o) }; }
  catch (e) {
    const msg = String(e instanceof Error ? e.message : e);
    if (msg === "cancelled") throw e;
    return keepInMemory(/quota/i.test(msg) ? "There isn't enough browser storage to keep this model." : "This browser wouldn't store the model.");
  }
}

/** A Hugging Face page or file link → the direct download link. Null when it isn't a .gguf link. */
export function ggufLink(raw: string): { url: string; fileName: string } | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== "https:") return null;
  if (/(^|\.)huggingface\.co$/.test(u.hostname)) u.pathname = u.pathname.replace("/blob/", "/resolve/");
  const fileName = decodeURIComponent(u.pathname.split("/").pop() ?? "");
  return /\.gguf$/i.test(fileName) ? { url: u.href, fileName } : null;
}

/** Download a .gguf from a link straight into this device's storage. */
export async function importLink(raw: string, o: ImportOpts = {}): Promise<StoredModel> {
  const link = ggufLink(raw);
  if (!link) throw new Error("Paste an https link that ends in .gguf (on Hugging Face: open the file, then copy its link).");
  if (!canStore()) throw new Error("This browser can't store models. Download the file and add it from your device instead.");
  let head: Response;
  try { head = await fetch(link.url, { headers: { range: "bytes=0-1048575" }, signal: o.signal }); }
  catch (e) { if (o.signal?.aborted) throw new Error("cancelled"); throw new Error(`That site doesn't let web apps download from it (${String(e instanceof Error ? e.message : e).slice(0, 80)}). Download the file and add it from your device.`); }
  if (head.status === 401 || head.status === 403) throw new Error("That model is private or needs you to accept its licence first. Download it in your browser, then add the file.");
  if (!head.ok) throw new Error(`The link answered ${head.status}. Check the address.`);
  const ranged = /\/(\d+)$/.exec(head.headers.get("content-range") ?? "")?.[1];
  const size = Number(ranged ?? head.headers.get("content-length")) || 0;
  const info = parseGgufHeader(head.status === 206 ? await head.arrayBuffer() : await firstBytes(head, 1 << 20));
  if (info.problem) throw new Error(info.problem);
  const noRoom = size ? await roomFor(size) : null;
  if (noRoom) throw new Error(noRoom);
  const card = cardFor(link.fileName, size, info, "link", link.url);
  try { return await runWorker({ name: fileOf(card.id), url: link.url, card }, o); }
  catch (e) {
    const msg = String(e instanceof Error ? e.message : e);
    throw new Error(/quota/i.test(msg) ? "This browser ran out of storage for the model. Free some space or pick a smaller one." : msg === "notgguf" ? "That link isn't a GGUF model file." : msg);
  }
}

async function firstBytes(res: Response, n: number): Promise<ArrayBuffer> {
  const rd = res.body!.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  while (got < n) { const { value, done } = await rd.read(); if (done) break; parts.push(value); got += value.byteLength; }
  void rd.cancel().catch(() => {});
  const out = new Uint8Array(got);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out.buffer;
}
