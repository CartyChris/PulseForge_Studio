import { afterEach, describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { unzipSync } from "fflate";
import { createEmptyProject, newId, type AudioAsset, type Project } from "../../shared/project";
import { exportBackup, importBackup } from "./backup";
import { getBlobStore } from "./blobs";
import { sweepBlobs, trashBlobs, TRASH_MS } from "./blob-trash";
import { idb } from "./db";
import { claimProject, deleteProject, loadProjectWithRecovery, OpenElsewhereError, renameProject, listProjects, saveProject } from "./projects";
import { changeVersion, deleteVersion, listVersions, loadVersion, recordVersion, toFit, toThin, type VersionMeta } from "./versions";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const meta = (at: number, over: Partial<VersionMeta> = {}): VersionMeta => ({ id: newId("v"), projectId: "p", at, kind: "auto", label: "", starred: false, dataKey: newId("d"), bytes: 100, blobs: [], ...over });
const asset = (blobKey: string): AudioAsset => ({ id: newId("asset"), name: "take", durationSec: 1, sampleRate: 44100, channels: 1, source: "recording", blobKey, originalBlobKey: null, licenseNote: "", tags: [], favorite: false, bpmEstimate: null, keyEstimate: null, aiMeta: null });

/** Every row of the version database, for looking at (and damaging) what is really stored. */
async function raw<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open("pulseforge-versions"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const out = await new Promise<T>((res, rej) => { const r = fn(db.transaction(store, mode).objectStore(store)); r.onsuccess = () => res(r.result as T); r.onerror = () => rej(r.error); });
  db.close();
  return out;
}

describe("which versions stay", () => {
  const now = 1_800_000_000_000;
  it("keeps the last hour, then one an hour, then one a day, then only the last few", () => {
    const list = [
      ...Array.from({ length: 12 }, (_, i) => meta(now - i * 4 * MIN)), // last hour: all 12
      ...Array.from({ length: 60 }, (_, i) => meta(now - 2 * HOUR - i * 10 * MIN)), // 10 hours, every 10 min
      ...Array.from({ length: 60 }, (_, i) => meta(now - 2 * DAY - i * 6 * HOUR)), // 15 days, every 6 h
      ...Array.from({ length: 5 }, (_, i) => meta(now - (40 + i) * DAY)),
    ];
    const gone = new Set(toThin(list, now).map((v) => v.id)), left = list.filter((v) => !gone.has(v.id));
    expect(left.filter((v) => now - v.at < HOUR)).toHaveLength(12);
    const hours = left.filter((v) => now - v.at >= HOUR && now - v.at < DAY).map((v) => Math.floor(v.at / HOUR));
    expect(new Set(hours).size).toBe(hours.length);
    expect(hours.length).toBeGreaterThanOrEqual(10);
    const days = left.filter((v) => now - v.at >= DAY && now - v.at < 30 * DAY).map((v) => Math.floor(v.at / DAY));
    expect(new Set(days).size).toBe(days.length);
    expect(days.length).toBeGreaterThanOrEqual(15);
    expect(left.filter((v) => now - v.at > 30 * DAY)).toHaveLength(0);
  });
  it("never drops starred or named ones, nor the last few of a song left alone for a year", () => {
    const old = now - 365 * DAY;
    const star = meta(old, { starred: true }), named = meta(old + 1, { kind: "named" });
    const quiet = Array.from({ length: 6 }, (_, i) => meta(old + i * MIN, { projectId: "quiet" }));
    const gone = toThin([star, named, ...quiet], now);
    expect(gone).not.toContain(star);
    expect(gone).not.toContain(named);
    expect(gone).toHaveLength(3);
    expect(gone.every((v) => v.at < old + 3 * MIN)).toBe(true);
  });
  it("fits a size limit by dropping the oldest automatic ones, counting shared contents once", () => {
    const a = meta(1, { dataKey: "same" }), b = meta(2, { dataKey: "same" }), c = meta(3), kept = meta(0, { starred: true });
    expect(toFit([a, b, c, kept], 300)).toEqual([]);
    expect(toFit([a, b, c, kept], 200)).toEqual([a, b]);
  });
});

describe("version history", () => {
  it("stores a state once, however often it's saved, and gives it back exactly", async () => {
    const p = createEmptyProject("Once", 90);
    const v1 = await recordVersion(p, { kind: "saved" });
    const again = await recordVersion({ ...p, modifiedAt: "2031-01-01T00:00:00.000Z" }, { kind: "auto" });
    expect(again.id).toBe(v1.id);
    const v2 = await recordVersion({ ...p, bpm: 100 }, { kind: "auto" });
    const back = await recordVersion(p, { kind: "before", label: "Before x" }); // same contents as v1 again, later
    expect(back.dataKey).toBe(v1.dataKey);
    const keys = (await raw<string[]>("data", "readonly", (s) => s.getAllKeys())).filter((k) => k.startsWith(p.id));
    expect(keys).toHaveLength(2);
    expect((await listVersions(p.id)).length).toBe(3);
    expect(await loadVersion(v2)).toEqual({ ...p, bpm: 100, modifiedAt: new Date(v2.at).toISOString() });
    // deleting one of two that share contents must not empty the other
    await deleteVersion(v1.id);
    expect((await loadVersion(back)).bpm).toBe(90);
    await deleteVersion(back.id);
    expect((await raw<string[]>("data", "readonly", (s) => s.getAllKeys())).filter((k) => k.startsWith(p.id))).toEqual([v2.dataKey]);
  });
  it("naming an unchanged song names the version it already has", async () => {
    const p = createEmptyProject("Name me");
    const v = await recordVersion(p, { kind: "auto" });
    const named = await recordVersion(p, { kind: "named", label: "Before the drop rewrite" });
    expect(named.id).toBe(v.id);
    await changeVersion(v.id, { starred: true });
    expect((await listVersions(p.id))[0]).toMatchObject({ kind: "named", label: "Before the drop rewrite", starred: true });
  });

  describe("when the device is full", () => {
    const put = IDBObjectStore.prototype.put;
    afterEach(() => { IDBObjectStore.prototype.put = put; });
    /** Room for `slots` version contents in total; anything over fails its whole transaction the way browsers do. */
    async function limit(slots: number) {
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: any, key?: IDBValidKey) {
        const t = this.transaction;
        const over = () => { Object.defineProperty(t, "error", { value: new DOMException("full", "QuotaExceededError") }); t.abort(); };
        const req = put.call(this, value, key as IDBValidKey);
        if (this.name === "data" || (this.name === "projects" && slots < 0)) {
          if (this.name === "projects") over();
          else { const n = this.count(); n.onsuccess = () => { if (n.result > slots) over(); }; }
        }
        return req;
      };
    }
    it("lets old automatic versions go, never the save or a starred version", async () => {
      const p = createEmptyProject("Full");
      const starred = await recordVersion({ ...p, bpm: 61 }, { kind: "auto", at: Date.now() - 50 * MIN });
      await changeVersion(starred.id, { starred: true });
      for (let i = 0; i < 8; i++) await recordVersion({ ...p, bpm: 70 + i }, { kind: "auto", at: Date.now() - (40 - i) * MIN });
      const room = (await raw<string[]>("data", "readonly", (s) => s.getAllKeys())).length;
      await limit(room);
      const v = await recordVersion({ ...p, bpm: 200 }, { kind: "saved" });
      expect((await loadVersion(v)).bpm).toBe(200);
      expect((await loadVersion(starred)).bpm).toBe(61);
    });
    it("a project save that hits the limit clears versions and goes through", async () => {
      const p = createEmptyProject("Save wins");
      for (let i = 0; i < 6; i++) await recordVersion({ ...p, bpm: 80 + i }, { kind: "auto", at: Date.now() - (40 - i) * MIN });
      const before = (await listVersions()).length;
      let failures = 1;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: any, key?: IDBValidKey) {
        const req = put.call(this, value, key as IDBValidKey), t = this.transaction;
        if (this.name === "projects" && failures-- > 0) { Object.defineProperty(t, "error", { value: new DOMException("full", "QuotaExceededError") }); t.abort(); }
        return req;
      };
      await saveProject({ ...p, bpm: 123 });
      IDBObjectStore.prototype.put = put;
      expect((await loadProjectWithRecovery(p.id))!.project.bpm).toBe(123);
      expect((await listVersions()).length).toBeLessThan(before);
    });
  });
});

