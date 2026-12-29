/**
 * Project persistence: save/load/list/duplicate/templates/autosave + portable
 * .pfproj archives (ZIP with project.json + audio assets, path-safe on import).
 */
import { zipSync, strToU8, strFromU8 } from "fflate";
import { atomically, idb, mainDb } from "./db";
import { blobsOf, deleteVersionsOf, listVersions, newestGoodVersion, recordVersion, withRoom } from "./versions";
import { trashBlobs } from "./blob-trash";
import { projectThumb, type Thumb } from "../../shared/project-diff";
import { getBlobStore, safeBlobKey } from "./blobs";
import { forSaving, migrateProject, newId, type Project, createEmptyProject, PROJECT_SCHEMA_VERSION } from "../../shared/project";
import { repairProject } from "../../shared/project-repair";
import { unzipSafely } from "../../shared/safe-unzip";
import { openStarter, STARTER_SONGS } from "./starter-songs";
export { produced } from "./starter-songs";

export interface ProjectListEntry {
  id: string;
  name: string;
  modifiedAt: string;
  createdAt: string;
  bpm: number;
  autosave?: boolean;
  /** a small picture of the arrangement */
  thumb?: Thumb;
  /** the last thing done to it: "Add 4 notes in Keys" */
  change?: string;
}

interface StoredProject {
  id: string;
  name: string;
  modifiedAt: string;
  createdAt: string;
  bpm: number;
  json: string;
  autosave?: boolean;
  thumb?: Thumb;
  change?: string;
}

/** Another tab opened this song after we did: writing now would silently undo what's done there. */
export class OpenElsewhereError extends Error {
  constructor() { super("This song is open in another tab"); this.name = "OpenElsewhereError"; }
}
const ownerKey = (id: string) => `owner:${id}`;
/** From now on only this tab may save the song (the last tab to open it wins). */
export async function claimProject(id: string, tab: string): Promise<void> {
  await idb.put("kv", tab, ownerKey(id));
}

/** when a record was written; a date that makes no sense counts as the oldest */
const time = (rec: { modifiedAt: string } | undefined): number => (rec && Date.parse(rec.modifiedAt)) || 0;
let saves = 0;
/** per record: the newest save that got through, and the date on the copy this tab last read or wrote */
const written = new Map<string, number>(), known = new Map<string, string>();

export async function saveProject(project: Project, opts: { autosave?: boolean; tab?: string; change?: string } = {}): Promise<Project> {
  const key = opts.autosave ? `autosave:${project.id}` : project.id, turn = ++saves;
  const record: Omit<StoredProject, "json" | "modifiedAt"> = {
    id: key,
    name: project.name,
    createdAt: project.createdAt,
    bpm: project.bpm,
    autosave: opts.autosave,
    thumb: projectThumb(project),
    change: opts.change,
  };
  let elsewhere = false, updated = project;
  let stranger: StoredProject | undefined;
  // the checks and the write are one step, so two tabs can never both get through
  await withRoom(() => atomically<void>(mainDb, ["projects", "kv"], (t) => {
    const songs = t.objectStore("projects");
    const owner = t.objectStore("kv").get(ownerKey(project.id)), saved = songs.get(project.id), auto = songs.get(`autosave:${project.id}`);
    auto.onsuccess = () => {
      elsewhere = !!opts.tab && !!owner.result && owner.result !== opts.tab;
      if (elsewhere) return;
      // this save had to wait for room and a later one got in first: don't put the older state over it
      if ((written.get(key) ?? 0) > turn) return;
      written.set(key, turn);
      const before = (opts.autosave ? auto.result : saved.result) as StoredProject | undefined;
      stranger = opts.tab && before && known.get(key) !== before.modifiedAt ? before : undefined;
      // opening a song picks its newest record: this one must be it, even when the computer's clock was set back
      updated = { ...project, modifiedAt: new Date(Math.max(Date.now(), time(saved.result) + 1, time(auto.result) + 1)).toISOString() };
      known.set(key, updated.modifiedAt);
      songs.put({ ...record, modifiedAt: updated.modifiedAt, json: JSON.stringify(forSaving(updated)) });
    };
  }));
  if (elsewhere) throw new OpenElsewhereError();
  // something that doesn't take turns (a tab still running an older studio) wrote this song since: what it wrote is kept as a version
  const theirs = stranger && readSafely(stranger);
  if (theirs) await recordVersion(theirs, { kind: "before", label: "Edits from another tab" }).catch(() => {});
  if (!opts.autosave) await pushRecent(project.id);
  return updated;
}

