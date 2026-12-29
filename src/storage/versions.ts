/**
 * Version history: every song keeps its own past states, so no edit, restore, import or crash can cost you work.
 *
 * Kept in a database of its own, apart from the projects: a problem in one never reaches the other, and older builds
 * of the studio still open the projects. Contents are compressed and stored once per distinct state; audio is only
 * referenced (`blobs`), and those references keep the audio from being cleaned up (see blob-trash.ts).
 */
import { strFromU8, strToU8, unzlibSync, zlibSync } from "fflate";
import { migrateProject, type Project } from "../../shared/project";
import { repairProject } from "../../shared/project-repair";
import { atomically, isQuotaError } from "./db";

export type VersionKind =
  /** you pressed Save */ | "saved"
  /** now and then while you work */ | "auto"
  /** right before something sweeping */ | "before"
  /** you gave it a name */ | "named";

export interface VersionMeta {
  id: string;
  projectId: string;
  /** when, in ms */
  at: number;
  kind: VersionKind;
  /** your name for it, or what it was taken for ("Before Auto-mix") */
  label: string;
  starred: boolean;
  /** where its contents are; equal contents share one entry */
  dataKey: string;
  bytes: number;
  /** audio files it needs */
  blobs: string[];
}

const DB_NAME = "pulseforge-versions";
export const MAX_TOTAL_BYTES = 80 * 1024 * 1024;
const HOUR = 3600_000, DAY = 24 * HOUR;
/** these many of a song's newest versions stay however old they get */
const KEEP_NEWEST = 3;

let dbPromise: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("versions", { keyPath: "id" }).createIndex("projectId", "projectId");
      req.result.createObjectStore("data");
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => { dbPromise = null; };
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error ?? new Error("Version history could not be opened")); };
    req.onblocked = () => { dbPromise = null; reject(new Error("Version history is busy")); };
  });
  return dbPromise;
}
const db = { open: openDb, forget: () => { dbPromise = null; } };
function edit<T>(fn: (versions: IDBObjectStore, data: IDBObjectStore, done: (v: T) => void) => void): Promise<T> {
  return atomically<T>(db, ["versions", "data"], (t, done) => fn(t.objectStore("versions"), t.objectStore("data"), done));
}

/** The contents that count: the save time changes on every save and says nothing. */
function contents(project: Project): string {
  const { modifiedAt: _at, ...rest } = project;
  return JSON.stringify(rest);
}
/** 106-bit fingerprint (cyrb53 with two seeds) plus the length; per project, so only a song's own states are ever compared. */
function fingerprint(s: string): string {
  const half = (seed: number) => {
    let a = 0xdeadbeef ^ seed, b = 0x41c6ce57 ^ seed;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  };
  return `${half(0)}.${half(0x9e3779b9)}.${s.length.toString(36)}`;
}
export const blobsOf = (p: Project): string[] => [...new Set(p.assets.flatMap((a) => (a.originalBlobKey ? [a.blobKey, a.originalBlobKey] : [a.blobKey])))];
const kept = (v: VersionMeta) => v.starred || v.kind === "named";

/**
 * Which versions to let go of. Everything from the last hour stays, then the newest of each hour for a day, the newest
 * of each day for a month, and a song's last few always. Starred and named ones are never touched.
 */
export function toThin(versions: readonly VersionMeta[], now = Date.now()): VersionMeta[] {
  const out: VersionMeta[] = [];
  const seen = new Set<string>();
  const count = new Map<string, number>();
  for (const v of [...versions].sort((a, b) => b.at - a.at)) {
    if (kept(v)) continue;
    const nth = (count.get(v.projectId) ?? 0) + 1;
    count.set(v.projectId, nth);
    const age = now - v.at;
    if (age < HOUR) continue;
    const slot = `${v.projectId}:${age < DAY ? `h${Math.floor(v.at / HOUR)}` : `d${Math.floor(v.at / DAY)}`}`;
    const first = !seen.has(slot);
    seen.add(slot);
    if (nth <= KEEP_NEWEST) continue;
    if (age > 30 * DAY || !first) out.push(v);
  }
  return out;
}

