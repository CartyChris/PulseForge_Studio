/** Ways a song could get lost or damaged between one day and the next. Each of these went wrong before it was fixed, or must never start to. */
import { describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { strToU8, unzipSync, zipSync } from "fflate";
import { createEmptyProject, forSaving, migrateProject, newId, type AudioAsset, type Project } from "../../shared/project";
import { unzipSafely } from "../../shared/safe-unzip";
import { applyCommand } from "../state/commands";
import { exportBackup, importBackup, restoreText } from "./backup";
import { bothStores, getBlobStore, type BlobStore } from "./blobs";
import { sweepBlobs, trashBlobs, TRASH_MS } from "./blob-trash";
import { idb } from "./db";
import * as Studio20 from "./fixtures/studio-2.0-project";
import old from "./fixtures/studio-2.0-songs.json";
import { deleteProject, duplicateProject, exportPortableProject, importPortableProject, listProjects, loadProjectWithRecovery, missingAudio, saveProject } from "./projects";
import { listVersions, loadVersion, recordVersion } from "./versions";

type Row = { id: string; name: string; modifiedAt: string; createdAt: string; bpm: number; json: string; autosave?: boolean };
const asset = (blobKey: string): AudioAsset => ({ id: newId("asset"), name: "take", durationSec: 1, sampleRate: 44100, channels: 1, source: "recording", blobKey, originalBlobKey: null, licenseNote: "", tags: [], favorite: false, bpmEstimate: null, keyEstimate: null, aiMeta: null });
const bytes = (...x: number[]) => new Uint8Array(x).buffer;
const row = async (id: string) => (await idb.get<Row>("projects", id))!;
const songOf = (r: Row) => JSON.parse(r.json) as Project;

/** which sounds and effects of a song play the way the first sound engine did */
const marks = (p: Project): string[] => [
  ...p.channels.flatMap((c) => (c.instrument.type === "synth" && c.instrument.params.trimDb !== undefined ? [`${c.id} ${c.instrument.params.trimDb}`] : [])),
  ...p.mixer.channels.flatMap((m) => m.effects.flatMap((f) => (f.params.old !== undefined ? [`${f.id} ${f.params.old}`] : []))),
];
const unmarked = (p: Project): Project => JSON.parse(JSON.stringify(p, (k, v) => (k === "trimDb" || k === "old" ? undefined : v)));

describe("coming from studio 2.0", () => {
  const rows = old.rows as Row[];
  it("opens every song and autosave it left behind with nothing lost, and one save keeps it openable in 2.0", async () => {
    for (const r of rows) await idb.put("projects", r);
    const first = (await loadProjectWithRecovery(rows[0]!.id))!;
    expect(first.recovered).toBe(true); // its autosave was newer
    expect(first.project.name).toMatch(/\(edited\)$/);
    for (const r of rows.filter((x) => !x.autosave)) {
      const was = JSON.parse(rows.find((x) => x.id === `autosave:${r.id}`)?.json ?? r.json) as Project;
      const { project } = (await loadProjectWithRecovery(r.id))!;
      // the one thing added: a note that it was mixed on the first sound engine (old-sound.ts)
      const { soundVersion, ...rest } = project;
      expect(soundVersion).toBe(2);
      expect({ ...rest, schemaVersion: 1 }).toEqual(was);
      const louder = applyCommand(project, { type: "setTrackVolume", mixerChannelId: "master", volumeDb: -3 });
      await saveProject(louder);
      const now = songOf(await row(r.id));
      expect(now.schemaVersion).toBe(1);
      const { soundVersion: _note, ...song } = now;
      expect(Studio20.migrateProject(now)).toEqual(song); // 2.0 reads it and drops nothing but the note
    }
  });
  it("a song with sounds that have changed since goes to 2.0 and back without losing how it sounded", async () => {
    const p = migrateProject(JSON.parse(readFileSync("e2e/old-songs/rnb-steel.json", "utf8")));
    await saveProject(p);
    const now = songOf(await row(p.id)), { soundVersion: _note, ...song } = now;
    expect(marks(now).length).toBeGreaterThan(5);
    const there = Studio20.migrateProject(now);
    expect(there).toEqual(song);
    expect(forSaving(migrateProject(there))).toEqual(now); // 2.0 saved over it: opening it marks it the same way again
  });
  it("a song using anything new is refused by 2.0 instead of being opened, stripped and saved over", async () => {
    const p = songOf(rows[2]!), ch = p.channels[0]!.id;
    const next = applyCommand(migrateProject({ ...p, id: newId("proj") }), { type: "setChokeGroup", channelId: ch, group: 1 });
    await saveProject(next);
    const stored = songOf(await row(next.id));
    expect(() => Studio20.migrateProject(stored)).toThrow(/newer than this app supports/);
    expect(() => Studio20.migrateProject({ ...stored, schemaVersion: 1 })).not.toThrow(); // which is what used to happen
    const file = unzipSync(new Uint8Array(await (await exportPortableProject(next)).arrayBuffer()));
    expect(() => Studio20.migrateProject(JSON.parse(new TextDecoder().decode(file["project.json"])))).toThrow(/newer/);
    expect((await loadProjectWithRecovery(next.id))!.project.channels[0]!.chokeGroup).toBe(1);
  });
  it("keeps what a tab still running 2.0 wrote, when this one saves over it", async () => {
    const p = createEmptyProject("Two tabs");
    await saveProject(p, { tab: "new" });
    // 2.0 knows nothing about whose turn it is
    const theirs = { ...p, name: "From the old tab", modifiedAt: new Date(Date.now() + 5).toISOString() };
    await idb.put("projects", { ...(await row(p.id)), name: theirs.name, modifiedAt: theirs.modifiedAt, json: JSON.stringify(theirs) });
    await saveProject({ ...p, name: "From the new tab" }, { tab: "new" });
    const [v] = await listVersions(p.id);
    expect(v!.label).toBe("Edits from another tab");
    expect((await loadVersion(v!)).name).toBe("From the old tab");
    await saveProject({ ...p, name: "Again" }, { tab: "new" });
    expect(await listVersions(p.id)).toHaveLength(1); // our own saves are no strangers
  });
});

describe("the sound a song was mixed on", () => {
  const trips: Record<string, (p: Project) => Promise<Project>> = {
    save: async (p) => { await saveProject(p); return (await loadProjectWithRecovery(p.id))!.project; },
    duplicate: async (p) => { await saveProject(p); const copy = (await duplicateProject(p.id))!; return (await loadProjectWithRecovery(copy.id))!.project; },
    ".pfproj": async (p) => importPortableProject(await (await exportPortableProject(p)).arrayBuffer()),
    version: async (p) => loadVersion(await recordVersion(p, { kind: "saved" })),
    backup: async (p) => { await saveProject(p); const { blob } = await exportBackup(); await deleteProject(p.id); await importBackup(await blob.arrayBuffer()); return (await loadProjectWithRecovery(p.id))!.project; },
    "a damaged value": async (p) => { await saveProject(p); const r = await row(p.id); await idb.put("projects", { ...r, json: JSON.stringify({ ...songOf(r), bpm: 9000 }) }); return (await loadProjectWithRecovery(p.id))!.project; },
  };
  const old = () => ({ ...(JSON.parse(readFileSync("e2e/old-songs/rnb-steel.json", "utf8")) as Project), id: newId("proj") });
  for (const [name, trip] of Object.entries(trips)) it(`survives: ${name}`, async () => {
    const before = migrateProject(old()), after = await trip(before);
    expect(after.soundVersion).toBe(2);
    expect(marks(before).length).toBeGreaterThan(5);
    expect(marks(after)).toEqual(marks(before));
    // the same sounds in a song made today are never taken for old ones
    const fresh = await trip({ ...unmarked(before), id: newId("proj") });
    expect(fresh.soundVersion).toBe(2);
    expect(marks(fresh)).toEqual([]);
  });
  it("is noted even when 2.0 left the song damaged", async () => {
    const p = old();
    await idb.put("projects", { id: p.id, name: p.name, modifiedAt: p.modifiedAt, createdAt: p.createdAt, bpm: 9000, json: JSON.stringify({ ...p, bpm: 9000 }) });
    expect(marks((await loadProjectWithRecovery(p.id))!.project)).toEqual(marks(migrateProject(p)));
  });
});

describe("which copy of a song wins", () => {
  it("the one saved last, even after the computer's clock was put back", async () => {
    const p = createEmptyProject("Clock");
    const tomorrow = new Date(Date.now() + 864e5).toISOString();
    await saveProject(p, { autosave: true });
    await idb.put("projects", { ...(await row(`autosave:${p.id}`)), modifiedAt: tomorrow, json: JSON.stringify({ ...p, name: "Stale", modifiedAt: tomorrow }) });
    await saveProject({ ...p, name: "Newest" });
    expect((await loadProjectWithRecovery(p.id))!.project.name).toBe("Newest");
    await saveProject({ ...p, name: "Newer still" }, { autosave: true });
    expect((await loadProjectWithRecovery(p.id))!.project.name).toBe("Newer still");
  });
  it("a backup dated in the future, or not at all, can't shadow later edits", async () => {
    for (const modifiedAt of ["9999-01-01T00:00:00.000Z", "zzz"]) {
      const p = { ...createEmptyProject("From a backup"), modifiedAt };
      const file = zipSync({ "backup.json": strToU8(JSON.stringify({ format: "pulseforge-backup", version: 1 })), [`projects/${p.id}.json`]: strToU8(JSON.stringify(p)) });
      expect((await importBackup(file.slice().buffer)).added).toBe(1);
      await saveProject({ ...p, name: "Edited here" }, { autosave: true });
      expect((await loadProjectWithRecovery(p.id))!.project.name).toBe("Edited here");
      expect((await listProjects()).find((x) => x.id === p.id)!.name).toBe("Edited here");
    }
  });
});

describe("damaged songs", () => {
  it("one bad value costs that value, not the song: it opens, says so, and the original stays", async () => {
    const p = createEmptyProject("Nearly fine");
    await saveProject(p);
    const r = await row(p.id), bad = { ...songOf(r), bpm: 9000, markers: [{ id: "m1", name: "ok", tick: 0 }, { id: "m2", name: "bad", tick: null }] };
    await idb.put("projects", { ...r, json: JSON.stringify(bad) });
    const got = (await loadProjectWithRecovery(p.id))!;
    expect(got.project.bpm).toBe(400);
    expect(got.project.markers.map((m) => m.id)).toEqual(["m1"]);
    expect(got.warning).toMatch(/damaged/);
    expect((await idb.get<Row>("kv", `damaged:${p.id}`))!.json).toContain("9000");
  });
  it("a restore counts them apart from songs that are up to date, and a backup says what it couldn't read", async () => {
    const good = createEmptyProject("Good"), lost = createEmptyProject("Lost");
    await saveProject(good); await saveProject(lost);
    await idb.put("projects", { ...(await row(lost.id)), json: '{"schemaVersion":1,"name":"Lo' });
    const { blob, summary } = await exportBackup();
    expect(summary.damaged).toBe(1);
    const inside = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    expect(new TextDecoder().decode(inside[`damaged/${lost.id}.txt`])).toContain('"name":"Lo');
    await idb.delete("projects", lost.id);
    inside["projects/broken.json"] = strToU8("{oops");
    const r = await importBackup(zipSync(inside).slice().buffer);
    expect([r.added, r.updated, r.unreadable]).toEqual([0, 0, 1]);
    expect(r.skipped).toBe(summary.projects);
    expect(restoreText(r)).toMatch(/already here and just as new\. 1 song in the backup could not be read and was not restored/);
    expect(restoreText({ ...r, skipped: 0, versions: 0 })).toMatch(/^Nothing was restored\. 1 song/);
    expect(restoreText({ ...r, skipped: 2, unreadable: 0, versions: 0 })).toBe("Restore complete: 2 already here and just as new");
  });
  it("one song from a newer studio doesn't stop the rest of a backup", async () => {
    const newer = createEmptyProject("From the future"), other = createEmptyProject("Other");
    await saveProject(newer); await saveProject(other);
    const { blob } = await exportBackup();
    await idb.put("projects", { ...(await row(newer.id)), json: JSON.stringify({ ...newer, schemaVersion: 99 }) });
    await idb.delete("projects", other.id);
    const r = await importBackup(await blob.arrayBuffer());
    expect(r.restored).toEqual([other.id]);
    expect(songOf(await row(newer.id)).schemaVersion).toBe(99);
    await idb.delete("projects", newer.id);
  });
});

describe("audio", () => {
  const memory = (kind: BlobStore["kind"]): BlobStore => {
    const m = new Map<string, ArrayBuffer>();
    return { kind, put: async (k, d) => void m.set(k, d as ArrayBuffer), get: async (k) => m.get(k) ?? null, delete: async (k) => void m.delete(k), keys: async () => [...m.keys()] };
  };
  it("kept by a browser that had no files yet is still found once it has them", async () => {
    const before = memory("idb"), after = memory("opfs"), store = bothStores(after, before);
    await before.put("take", bytes(1, 2));
    expect(new Uint8Array((await store.get("take"))!)).toEqual(new Uint8Array([1, 2]));
    await store.put("new", bytes(3));
    expect((await store.keys()).sort()).toEqual(["new", "take"]);
    expect(await before.get("new")).toBeNull();
    await store.delete("take");
    expect(await store.get("take")).toBeNull();
  });
  it("in a .pfproj never replaces another song's sound of the same name", async () => {
    const store = await getBlobStore();
    const mine = { ...createEmptyProject("Mine"), assets: [asset("same-name.wav")] };
    await store.put("same-name.wav", bytes(1, 1, 1));
    await saveProject(mine);
    const theirs = { ...createEmptyProject("Theirs"), assets: [asset("same-name.wav")] };
    const file = zipSync({ "project.json": strToU8(JSON.stringify(theirs)), "assets/same-name.wav": new Uint8Array([9, 9]) });
    const got = await importPortableProject(file.slice().buffer);
    expect(new Uint8Array((await store.get("same-name.wav"))!)).toEqual(new Uint8Array([1, 1, 1]));
    expect(new Uint8Array((await store.get(got.assets[0]!.blobKey))!)).toEqual(new Uint8Array([9, 9]));
    // the same audio is not stored twice
    const again = await importPortableProject(await (await exportPortableProject(mine)).arrayBuffer());
    expect(again.assets[0]!.blobKey).toBe("same-name.wav");
    expect(await missingAudio({ ...mine, assets: [asset("nowhere.wav"), ...mine.assets] })).toEqual(["take"]);
  });
  it("used only by a sampler zone, a take or the reference track survives the clean-up", async () => {
    const store = await getBlobStore(), a = asset(`zone-${newId()}`), b = asset(`take-${newId()}`), c = asset(`ref-${newId()}`), loose = asset(`loose-${newId()}`);
    for (const x of [a, b, c, loose]) await store.put(x.blobKey, bytes(5));
    const base = createEmptyProject("Users");
    await saveProject(migrateProject({ ...base, assets: [a, b, c],
      channels: [{ id: "c", name: "Multi", instrument: { type: "sampler", params: { zones: [{ assetId: a.id, root: 60, lo: 0, hi: 127 }] } } }],
      takes: [{ id: "t", trackId: "x", assetId: b.id, startTick: 0, lengthTicks: 10 }], ui: { reference: { assetId: c.id, gainDb: 0, startSec: 0 } } }));
    // the same files were thrown away from another song
    await trashBlobs([a, b, c, loose].map((x) => x.blobKey), 0);
    await sweepBlobs(TRASH_MS + 1);
    for (const x of [a, b, c]) expect(await store.get(x.blobKey), x.blobKey).not.toBeNull();
    expect(await store.get(loose.blobKey)).toBeNull();
  });
});

describe("files from someone else", () => {
  it("that claim to unpack to gigabytes are refused before anything is unpacked", async () => {
    const zip = zipSync({ "project.json": new Uint8Array(1000) });
    const view = new DataView(zip.buffer, zip.byteOffset);
    let at = -1;
    for (let i = 0; i + 4 <= zip.length; i++) if (view.getUint32(i, true) === 0x02014b50) at = i; // the list of contents at the end
    view.setUint32(at + 24, 0x7fffffff, true);
    expect(() => unzipSafely(zip.slice().buffer)).toThrow(/far more/);
    await expect(importPortableProject(zip.slice().buffer)).rejects.toThrow(/far more/);
  });
  it("with paths that climb out are refused, in projects and backups alike", async () => {
    for (const name of ["../x", "a/../../x", "/etc/x", "C:/x", "..\\x"]) expect(() => unzipSafely(zipSync({ [name]: new Uint8Array(1) }).slice().buffer), name).toThrow(/Unsafe path/);
    expect(Object.keys(unzipSafely(zipSync({ "assets/my..take.wav": new Uint8Array(1) }).slice().buffer))).toHaveLength(1);
  });
});