describe("damaged records", () => {
  const damage = async (id: string) => { const rec = (await idb.get<{ json: string }>("projects", id))!; await idb.put("projects", { ...rec, json: rec.json.slice(0, rec.json.length / 2) }); };
  it("falls back to the last save, then to the newest good version, and says so", async () => {
    const p = createEmptyProject("Cracked", 100);
    await saveProject(p);
    await recordVersion({ ...p, bpm: 105 }, { kind: "auto", at: Date.now() - 20 * MIN });
    await new Promise((r) => setTimeout(r, 5));
    await saveProject({ ...p, bpm: 110 }, { autosave: true });
    expect((await loadProjectWithRecovery(p.id))).toMatchObject({ project: { bpm: 110 }, recovered: true });
    await damage(`autosave:${p.id}`);
    const one = (await loadProjectWithRecovery(p.id))!;
    expect(one.project.bpm).toBe(100);
    expect(one.warning).toMatch(/damaged/);
    await damage(p.id);
    const two = (await loadProjectWithRecovery(p.id))!;
    expect(two.project.bpm).toBe(105);
    expect(two.warning).toMatch(/last good one/);
    await deleteProject(p.id);
  });
  it("skips a version whose own contents are damaged", async () => {
    const p = createEmptyProject("Cracked too", 100);
    await saveProject(p);
    await recordVersion({ ...p, bpm: 101 }, { kind: "auto", at: Date.now() - 30 * MIN });
    const bad = await recordVersion({ ...p, bpm: 102 }, { kind: "auto", at: Date.now() - 20 * MIN });
    const bytes = await raw<Uint8Array>("data", "readonly", (s) => s.get(bad.dataKey));
    await raw("data", "readwrite", (s) => s.put(bytes.slice(0, 40), bad.dataKey));
    await expect(loadVersion(bad)).rejects.toThrow();
    await damage(p.id);
    expect((await loadProjectWithRecovery(p.id))!.project.bpm).toBe(101);
    await deleteProject(p.id);
  });
  it("does not mistake a song from a newer studio for a damaged one", async () => {
    const p = createEmptyProject("From the future");
    await saveProject({ ...p, schemaVersion: 99 });
    await recordVersion(p, { kind: "auto" });
    await expect(loadProjectWithRecovery(p.id)).rejects.toThrow(/newer/);
    // it must not stop everything else from being backed up or restored, and it goes into the backup as it is
    const { blob } = await exportBackup();
    expect(new TextDecoder().decode(unzipSync(new Uint8Array(await blob.arrayBuffer()))[`projects/${p.id}.json`])).toContain("From the future");
    expect((await importBackup(await blob.arrayBuffer())).skipped).toBeGreaterThanOrEqual(1);
  });
});