/** Oldest automatic versions to drop until everything together fits in `limit` bytes. */
export function toFit(versions: readonly VersionMeta[], limit: number): VersionMeta[] {
  const users = new Map<string, number>();
  let total = 0;
  for (const v of versions) { if (!users.has(v.dataKey)) total += v.bytes; users.set(v.dataKey, (users.get(v.dataKey) ?? 0) + 1); }
  const out: VersionMeta[] = [];
  for (const v of [...versions].filter((x) => !kept(x)).sort((a, b) => a.at - b.at)) {
    if (total <= limit) break;
    out.push(v);
    const left = users.get(v.dataKey)! - 1;
    users.set(v.dataKey, left);
    if (!left) total -= v.bytes;
  }
  return out;
}

/** Remove versions, and contents nothing points at any more, in one step. Never runs into another tab's save halfway. */
function remove(choose: (all: VersionMeta[]) => VersionMeta[]): Promise<number> {
  return edit<number>((versions, data, done) => {
    const req = versions.getAll() as IDBRequest<VersionMeta[]>;
    req.onsuccess = () => {
      const all = req.result, gone = new Set(choose(all).map((v) => v.id));
      const used = new Set(all.filter((v) => !gone.has(v.id)).map((v) => v.dataKey));
      for (const v of all) if (gone.has(v.id)) { versions.delete(v.id); if (!used.has(v.dataKey)) data.delete(v.dataKey); }
      done(gone.size);
    };
  });
}

/** Make room when the device is full: the oldest quarter of the automatic versions goes. 0 = nothing left to give. */
export async function freeVersionSpace(): Promise<number> {
  try {
    return await remove((all) => {
      const auto = all.filter((v) => !kept(v)).sort((a, b) => a.at - b.at);
      return auto.slice(0, Math.ceil(auto.length / 4));
    });
  } catch { return 0; }
}

/** Run a write; when the device is full, let go of old automatic versions and try again until it fits or none are left. */
export async function withRoom<T>(write: () => Promise<T>): Promise<T> {
  for (;;) {
    try { return await write(); } catch (e) {
      if (!isQuotaError(e) || !(await freeVersionSpace())) throw e;
    }
  }
}

let counter = 0;
function put(meta: Omit<VersionMeta, "id">, bytes: Uint8Array): Promise<VersionMeta> {
  return edit<VersionMeta>((versions, data, done) => {
    const req = versions.index("projectId").getAll(meta.projectId) as IDBRequest<VersionMeta[]>;
    req.onsuccess = () => {
      const newest = req.result.sort((a, b) => b.at - a.at)[0];
      if (newest?.dataKey === meta.dataKey) { // nothing changed since: at most it earns a name or a star
        const better: VersionMeta = kept(newest) ? newest
          : meta.kind === "named" ? { ...newest, kind: "named", label: meta.label } : meta.starred ? { ...newest, starred: true } : newest;
        if (better !== newest) versions.put(better);
        return done(better);
      }
      const v: VersionMeta = { ...meta, id: `v_${meta.at.toString(36)}_${(counter++).toString(36)}${Math.floor(Math.random() * 1e8).toString(36)}` };
      versions.put(v);
      data.put(bytes, v.dataKey);
      done(v);
    };
  });
}

/** Remember this state. Unchanged since the last version = no new one. Throws only when it truly can't be stored. */
export async function recordVersion(project: Project, opts: { kind: VersionKind; label?: string; at?: number }): Promise<VersionMeta> {
  const json = contents(project), bytes = zlibSync(strToU8(json), { level: 6 });
  const meta = {
    projectId: project.id, at: opts.at ?? Date.now(), kind: opts.kind, label: (opts.label ?? "").slice(0, 120), starred: false,
    dataKey: `${project.id}:${fingerprint(json)}`, bytes: bytes.length, blobs: blobsOf(project),
  };
  const v = await withRoom(() => put(meta, bytes));
  await remove((all) => { const thin = toThin(all, meta.at), gone = new Set(thin); return [...thin, ...toFit(all.filter((x) => !gone.has(x)), MAX_TOTAL_BYTES)].filter((x) => x.id !== v.id); }).catch(() => {});
  return v;
}

