/**
 * Deleting a sound from a song must not take the audio away from an older version, another song, or an undo step.
 * So nothing is removed at once: the file goes on a list, and a later start of the studio removes it if by then
 * nothing refers to it any more.
 */
import { atomically, idb, mainDb } from "./db";
import { getBlobStore, safeBlobKey } from "./blobs";
import { blobsOf, listVersions } from "./versions";
import type { Project } from "../../shared/project";

const TRASH_KEY = "trashedBlobs";
/** long enough that no open tab still has the deletion in its undo history */
export const TRASH_MS = 7 * 24 * 3600_000;
type Trash = Record<string, number>;

function editTrash(fn: (t: Trash) => void): Promise<void> {
  return atomically<void>(mainDb, ["kv"], (t) => {
    const kv = t.objectStore("kv"), req = kv.get(TRASH_KEY) as IDBRequest<Trash | undefined>;
    req.onsuccess = () => { const list = req.result ?? {}; fn(list); kv.put(list, TRASH_KEY); };
  });
}

/** These files are no longer wanted by one song. They stay until `sweepBlobs` finds that nothing else wants them. */
export function trashBlobs(keys: readonly string[], now = Date.now()): Promise<void> {
  return editTrash((t) => { for (const k of keys) t[safeBlobKey(k)] ??= now; });
}

/** Every audio file any saved song, autosave or version refers to. Throws if one can't be read: then nothing may be removed. */
export async function blobsInUse(): Promise<Set<string>> {
  const used = new Set<string>();
  for (const rec of await idb.getAll<{ json: string }>("projects")) for (const k of blobsOf(JSON.parse(rec.json) as Project)) used.add(safeBlobKey(k));
  for (const v of await listVersions()) for (const k of v.blobs) used.add(safeBlobKey(k));
  return used;
}

/** Remove trashed files that have been unused long enough. Returns how many went. */
export async function sweepBlobs(now = Date.now()): Promise<number> {
  const trash = (await idb.get<Trash>("kv", TRASH_KEY)) ?? {};
  const due = Object.keys(trash).filter((k) => now - trash[k]! > TRASH_MS);
  if (!due.length) return 0;
  const used = await blobsInUse();
  const store = await getBlobStore();
  const gone = due.filter((k) => !used.has(k));
  for (const k of gone) await store.delete(k);
  // the ones still wanted are looked at again in a while
  await editTrash((t) => { for (const k of due) { if (used.has(k)) t[k] = now; else delete t[k]; } });
  return gone.length;
}
