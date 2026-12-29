/** Your songs are safe: versions, undo history, crash recovery, two tabs, and share links, in a real browser. */
import { test, expect, type Page } from "@playwright/test";
import { openStudio, report } from "./helpers";

const bpm = (page: Page) => page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.bpm as number);
const setBpm = (page: Page, v: number) => page.evaluate((x) => (window as any).__pulseforge.useStudio.getState().update((p: any) => ({ ...p, bpm: x })), v);
const panel = (page: Page, which: string) => page.evaluate((d) => window.dispatchEvent(new CustomEvent("pf-panel", { detail: d })), which);
const saveNow = (page: Page) => page.evaluate(() => (window as any).__pulseforge.useStudio.getState().save(true));

/** The loudest sample to reach the speakers in the next 600 ms. */
const loudness = (page: Page) => page.evaluate(async () => {
  const tap = (window as any).__pulseforge.engine.masterTap, an = tap.context.rawContext.createAnalyser();
  tap.connect(an);
  const d = new Float32Array(an.fftSize);
  let peak = 0;
  for (let i = 0; i < 30; i++) { an.getFloatTimeDomainData(d); for (const v of d) peak = Math.max(peak, Math.abs(v)); await new Promise((r) => setTimeout(r, 20)); }
  tap.disconnect(an);
  return peak;
});

test("save, change, look back, restore: nothing is lost either way", async ({ page }) => {
  await openStudio(page);
  await page.evaluate(() => { const s = (window as any).__pulseforge.useStudio.getState(); s.dispatch({ type: "setSteps", patternId: s.project.patterns[0].id, channelId: s.project.channels[0].id, steps: [0, 4, 8, 12].map((index) => ({ index, velocity: 1, probability: 1, micro: 0 })) }); });
  await setBpm(page, 101);
  await saveNow(page);
  await setBpm(page, 155);
  await page.click(".proj-btn");
  await page.getByRole("menuitem", { name: "Version History…" }).click();
  const sheet = page.getByRole("dialog", { name: "Version history" });
  await expect(sheet.getByRole("listitem")).toHaveCount(2);
  await expect(sheet.getByRole("listitem").first()).toContainText("Tempo 101→155");
  await sheet.getByRole("button", { name: /^Hear/ }).first().click(); // rendered, not just drawn
  await expect(sheet.getByRole("button", { name: /^Stop/ }).locator("svg")).toBeVisible({ timeout: 40_000 }); // the ⏹ comes with the sound
  expect(await loudness(page)).toBeGreaterThan(0.01);
  await sheet.getByRole("button", { name: /^Stop/ }).click();
  await sheet.getByRole("button", { name: /^Restore Saved/ }).click();
  await expect.poll(() => bpm(page)).toBe(101);
  await expect(sheet.getByRole("listitem")).toHaveCount(3);
  await expect(sheet.getByRole("listitem").nth(1)).toContainText("Tempo 101→155"); // what we had before restoring
  // name one, and it stays under that name
  await sheet.getByLabel("Name for this version").fill("Before the drop rewrite");
  await sheet.getByRole("button", { name: "Keep version" }).click();
  await expect(sheet.getByRole("listitem").first()).toContainText("Before the drop rewrite");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().undo()); // and one undo takes the restore back
  expect(await bpm(page)).toBe(155);
});

test("undo history names steps and jumps both ways", async ({ page }) => {
  await openStudio(page);
  const start = await bpm(page);
  for (const v of [111, 122, 133]) await setBpm(page, v);
  await panel(page, "undo");
  const steps = page.getByRole("dialog", { name: "Undo history" }).getByRole("option");
  await expect(steps).toHaveCount(4);
  await expect(steps.nth(2)).toContainText("Tempo 111→122");
  await steps.nth(1).click();
  expect(await bpm(page)).toBe(111);
  await expect(steps).toHaveCount(4);
  await steps.nth(3).click();
  expect(await bpm(page)).toBe(133);
  await steps.nth(0).click();
  expect(await bpm(page)).toBe(start);
});

test("a crash in the middle of work gives the work back", async ({ page, context }) => {
  await openStudio(page);
  await setBpm(page, 107);
  await saveNow(page);
  // edits without a pause: the autosave must not wait for one
  const id = await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.id as string);
  await page.evaluate(() => { let v = 160; (window as any).__tick = setInterval(() => (window as any).__pulseforge.useStudio.getState().update((p: any) => ({ ...p, bpm: ++v })), 500); });
  await page.waitForTimeout(12_500);
  const cdp = await context.newCDPSession(page);
  void cdp.send("Page.crash").catch(() => {});
  await page.waitForEvent("crash", { timeout: 5000 });
  const next = await context.newPage();
  await openStudio(next);
  const got = await next.evaluate(() => { const p = (window as any).__pulseforge.useStudio.getState().project; return { id: p.id, bpm: p.bpm }; });
  report("versions.json", "crash", got);
  expect(got.id).toBe(id);
  expect(got.bpm).toBeGreaterThan(175); // at most the last few seconds are missing
  await expect(next.locator(".toasts")).toContainText("Recovered");
});

