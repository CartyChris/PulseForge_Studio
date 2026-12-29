/**
 * Project persistence: save/load/list/duplicate/templates/autosave + portable
 * .pfproj archives (ZIP with project.json + audio assets, path-safe on import).
 */
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { atomically, idb, mainDb } from "./db";
import { blobsOf, deleteVersionsOf, listVersions, newestGoodVersion, withRoom } from "./versions";
import { trashBlobs } from "./blob-trash";
import { projectThumb, type Thumb } from "../../shared/project-diff";
import { getBlobStore, safeBlobKey } from "./blobs";
import { migrateProject, newId, type Project, createEmptyProject, PROJECT_SCHEMA_VERSION } from "../../shared/project";
import { buildProduction, ProductionSpecSchema, type ProductionSpec } from "../../shared/producer";
import { applyProduction } from "../state/production";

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

export async function saveProject(project: Project, opts: { autosave?: boolean; tab?: string; change?: string } = {}): Promise<Project> {
  const updated: Project = { ...project, modifiedAt: new Date().toISOString() };
  const record: StoredProject = {
    id: opts.autosave ? `autosave:${project.id}` : project.id,
    name: updated.name,
    modifiedAt: updated.modifiedAt,
    createdAt: updated.createdAt,
    bpm: updated.bpm,
    json: JSON.stringify(updated),
    autosave: opts.autosave,
    thumb: projectThumb(updated),
    change: opts.change,
  };
  let elsewhere = false;
  // the check and the write are one step, so two tabs can never both get through
  await withRoom(() => atomically<void>(mainDb, ["projects", "kv"], (t) => {
    const owner = t.objectStore("kv").get(ownerKey(project.id));
    owner.onsuccess = () => {
      elsewhere = !!opts.tab && !!owner.result && owner.result !== opts.tab;
      if (!elsewhere) t.objectStore("projects").put(record);
    };
  }));
  if (elsewhere) throw new OpenElsewhereError();
  if (!opts.autosave) await pushRecent(project.id);
  return updated;
}

export async function loadProject(id: string): Promise<Project | null> {
  const rec = await idb.get<StoredProject>("projects", id);
  if (!rec) return null;
  return migrateProject(JSON.parse(rec.json));
}

/** null when the record is damaged. A song from a newer studio is not damaged: that throws, so nothing falls back over it. */
function readRecord(rec: StoredProject): Project | null {
  let raw: { schemaVersion?: number };
  try { raw = JSON.parse(rec.json); } catch { return null; }
  if ((raw?.schemaVersion ?? 0) > PROJECT_SCHEMA_VERSION) return migrateProject(raw);
  try { return migrateProject(raw); } catch { return null; }
}

/**
 * The newest state of a song that still opens: a newer autosave, the last save, or, when those are damaged,
 * its newest good version. `warning` says so when something had to be passed over.
 */