export async function loadProject(id: string): Promise<Project | null> {
  const rec = await idb.get<StoredProject>("projects", id);
  if (!rec) return null;
  return readRecord(rec)?.project ?? null;
}

/** null when the record is damaged. A song from a newer studio is not damaged: that throws, so nothing falls back over it. */
function readRecord(rec: StoredProject): { project: Project; repaired: boolean } | null {
  let raw: { schemaVersion?: number };
  try { raw = JSON.parse(rec.json); } catch { return null; }
  if ((raw?.schemaVersion ?? 0) > PROJECT_SCHEMA_VERSION) migrateProject(raw);
  return repairProject(raw);
}
const readSafely = (rec: StoredProject): Project | null => { try { return readRecord(rec)?.project ?? null; } catch { return null; } };

/**
 * The newest state of a song that still opens: a newer autosave, the last save, or, when those are damaged,
 * its newest good version. `warning` says so when something had to be passed over.
 */
export async function loadProjectWithRecovery(id: string): Promise<{ project: Project; recovered: boolean; warning?: string } | null> {
  const main = await idb.get<StoredProject>("projects", id);
  const auto = await idb.get<StoredProject>("projects", `autosave:${id}`);
  if (!main && !auto) return null;
  for (const rec of [main, auto]) if (rec) known.set(rec.id, rec.modifiedAt);
  const newer = !!auto && (!main || time(auto) > time(main));
  const [first, second] = newer ? [auto, main] : [main, auto];
  const best = readRecord(first!);
  if (best && !best.repaired) return { project: best.project, recovered: newer && !!main };
  // keep the damaged record as it is, so nothing that could still be read out of it is overwritten
  await idb.put("kv", first, `damaged:${id}`).catch(() => {});
  if (best) return { project: best.project, recovered: newer && !!main, warning: `Part of "${best.project.name}" was damaged. Everything that could be read is here; check it before you go on` };
  const fallback = second && readSafely(second);
  const version = await newestGoodVersion(id);
  const at = fallback ? time(second) : 0;
  const use = version && version.at > at ? version : fallback ? { project: fallback, at } : null;
  if (!use) return null;
  return { project: use.project, recovered: false, warning: `The newest copy of "${use.project.name}" was damaged, so this is the last good one, from ${new Date(use.at).toLocaleString()}` };
}

/** Every project id in storage, including ones that only exist as an autosave. */
export async function allProjectIds(): Promise<string[]> {
  const keys = (await idb.getAllKeys("projects")).map(String);
  return [...new Set(keys.map((k) => (k.startsWith("autosave:") ? k.slice(9) : k)))];
}

/** Write a project exactly as given (keeps its modifiedAt) — used when restoring a backup. */
export async function restoreProjectRecord(from: Project): Promise<void> {
  // a date from the future (or no date at all) would win over every later edit
  const project = Date.parse(from.modifiedAt) <= Date.now() ? from : { ...from, modifiedAt: new Date().toISOString() };
  const record: StoredProject = {
    id: project.id, name: project.name, modifiedAt: project.modifiedAt, createdAt: project.createdAt,
    bpm: project.bpm, json: JSON.stringify(forSaving(project)), thumb: projectThumb(project),
  };
  written.set(project.id, ++saves);
  await withRoom(() => idb.put("projects", record));
  known.set(project.id, project.modifiedAt);
  await pushRecent(project.id);
}