/** A song's versions, newest first. */
export async function listVersions(projectId?: string): Promise<VersionMeta[]> {
  const all = await edit<VersionMeta[]>((versions, _d, done) => {
    const req = (projectId === undefined ? versions.getAll() : versions.index("projectId").getAll(projectId)) as IDBRequest<VersionMeta[]>;
    req.onsuccess = () => done(req.result);
  });
  return all.sort((a, b) => b.at - a.at);
}

function readData(key: string): Promise<Uint8Array | undefined> {
  return edit<Uint8Array | undefined>((_v, data, done) => { const req = data.get(key) as IDBRequest<Uint8Array | undefined>; req.onsuccess = () => done(req.result); });
}
function unpack(meta: Pick<VersionMeta, "dataKey" | "projectId" | "at">, bytes: Uint8Array | undefined): Project {
  if (!bytes) throw new Error("This version is missing");
  const json = strFromU8(unzlibSync(bytes));
  if (`${meta.projectId}:${fingerprint(json)}` !== meta.dataKey) throw new Error("This version is damaged");
  const raw = { ...JSON.parse(json), modifiedAt: new Date(meta.at).toISOString() };
  return repairProject(raw)?.project ?? migrateProject(raw);
}
/** The song as it was. Throws if its contents are damaged. */
export async function loadVersion(meta: VersionMeta): Promise<Project> {
  return unpack(meta, await readData(meta.dataKey));
}

/** The newest version that still opens (when the saved song itself doesn't). */
export async function newestGoodVersion(projectId: string): Promise<{ project: Project; at: number } | null> {
  for (const v of await listVersions(projectId).catch(() => [])) {
    try { return { project: await loadVersion(v), at: v.at }; } catch {}
  }
  return null;
}

/** Name it (which keeps it forever), star it, or take either back. */
export function changeVersion(id: string, patch: { name?: string; starred?: boolean }): Promise<void> {
  return edit<void>((versions, _d, done) => {
    const req = versions.get(id) as IDBRequest<VersionMeta | undefined>;
    req.onsuccess = () => {
      const v = req.result;
      if (!v) return done();
      const next: VersionMeta = { ...v, starred: patch.starred ?? v.starred };
      const name = patch.name?.trim().slice(0, 120);
      if (name) { next.kind = "named"; next.label = name; }
      else if (name === "" && v.kind === "named") { next.kind = "saved"; next.label = ""; }
      versions.put(next);
      done();
    };
  });
}
export const deleteVersion = (id: string): Promise<number> => remove((all) => all.filter((v) => v.id === id));
export const deleteVersionsOf = (projectId: string): Promise<number> => remove((all) => all.filter((v) => v.projectId === projectId));

/** For backups: everything as stored. */
export async function exportVersions(): Promise<{ metas: VersionMeta[]; data: Map<string, Uint8Array> }> {
  const metas: VersionMeta[] = [], data = new Map<string, Uint8Array>();
  for (const m of await listVersions()) {
    const bytes = data.get(m.dataKey) ?? await readData(m.dataKey);
    if (bytes) { metas.push(m); data.set(m.dataKey, bytes); }
  }
  return { metas, data };
}

/** From a backup. Anything that doesn't open or doesn't belong is left out; versions already here stay as they are. */
export async function importVersion(raw: unknown, bytes: Uint8Array | undefined): Promise<Project | null> {
  const m = raw as VersionMeta;
  try {
    if (typeof m.id !== "string" || typeof m.projectId !== "string" || !Number.isFinite(m.at) || !["saved", "auto", "before", "named"].includes(m.kind)) return null;
    const project = unpack(m, bytes);
    if (project.id !== m.projectId) return null;
    const meta: VersionMeta = { id: m.id.slice(0, 80), projectId: m.projectId, at: m.at, kind: m.kind, label: String(m.label ?? "").slice(0, 120), starred: m.starred === true, dataKey: m.dataKey, bytes: bytes!.length, blobs: blobsOf(project) };
    const added = await withRoom(() => edit<boolean>((versions, data, done) => {
      const req = versions.get(meta.id);
      req.onsuccess = () => { if (req.result) return done(false); versions.put(meta); data.put(bytes!.slice(), meta.dataKey); done(true); };
    }));
    return added ? project : null;
  } catch { return null; }
}
