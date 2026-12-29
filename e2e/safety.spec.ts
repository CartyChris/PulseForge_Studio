/** Nothing gets lost: songs left behind by studio 2.0, a full disk, a take and its undo, a backup over the open song. */
import { readFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { goTo, openStudio } from "./helpers";

const old = JSON.parse(readFileSync("src/storage/fixtures/studio-2.0-songs.json", "utf8")) as { rows: Array<{ id: string; name: string; json: string }> };
const name = (page: Page) => page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.name as string);

test("songs and audio left behind by studio 2.0 open, play and save", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // the database and files exactly as 2.0 leaves them, before this studio ever runs here
  await page.route("**/before.html", (r) => r.fulfill({ contentType: "text/html", body: "<p>2.0 was here" }));
  await page.goto("/before.html");
  await page.evaluate(async (rows) => {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const q = indexedDB.open("pulseforge", 1);
      q.onupgradeneeded = () => { q.result.createObjectStore("projects", { keyPath: "id" }); q.result.createObjectStore("blobs"); q.result.createObjectStore("kv"); };
      q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
    });
    const n = 24000, wav = new DataView(new ArrayBuffer(44 + n * 2)), text = (at: number, s: string) => [...s].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
    text(0, "RIFF"); wav.setUint32(4, 36 + n * 2, true); text(8, "WAVEfmt "); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
    wav.setUint32(24, 48000, true); wav.setUint32(28, 96000, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true); text(36, "data"); wav.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) wav.setInt16(44 + i * 2, Math.sin(i / 20) * 12000, true);
    const t = db.transaction(["projects", "kv", "blobs"], "readwrite");
    for (const r of rows) t.objectStore("projects").put(r);
    t.objectStore("kv").put([rows[0]!.id], "recentProjects");
    t.objectStore("blobs").put(wav.buffer, "old_vocal.wav"); // kept here by a browser that had no private files yet
    await new Promise((res, rej) => { t.oncomplete = res; t.onerror = rej; });
    db.close();
  }, old.rows);
  await openStudio(page);
  expect(await name(page)).toBe(old.rows[1]!.name); // its autosave was newer
  const heard = await page.evaluate(async () => {
    const pf = (window as any).__pulseforge, p = pf.useStudio.getState().project;
    await pf.ensureProjectAssetsLoaded(p);
    return p.assets.map((a: any) => pf.engine.getAssetBuffer(a.id)?.duration ?? 0);
  });
  expect(heard).toEqual([0.5]);
  await page.evaluate(async () => { const s = (window as any).__pulseforge.useStudio.getState(); await (window as any).__pulseforge.engine.init(); await (window as any).__pulseforge.engine.play(0); s.dispatch({ type: "setBpm", bpm: 93 }); await s.save(true); });
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => (window as any).__pulseforge.engine.positionTicks)).toBeGreaterThan(10);
  await page.reload();
  await page.waitForFunction(() => (window as any).__pulseforge?.useStudio.getState().projectLoaded);
  expect(await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.bpm)).toBe(93);
  expect(errors).toEqual([]);
});

test("with the disk full, opening another song asks before it lets edits go", async ({ page }) => {
  await openStudio(page);
  const { first, second } = await page.evaluate(async () => {
    const pf = (window as any).__pulseforge, s = pf.useStudio.getState();
    const other = await pf.saveProject({ ...pf.PROJECT_TEMPLATES[0].create(), name: "The other one" });
    s.update((p: any) => ({ ...p, name: "Not on disk yet" }));
    // from now on every song write runs out of space
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...a: any) { if (this.name === "projects") throw new DOMException("full", "QuotaExceededError"); return (put as any).apply(this, a); };
    (window as any).__room = () => { IDBObjectStore.prototype.put = put; };
    return { first: s.project.id, second: other.id };
  });
  expect(first).not.toBe(second);
  const open = async () => {
    await page.click(".proj-btn");
    await page.getByRole("menuitem", { name: "Open Project…" }).click();
    await page.locator(".take-row", { hasText: "The other one" }).getByRole("button", { name: "Open" }).click();
  };
  const asked: string[] = [];
  page.once("dialog", (d) => { asked.push(d.message()); void d.dismiss(); });
  await open();
  await expect.poll(() => asked.length).toBe(1);
  expect(asked[0]).toMatch(/Not on disk yet.*can't be saved/);
  expect(await name(page)).toBe("Not on disk yet");
  // room again: it is saved, and opens without a question
  await page.evaluate(() => (window as any).__room());
  await page.locator(".take-row", { hasText: "The other one" }).getByRole("button", { name: "Open" }).click();
  await expect.poll(() => name(page)).toBe("The other one");
  expect(await page.evaluate(async (id) => (await (window as any).__pulseforge.loadProjectWithRecovery(id)).project.name, first)).toBe("Not on disk yet");
});

test("a recorded take is one undo step, and the recording itself stays in the library", async ({ page }) => {
  await openStudio(page);
  await goTo(page, "Record");
  await page.getByRole("button", { name: "Enable Microphone" }).click();
  await page.getByRole("button", { name: /Start Recording/ }).click();
  const state = () => page.evaluate(() => { const s = (window as any).__pulseforge.useStudio.getState(), p = s.project; return { takes: p.takes.length, clips: p.clips.filter((c: any) => c.kind === "audio").length, assets: p.assets.length, undo: s.undoStack.length }; });
  await expect(page.getByRole("button", { name: /Stop & Save Take/ })).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  const before = await state();
  await page.getByRole("button", { name: /Stop & Save Take/ }).click();
  await expect.poll(async () => (await state()).clips, { timeout: 20_000 }).toBe(before.clips + 1);
  const after = await state();
  expect([after.takes, after.undo]).toEqual([before.takes + 1, before.undo + 1]);
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().undo());
  const undone = await state();
  expect([undone.takes, undone.clips]).toEqual([before.takes, before.clips]);
  expect(undone.assets).toBe(before.assets + 1);
});