export async function deleteProject(id: string): Promise<void> {
  // its audio goes only once no other song or version needs it
  const blobs = new Set<string>();
  for (const key of [id, `autosave:${id}`]) {
    const rec = await idb.get<StoredProject>("projects", key);
    const p = rec && readSafely(rec);
    if (p) for (const b of blobsOf(p)) blobs.add(b);
  }
  for (const v of await listVersions(id).catch(() => [])) for (const b of v.blobs) blobs.add(b);
  await deleteVersionsOf(id).catch(() => {});
  if (blobs.size) await trashBlobs([...blobs]).catch(() => {});
  await idb.delete("kv", ownerKey(id));
  await idb.delete("kv", `damaged:${id}`);
  await idb.delete("projects", id);
  await idb.delete("projects", `autosave:${id}`);
}

/** songs last saved before thumbnails existed */
function oldThumb(p: StoredProject): Thumb {
  try { return projectThumb(JSON.parse(p.json) as Project); } catch { return []; }
}

export async function renameProject(id: string, name: string): Promise<void> {
  const rec = await loadProjectWithRecovery(id);
  if (rec) await saveProject({ ...rec.project, name }, { change: `Rename to "${name}"` });
}

export async function listProjects(): Promise<ProjectListEntry[]> {
  // a newer autosave is what opening the song gives you, so it sets the name and date shown; a song
  // that only ever autosaved is listed too
  const newest = new Map<string, ProjectListEntry>();
  for (const p of await idb.getAll<StoredProject>("projects")) {
    const id = p.autosave ? p.id.slice("autosave:".length) : p.id;
    const was = newest.get(id);
    if (!was || p.modifiedAt > was.modifiedAt) newest.set(id, { id, name: p.name, modifiedAt: p.modifiedAt, createdAt: p.createdAt, bpm: p.bpm, thumb: p.thumb ?? oldThumb(p), change: p.change });
  }
  return [...newest.values()]
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

const RECENT_KEY = "recentProjects";
export async function recentProjects(): Promise<string[]> {
  return (await idb.get<string[]>("kv", RECENT_KEY)) ?? [];
}
let recentQueue: Promise<unknown> = Promise.resolve();
/** Put a song at the top of the recent list (one at a time: it reads, then writes). */
export function pushRecent(id: string): Promise<void> {
  const done = recentQueue.then(async () => {
    const rec = (await recentProjects()).filter((x) => x !== id);
    rec.unshift(id);
    await idb.put("kv", rec.slice(0, 12), RECENT_KEY);
  });
  recentQueue = done.catch(() => {});
  return done;
}

export async function duplicateProject(id: string, newName?: string): Promise<Project | null> {
  const p = (await loadProjectWithRecovery(id))?.project; // its newest state, saved or autosaved
  if (!p) return null;
  const copy: Project = { ...p, id: newId("proj"), name: newName ?? `${p.name} copy`, createdAt: new Date().toISOString(), modifiedAt: new Date().toISOString() };
  await saveProject(copy);
  return copy;
}

// ---------- templates ----------
export interface ProjectTemplate {
  id: string;
  name: string;
  description: string;
  /** a finished song: the two colours of its tile */
  cover?: [string, string];
  create(): Project;
}

export const PROJECT_TEMPLATES: ProjectTemplate[] = [
  { id: "blank", name: "Blank", description: "Empty project, 120 BPM", create: () => createEmptyProject("Untitled", 120) },
  { id: "beat-rack", name: "Drum Rack", description: "Six drums loaded and an empty grid at 90 BPM: make your own beat", create: () => withStarterRack(createEmptyProject("My Beat", 90), "modern-hiphop") },
  ...STARTER_SONGS.map((song): ProjectTemplate => ({ id: song.id, name: song.name, description: song.description, cover: song.cover, create: () => openStarter(song) })),
];

function withStarterRack(p: Project, kitId: string): Project {
  const roles = ["kick", "snare", "clap", "hat-closed", "hat-open", "perc"];
  p.channels = roles.map((role, i) => ({
    id: newId("ch"),
    name: role.replace("-", " ").replace(/\b\w/g, (c) => c.toUpperCase()),
    color: ["#e8663c", "#ffd166", "#4cc2ff", "#8ef58a", "#7b6cff", "#ff7bd5"][i % 6]!,
    instrument: { type: "drum-sound" as const, kitId, soundId: `${kitId}/${role}` },
    volumeDb: 0, pan: 0, muted: false, soloed: false, mixerChannelId: null,
  }));
  p.patterns = [{ id: newId("pat"), name: "Pattern 1", color: "#4cc2ff", lengthSteps: 16, steps: {}, notes: {}, swing: 0 }];
  p.tracks = [
    { id: newId("trk"), name: "Drums", color: "#e8663c", kind: "pattern" as const, height: 56, muted: false, soloed: false, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null },
  ];
  return p;
}

// ---------- portable archives ----------
/** Sounds whose audio isn't on this device (any more), by name. */
export async function missingAudio(project: Project): Promise<string[]> {
  const store = await getBlobStore(), out: string[] = [];
  for (const a of project.assets) if (!(await store.get(a.blobKey))) out.push(a.name);
  return out;
}

export async function exportPortableProject(project: Project): Promise<Blob> {
  const store = await getBlobStore();
  const files: Record<string, Uint8Array> = {
    "project.json": strToU8(JSON.stringify(forSaving(project), null, 2)),
  };
  for (const asset of project.assets) {
    const data = await store.get(asset.blobKey);
    if (data) files[`assets/${safeBlobKey(asset.blobKey)}`] = new Uint8Array(data);
    if (asset.originalBlobKey) {
      const orig = await store.get(asset.originalBlobKey);
      if (orig) files[`assets/${safeBlobKey(asset.originalBlobKey)}`] = new Uint8Array(orig);
    }
  }
  const zipped = zipSync(files, { level: 6 });
  return new Blob([zipped.slice().buffer as ArrayBuffer], { type: "application/zip" });
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Import a .pfproj archive. Rejects traversal paths; assets copied into local storage. */
export async function importPortableProject(data: ArrayBuffer): Promise<Project> {
  const entries = unzipSafely(data);
  const projectEntry = entries["project.json"];
  if (!projectEntry) throw new Error("Archive has no project.json — not a PulseForge project");
  const raw: unknown = JSON.parse(strFromU8(projectEntry));
  const project = repairProject(raw)?.project ?? migrateProject(raw);
  const store = await getBlobStore();
  const place = new Map<string, string>();
  /** Put the file's audio on this device. A sound of the same name with other audio in it belongs to another song: that one stays as it is. */
  const bring = async (key: string): Promise<string> => {
    const done = place.get(key);
    if (done) return done;
    const entry = entries[`assets/${safeBlobKey(key)}`];
    let to = key;
    if (entry) {
      const here = await store.get(key);
      if (here && !sameBytes(new Uint8Array(here), entry)) to = safeBlobKey(`${newId("asset")}_${key}`);
      if (!here || to !== key) await store.put(to, entry.slice().buffer as ArrayBuffer);
    }
    place.set(key, to);
    return to;
  };
  const assets: Project["assets"] = [];
  for (const a of project.assets) assets.push({ ...a, blobKey: await bring(a.blobKey), originalBlobKey: a.originalBlobKey ? await bring(a.originalBlobKey) : null });
  // re-key project id so imports never overwrite an existing project
  const imported: Project = { ...project, assets, id: newId("proj"), modifiedAt: new Date().toISOString() };
  await saveProject(imported);
  return imported;
}