export async function loadProjectWithRecovery(id: string): Promise<{ project: Project; recovered: boolean; warning?: string } | null> {
  const main = await idb.get<StoredProject>("projects", id);
  const auto = await idb.get<StoredProject>("projects", `autosave:${id}`);
  if (!main && !auto) return null;
  const newer = !!auto && (!main || auto.modifiedAt > main.modifiedAt);
  const [first, second] = newer ? [auto, main] : [main, auto];
  const best = readRecord(first!);
  if (best) return { project: best, recovered: newer && !!main };
  // keep the damaged record as it is, so nothing that could still be read out of it is overwritten
  await idb.put("kv", first, `damaged:${id}`).catch(() => {});
  const fallback = second && readRecord(second);
  const version = await newestGoodVersion(id);
  const at = fallback ? Date.parse(second!.modifiedAt) : 0;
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
export async function restoreProjectRecord(project: Project): Promise<void> {
  const record: StoredProject = {
    id: project.id, name: project.name, modifiedAt: project.modifiedAt, createdAt: project.createdAt,
    bpm: project.bpm, json: JSON.stringify(project), thumb: projectThumb(project),
  };
  await withRoom(() => idb.put("projects", record));
  await pushRecent(project.id);
}

export async function deleteProject(id: string): Promise<void> {
  // its audio goes only once no other song or version needs it
  const blobs = new Set<string>();
  for (const key of [id, `autosave:${id}`]) {
    const rec = await idb.get<StoredProject>("projects", key);
    const p = rec && (() => { try { return readRecord(rec); } catch { return null; } })();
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
  create(): Project;
}

export const PROJECT_TEMPLATES: ProjectTemplate[] = [
  { id: "blank", name: "Blank", description: "Empty project, 120 BPM", create: () => createEmptyProject("Untitled", 120) },
  {
    id: "hiphop-90",
    name: "Hip-Hop 90",
    description: "90 BPM, Modern Hip-Hop kit loaded with a 16-step rack",
    create: () => {
      const p = createEmptyProject("Hip-Hop Session", 90);
      return withStarterRack(p, "modern-hiphop");
    },
  },
  {
    id: "trap-140",
    name: "Trap 140",
    description: "140 BPM, Trap & 808 kit with an 808 bass channel",
    create: () => {
      const p = createEmptyProject("Trap Session", 140);
      const withRack = withStarterRack(p, "trap-808");
      withRack.channels.push({
        id: newId("ch"), name: "808 Bass", color: "#e8663c",
        instrument: { type: "synth", synthId: "bass808", presetId: "bass-808", params: {} },
        volumeDb: 0, pan: 0, muted: false, soloed: false, mixerChannelId: null,
      });
      return withRack;
    },
  },
  {
    id: "electronic-128",
    name: "Electronic 128",
    description: "128 BPM, Electronic kit + pad and pluck channels",
    create: () => {
      const p = createEmptyProject("Electronic Session", 128);
      const withRack = withStarterRack(p, "electronic");
      withRack.channels.push(
        { id: newId("ch"), name: "Pad", color: "#7b6cff", instrument: { type: "synth", synthId: "pad", presetId: "pad-strings", params: {} }, volumeDb: -6, pan: 0, muted: false, soloed: false, mixerChannelId: null },
        { id: newId("ch"), name: "Pluck", color: "#4cc2ff", instrument: { type: "synth", synthId: "pluck", presetId: "pluck", params: {} }, volumeDb: -3, pan: 0, muted: false, soloed: false, mixerChannelId: null },
      );
      return withRack;
    },
  },
  // complete, editable songs built by the offline producer — a running start for each style
  { id: "screwed-tape", name: "Chopped & Screwed Tape", description: "70 BPM Houston syrup: slow 808s, hazy keys, echo. Screw it further from the Song page", create: () => produced("Chopped & Screwed Tape", { genre: "screwed", bpm: 70, seed: 1101 }) },
  { id: "sample-flip", name: "Sample Flip (Boom Bap)", description: "Drums + bass only at 90 BPM: drop your sample on the Sample page and chop it to pads", create: () => produced("Sample Flip", { genre: "boom-bap", bpm: 90, seed: 2202, sections: [
    { name: "Intro", role: "intro", bars: 4, energy: 0.4, parts: ["drums"] }, { name: "Verse", role: "verse", bars: 16, energy: 0.7, parts: ["drums", "bass"] },
    { name: "Hook", role: "hook", bars: 8, energy: 0.9, parts: ["drums", "bass"] }, { name: "Outro", role: "outro", bars: 4, energy: 0.4, parts: ["drums"] } ] }) },
  { id: "lofi-tape", name: "Lo-Fi Beat Tape", description: "78 BPM dusty keys and swung drums, ready to chop or vibe to", create: () => produced("Lo-Fi Beat Tape", { genre: "lofi", bpm: 78, seed: 3303 }) },
  { id: "phonk-memphis", name: "Memphis Phonk", description: "Cowbells, distorted 808s and dark loops at 140 BPM", create: () => produced("Memphis Phonk", { genre: "phonk", bpm: 140, seed: 4404 }) },
];

/** The full, editable song a production spec describes. */
export function produced(name: string, spec: Partial<ProductionSpec>): Project {
  const prod = buildProduction(ProductionSpecSchema.parse({ title: name, ...spec }));
  return { ...applyProduction(createEmptyProject(name, prod.spec.bpm), prod), name };
}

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
const MAX_ARCHIVE_ENTRY = 512 * 1024 * 1024;

export async function exportPortableProject(project: Project): Promise<Blob> {
  const store = await getBlobStore();
  const files: Record<string, Uint8Array> = {
    "project.json": strToU8(JSON.stringify(project, null, 2)),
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

/** Import a .pfproj archive. Rejects traversal paths; assets copied into local storage. */
export async function importPortableProject(data: ArrayBuffer): Promise<Project> {
  const entries = unzipSync(new Uint8Array(data));
  const projectEntry = entries["project.json"];
  if (!projectEntry) throw new Error("Archive has no project.json — not a PulseForge project");
  for (const name of Object.keys(entries)) {
    if (name.includes("..") || name.startsWith("/") || /^[a-zA-Z]:/.test(name)) {
      throw new Error(`Unsafe path in archive: ${name}`);
    }
    if (entries[name]!.length > MAX_ARCHIVE_ENTRY) throw new Error(`Archive entry too large: ${name}`);
  }
  const project = migrateProject(JSON.parse(strFromU8(projectEntry)));
  // re-key project id so imports never overwrite an existing project
  const imported: Project = { ...project, id: newId("proj"), modifiedAt: new Date().toISOString() };
  const store = await getBlobStore();
  for (const asset of imported.assets) {
    const entry = entries[`assets/${safeBlobKey(asset.blobKey)}`];
    if (entry) await store.put(asset.blobKey, entry.slice().buffer as ArrayBuffer);
    if (asset.originalBlobKey) {
      const orig = entries[`assets/${safeBlobKey(asset.originalBlobKey)}`];
      if (orig) await store.put(asset.originalBlobKey, orig.slice().buffer as ArrayBuffer);
    }
  }
  await saveProject(imported);
  return imported;
}