describe("audio of old versions", () => {
  it("is kept while any song or version uses it, and removed after", async () => {
    const store = await getBlobStore();
    const key = `${newId("asset")}_vocal.wav`;
    await store.put(key, new Uint8Array([1, 2, 3]).buffer);
    const p = createEmptyProject("Vocal");
    const v = await recordVersion({ ...p, assets: [asset(key)] }, { kind: "auto" });
    await saveProject(p); // the sound was deleted from the song itself
    await trashBlobs([key]);
    const later = Date.now() + TRASH_MS + DAY;
    await sweepBlobs();
    expect(await store.get(key)).not.toBeNull(); // too soon
    await sweepBlobs(later);
    expect(await store.get(key)).not.toBeNull(); // the old version needs it
    await deleteVersion(v.id);
    await sweepBlobs(later + TRASH_MS + DAY);
    expect(await store.get(key)).toBeNull();
  });
  it("deleting a song leaves audio another song shares", async () => {
    const store = await getBlobStore();
    const key = `${newId("asset")}_shared.wav`;
    await store.put(key, new Uint8Array([1]).buffer);
    const a: Project = { ...createEmptyProject("A"), assets: [asset(key)] }, b = { ...a, id: newId("proj") };
    await saveProject(a); await saveProject(b);
    await recordVersion(a, { kind: "saved" });
    await deleteProject(a.id);
    expect(await listVersions(a.id)).toEqual([]);
    await sweepBlobs(Date.now() + 2 * TRASH_MS);
    expect(await store.get(key)).not.toBeNull();
    await deleteProject(b.id);
    await sweepBlobs(Date.now() + 9 * TRASH_MS);
    expect(await store.get(key)).toBeNull();
  });
});

