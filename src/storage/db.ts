/** Minimal promise-based IndexedDB wrapper. Stores: projects, blobs (OPFS fallback), kv. */

const DB_NAME = "pulseforge";
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("projects")) db.createObjectStore("projects", { keyPath: "id" });
        if (!db.objectStoreNames.contains("blobs")) db.createObjectStore("blobs");
        if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      };
      req.onsuccess = () => {
        const db = req.result;
        // phones close the connection of an app left in the background: reopen on the next use
        // instead of failing every save until the app is restarted
        db.onclose = () => { dbPromise = null; };
        db.onversionchange = () => { db.close(); dbPromise = null; };
        resolve(db);
      };
      req.onerror = () => { dbPromise = null; reject(req.error ?? new Error("IndexedDB open failed")); };
    });
  }
  return dbPromise;
}

async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  let t: IDBTransaction;
  try { t = (await openDb()).transaction(store, mode); }
  catch (e) {
    if ((e as DOMException)?.name !== "InvalidStateError") throw e;
    dbPromise = null; // the connection died without telling us: one fresh try
    t = (await openDb()).transaction(store, mode);
  }
  return new Promise<T>((resolve, reject) => {
    const req = fn(t.objectStore(store));
    const fail = () => reject(t.error ?? req.error ?? new Error("IndexedDB request failed"));
    // a write counts only once the transaction commits: running out of space can undo it after "success"
    if (mode === "readwrite") t.oncomplete = () => resolve(req.result);
    else req.onsuccess = () => resolve(req.result);
    req.onerror = fail;
    t.onabort = fail;
  });
}

export const idb = {
  get: <T>(store: string, key: IDBValidKey) => tx<T | undefined>(store, "readonly", (s) => s.get(key) as IDBRequest<T | undefined>),
  put: (store: string, value: unknown, key?: IDBValidKey) => tx(store, "readwrite", (s) => (key !== undefined ? s.put(value, key) : s.put(value))),
  delete: (store: string, key: IDBValidKey) => tx(store, "readwrite", (s) => s.delete(key)),
  getAll: <T>(store: string) => tx<T[]>(store, "readonly", (s) => s.getAll() as IDBRequest<T[]>),
  getAllKeys: (store: string) => tx<IDBValidKey[]>(store, "readonly", (s) => s.getAllKeys()),
};
