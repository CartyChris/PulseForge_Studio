/**
 * Audio blob storage: Origin Private File System when available, IndexedDB fallback. Reading looks in both: which one
 * a browser offers changes (Safari learned to write to the first one later on), and the audio must not vanish that day.
 * Keys are flat safe names; large audio lives here, project JSON lives in IndexedDB.
 */
import { idb } from "./db";

export interface BlobStore {
  kind: "opfs" | "idb";
  put(key: string, data: Blob | ArrayBuffer): Promise<void>;
  get(key: string): Promise<ArrayBuffer | null>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

export function safeBlobKey(key: string): string {
  // flat, filesystem-safe, no traversal
  return key.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.{2,}/g, "_").slice(0, 180);
}

class OpfsStore implements BlobStore {
  kind = "opfs" as const;
  constructor(private dir: FileSystemDirectoryHandle) {}
  async put(key: string, data: Blob | ArrayBuffer): Promise<void> {
    const handle = await this.dir.getFileHandle(safeBlobKey(key), { create: true });
    try {
      const w = await handle.createWritable();
      await w.write(data);
      await w.close();
    } catch (e) { // asking for the file made an empty one: it must not pass for the audio
      if (await handle.getFile().then((f) => !f.size, () => false)) await this.dir.removeEntry(safeBlobKey(key)).catch(() => {});
      throw e;
    }
  }
  async get(key: string): Promise<ArrayBuffer | null> {
    try {
      const handle = await this.dir.getFileHandle(safeBlobKey(key));
      const file = await handle.getFile();
      return file.size ? await file.arrayBuffer() : null; // empty = a write that never finished
    } catch {
      return null;
    }
  }
  async delete(key: string): Promise<void> {
    try {
      await this.dir.removeEntry(safeBlobKey(key));
    } catch {}
  }
  async keys(): Promise<string[]> {
    const out: string[] = [];
    for await (const name of (this.dir as unknown as { keys(): AsyncIterable<string> }).keys()) out.push(name);
    return out;
  }
}

class IdbBlobStore implements BlobStore {
  kind = "idb" as const;
  async put(key: string, data: Blob | ArrayBuffer): Promise<void> {
    const buf = data instanceof Blob ? await data.arrayBuffer() : data;
    await idb.put("blobs", buf, safeBlobKey(key));
  }
  async get(key: string): Promise<ArrayBuffer | null> {
    return (await idb.get<ArrayBuffer>("blobs", safeBlobKey(key))) ?? null;
  }
  async delete(key: string): Promise<void> {
    await idb.delete("blobs", safeBlobKey(key));
  }
  async keys(): Promise<string[]> {
    return (await idb.getAllKeys("blobs")).map(String);
  }
}

/** Writes go to `main`; what was once written to the other place is still found, listed and deleted. */
export function bothStores(main: BlobStore, other: BlobStore): BlobStore {
  return {
    kind: main.kind,
    put: (key, data) => main.put(key, data),
    get: async (key) => (await main.get(key)) ?? (await other.get(key).catch(() => null)),
    delete: async (key) => { await main.delete(key); await other.delete(key).catch(() => {}); },
    keys: async () => [...new Set([...(await main.keys()), ...(await other.keys().catch(() => []))])],
  };
}

let storePromise: Promise<BlobStore> | null = null;
export function getBlobStore(): Promise<BlobStore> {
  if (!storePromise) {
    storePromise = (async () => {
      let files: OpfsStore | null = null;
      try {
        if (typeof navigator !== "undefined" && navigator.storage?.getDirectory) {
          const root = await navigator.storage.getDirectory();
          const dir = await root.getDirectoryHandle("pulseforge-audio", { create: true });
          files = new OpfsStore(dir);
          // probe write access
          const probe = await dir.getFileHandle("__probe", { create: true });
          const w = await probe.createWritable();
          await w.close();
          await dir.removeEntry("__probe");
          return bothStores(files, new IdbBlobStore());
        }
      } catch {}
      return files ? bothStores(new IdbBlobStore(), files) : new IdbBlobStore();
    })();
  }
  return storePromise;
}

/** test hook */
export function _resetBlobStore(): void {
  storePromise = null;
}