describe("two tabs", () => {
  it("only the last tab to open a song may save it", async () => {
    const p = createEmptyProject("Twice", 100);
    await saveProject(p);
    await claimProject(p.id, "old");
    await saveProject({ ...p, bpm: 101 }, { tab: "old" });
    await claimProject(p.id, "new");
    await expect(saveProject({ ...p, bpm: 66 }, { tab: "old", autosave: true })).rejects.toBeInstanceOf(OpenElsewhereError);
    expect((await loadProjectWithRecovery(p.id))!.project.bpm).toBe(101);
    await saveProject({ ...p, bpm: 102 }, { tab: "new" });
    expect((await loadProjectWithRecovery(p.id))!.project.bpm).toBe(102);
  });
});

describe("backups and the shelf", () => {
  it("a backup brings versions and their audio back; leaving them out is possible", async () => {
    const store = await getBlobStore();
    const key = `${newId("asset")}_old.wav`;
    await store.put(key, new Uint8Array([9]).buffer);
    const p = createEmptyProject("Backed up", 100);
    await saveProject(p);
    const v = await recordVersion({ ...p, bpm: 99, assets: [asset(key)] }, { kind: "named", label: "Old hook" });
    const { blob } = await exportBackup(), lean = await exportBackup({ versions: false });
    await deleteProject(p.id);
    await store.delete(key);
    await importBackup(await lean.blob.arrayBuffer());
    expect(await listVersions(p.id)).toEqual([]);
    const r = await importBackup(await blob.arrayBuffer());
    expect(r.versions).toBeGreaterThanOrEqual(1);
    const [back] = await listVersions(p.id);
    expect(back).toMatchObject({ id: v.id, label: "Old hook", kind: "named" });
    expect((await loadVersion(back!)).bpm).toBe(99);
    expect(await store.get(key)).not.toBeNull();
    expect((await importBackup(await blob.arrayBuffer())).versions).toBe(0);
  });
  it("restoring over an older song keeps what was here as a version", async () => {
    const p = createEmptyProject("Replaced", 100);
    await saveProject({ ...p, bpm: 120 });
    const { blob } = await exportBackup();
    await idb.put("projects", { ...(await idb.get<object>("projects", p.id)), json: JSON.stringify({ ...p, bpm: 77, modifiedAt: "2020-01-01T00:00:00.000Z" }), modifiedAt: "2020-01-01T00:00:00.000Z" });
    await importBackup(await blob.arrayBuffer());
    expect((await loadProjectWithRecovery(p.id))!.project.bpm).toBe(120);
    const kept = await Promise.all((await listVersions(p.id)).map(loadVersion));
    expect(kept.map((x) => x.bpm)).toContain(77);
  });
  it("lists each song with a picture and its last change, and renames without opening it", async () => {
    const p = createEmptyProject("Shelf");
    await saveProject(p, { change: "Add 4 notes in Keys" });
    expect((await listProjects()).find((x) => x.id === p.id)).toMatchObject({ change: "Add 4 notes in Keys", thumb: [] });
    await renameProject(p.id, "Better name");
    expect((await listProjects()).find((x) => x.id === p.id)!.name).toBe("Better name");
  });
});