test("the same song in two tabs: the older one stops instead of overwriting", async ({ page, context }) => {
  await openStudio(page);
  await setBpm(page, 120.5);
  await saveNow(page);
  await setBpm(page, 88); // not saved yet
  const second = await context.newPage();
  await openStudio(second);
  await expect(page.locator(".safety-bar.warn")).toBeVisible();
  await setBpm(second, 144);
  await saveNow(second);
  await setBpm(page, 60); // refused
  expect(await bpm(page)).toBe(88);
  await saveNow(page);
  const stored = await second.evaluate(async () => { const pf = (window as any).__pulseforge; return (await pf.loadProjectWithRecovery(pf.useStudio.getState().project.id)).project.bpm; });
  expect(stored).toBe(144);
  await panel(second, "versions");
  await expect(second.getByRole("dialog", { name: "Version history" })).toContainText("Edits from another tab");
  // the older tab can go on with a copy of its own
  await page.getByRole("button", { name: "Save this one as a copy" }).click();
  await expect(page.locator(".safety-bar.warn")).toBeHidden();
  await setBpm(page, 61);
  expect(await bpm(page)).toBe(61);
  expect(await bpm(second)).toBe(144);
});

test("a share link opens as its own project and sounds the same", async ({ page }) => {
  await openStudio(page);
  const from = await page.evaluate(async () => {
    const pf = (window as any).__pulseforge;
    const p = { ...pf.PROJECT_TEMPLATES.find((t: any) => t.id === "phonk-memphis").create(), notes: "private note" };
    await pf.saveProject(p);
    pf.useStudio.getState().setProject(p);
    return p.id as string;
  });
  await panel(page, "share");
  const url = await page.getByLabel("Song link").inputValue();
  report("versions.json", "linkLength", url.length);
  expect(url).toMatch(/#song=1[\w-]+$/);
  expect(url.length).toBeLessThan(30_000);
  await page.keyboard.press("Escape");
  await page.evaluate((h) => { location.hash = h; }, url.slice(url.indexOf("#")));
  const card = page.getByRole("dialog", { name: "Someone shared a song" });
  await expect(card).toContainText("Memphis Phonk");
  await expect(card).toContainText("140 BPM");
  expect(await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.id)).toBe(from); // nothing replaced yet
  expect(await page.evaluate(() => location.hash)).toBe("");
  await card.getByRole("button", { name: "Play it" }).click();
  await expect(card.getByRole("button", { name: "Stop" })).toBeVisible({ timeout: 90_000 });
  await card.getByRole("button", { name: "Open as new project" }).click();
  await expect(card).toBeHidden();
  const cmp = await page.evaluate(async (id) => {
    const pf = (window as any).__pulseforge;
    const now = pf.useStudio.getState().project, was = (await pf.loadProjectWithRecovery(id)).project;
    const from = 8 * 384, render = async (p: any) => (await pf.renderProject(p, () => null, { fromTick: from, toTick: from + 2 * 384, tailSec: 0, sampleRate: 22050 }, "cmp")).channelData[0] as Float32Array;
    const a = await render(was), b = await render(now);
    let diff = 0, sum = 0;
    for (let i = 0; i < a.length; i++) { diff += (a[i]! - b[i]!) ** 2; sum += a[i]! ** 2; }
    return { newId: now.id !== id, notes: now.notes, rms: Math.sqrt(sum / a.length), error: Math.sqrt(diff / sum), sameLength: a.length === b.length };
  }, from);
  report("versions.json", "shareRender", cmp);
  expect(cmp.newId).toBe(true);
  expect(cmp.notes).toBe("");
  expect(cmp.sameLength).toBe(true);
  expect(cmp.rms).toBeGreaterThan(0.01);
  expect(cmp.error).toBeLessThan(0.05);
});

test("a damaged song link says so and leaves everything alone", async ({ page }) => {
  await openStudio(page);
  const id = await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.id);
  await page.evaluate(() => { location.hash = "#song=1notasong"; });
  await expect(page.locator(".toasts")).toContainText("damaged or incomplete");
  expect(await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.id)).toBe(id);
});

test("the new windows fit every screen", async ({ page }) => {
  await openStudio(page);
  await setBpm(page, 101);
  await saveNow(page);
  await setBpm(page, 90);
  const out: string[] = [];
  for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    for (const which of ["versions", "undo", "share"]) {
      await panel(page, which);
      await expect(page.locator(".vh-sheet")).toBeVisible();
      if (which === "versions") await expect(page.locator(".vh-row").first()).toBeVisible();
      await page.waitForTimeout(400); // the window's opening animation
      out.push(...await page.evaluate((at) => {
        const box = document.querySelector(".vh-sheet")!.getBoundingClientRect();
        const bad = [...document.querySelectorAll<HTMLElement>(".vh-sheet button, .vh-sheet input")].filter((el) => { const r = el.getBoundingClientRect(); return r.left < box.left - 1 || r.right > box.right + 1 || r.width < 8; }).map((el) => el.getAttribute("aria-label") ?? el.textContent);
        if (box.left < 0 || box.right > innerWidth) bad.push("the window itself");
        return bad.map((b) => `${at}: ${b}`);
      }, `${which} ${width}`));
      await page.keyboard.press("Escape");
      await expect(page.locator(".vh-sheet")).toBeHidden();
    }
  }
  // the bar above the page takes its own row instead of covering or pushing out the studio
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.evaluate(() => (window as any).__pulseforge.useStudio.setState({ openElsewhere: true }));
  const place = () => page.evaluate(() => [".topbar", ".safety-bar", ".main-row", ".statusbar"].map((q) => { const r = document.querySelector(q)!.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; }));
  await expect.poll(async () => (await place())[3]![1]!).toBeLessThanOrEqual(769); // the layout follows the new window height a moment later
  const rows = await place();
  report("versions.json", "barRows", rows);
  for (let i = 1; i < rows.length; i++) expect(rows[i]![0]!).toBeGreaterThanOrEqual(rows[i - 1]![1]! - 1);
  expect(out).toEqual([]);
});
