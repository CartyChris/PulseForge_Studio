/** The touch effects pad: what it does to the sound that reaches the speakers, and that it leaves nothing behind. Plus Sounds on a phone and the search. */
import { test, expect, type Page } from "@playwright/test";
import { goTo, openStudio, report } from "./helpers";

/** Level and brightness (crossings of zero a second) of what leaves the master in the next `ms` */
const hear = (page: Page, ms = 700) => page.evaluate(async (long) => {
  const tap = (window as any).__pulseforge.engine.masterTap, ctx = tap.context.rawContext, an = ctx.createAnalyser(); an.fftSize = 2048; tap.connect(an);
  const d = new Float32Array(an.fftSize); let sum = 0, n = 0, cross = 0, peak = 0;
  for (const end = performance.now() + long; performance.now() < end; await new Promise((r) => setTimeout(r, 45))) { an.getFloatTimeDomainData(d); for (let i = 1; i < d.length; i++) { const v = d[i]!, u = d[i - 1]!; sum += v ** 2; n++; peak = Math.max(peak, Math.abs(v)); if (v > 0 !== u > 0) cross++; } }
  tap.disconnect(an);
  return { rms: Math.sqrt(sum / n), bright: (cross / n) * ctx.sampleRate, peak };
}, ms);
const held = (page: Page) => page.locator(".tfx-pad[aria-pressed=true]");

test("the pad bends the whole beat, records it, and leaves the song as it was", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openStudio(page, "beginner");
  await page.evaluate(() => { const pf = (window as any).__pulseforge; pf.useStudio.getState().setProject(pf.PROJECT_TEMPLATES.find((t: any) => t.id === "hyperpop").create()); });
  await goTo(page, "Beat");
  await page.getByRole("button", { name: "Touch FX" }).click();
  const pad = page.locator(".tfx-pad");
  await expect(pad).toHaveAttribute("aria-disabled", "false");
  await page.evaluate(async () => { const pf = (window as any).__pulseforge; pf.useStudio.getState().setPlayMode("song"); await pf.engine.play(); pf.engine.seek(384 * 20); });
  await page.waitForTimeout(600);
  const before = await hear(page);
  expect(before.rms).toBeGreaterThan(0.03);
  const undoBefore = await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().undoStack.length);
  const b = (await pad.boundingBox())!;
  // filter: bottom left is muffled
  await page.getByRole("radio", { name: "Filter" }).click();
  await page.mouse.move(b.x + b.width * 0.08, b.y + b.height * 0.9);
  await page.mouse.down();
  await expect(held(page)).toHaveCount(1);
  await page.waitForTimeout(150);
  const low = await hear(page);
  await page.mouse.move(b.x + b.width * 0.95, b.y + b.height * 0.9, { steps: 5 });
  await page.waitForTimeout(150);
  const high = await hear(page);
  await page.mouse.up();
  await expect(held(page)).toHaveCount(0);
  await page.waitForTimeout(200);
  const after = await hear(page);
  // tape stop: silence while held, music again when let go
  await page.getByRole("radio", { name: "Tape stop" }).click();
  await page.mouse.move(b.x + b.width * 0.9, b.y + b.height * 0.5);
  await page.mouse.down();
  await page.waitForTimeout(900);
  const stopped = await hear(page, 400);
  await page.mouse.up();
  await page.waitForTimeout(200);
  const back = await hear(page);
  report("touch-fx.json", "levels", { before, low, high, after, stopped, back });
  expect(low.bright).toBeLessThan(before.bright * 0.4);
  expect(high.bright).toBeGreaterThan(before.bright * 1.5);
  expect(after.bright).toBeGreaterThan(before.bright * 0.5);
  expect(stopped.rms).toBeLessThan(0.002);
  expect(back.rms).toBeGreaterThan(0.03);
  // nothing of this is in the song
  expect(await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().undoStack.length)).toBe(undoBefore);

  // by keyboard, held on, and recorded
  await page.getByRole("button", { name: "Rec", exact: true }).last().click();
  await pad.focus();
  await page.keyboard.press("Enter");
  await expect(held(page)).toHaveCount(1);
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(1300);
  await page.keyboard.press("Enter");
  await expect(held(page)).toHaveCount(0);
  await page.locator(".tfx .rec").click();
  await expect(page.locator(".tfx-take")).toContainText("Performance 1");
  const take = await page.evaluate(() => { const pf = (window as any).__pulseforge, a = pf.useStudio.getState().project.assets.at(-1), buf = pf.engine.getAssetBuffer(a.id); let peak = 0; for (const v of buf.getChannelData(0)) peak = Math.max(peak, Math.abs(v)); return { name: a.name, sec: buf.duration, channels: buf.numberOfChannels, peak }; });
  expect(take.channels).toBe(2);
  expect(take.sec).toBeGreaterThan(1.2);
  expect(take.peak).toBeGreaterThan(0.03);
  await page.getByRole("button", { name: "Chop it" }).click();
  await expect(page.getByRole("heading", { name: "Sample", exact: true })).toBeVisible();
  await expect(page.locator(".tfx")).toHaveCount(0);
});

test("on a phone: Sounds has its sounds, the top bar is two lines, and the pad works with a finger", async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage();
  page.setDefaultTimeout(12_000);
  for (const level of ["beginner", "intermediate", "expert"] as const) {
    await openStudio(page, level);
    const rows = await page.evaluate(() => { let rows = 0, bottom = -1; for (const r of [...document.querySelectorAll(".topbar > *")].map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height).sort((a, b) => a.top - b.top)) { if (r.top >= bottom - 4) rows++; bottom = Math.max(bottom, r.bottom); } return rows; });
    expect(rows, `${level}: rows in the top bar`).toBeLessThanOrEqual(2);
    await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
  }
  // Expert keeps Save in the ⋯ menu
  await page.getByRole("button", { name: "More transport options" }).tap();
  await page.locator(".tb-more-pop").getByRole("button", { name: "Save" }).tap();
  await expect(page.locator(".toast")).toContainText("saved");
  await page.evaluate(() => document.querySelector<HTMLElement>(".tb-more-scrim")?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  await goTo(page, "Sounds");
  const kick = page.locator(".library .tree-item").filter({ hasText: /^808 Kick/ }).first();
  await expect(kick).toBeVisible();
  const channels = () => page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.channels.length);
  const had = await channels();
  await kick.getByRole("button", { name: "+rack" }).tap();
  expect(await channels()).toBe(had + 1);
  await goTo(page, "Beat");
  await page.getByRole("button", { name: "Touch FX" }).tap();
  const box = (await page.locator(".tfx").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y).toBeGreaterThan(90);
  await expect(page.locator(".tfx-pad")).toHaveAttribute("aria-disabled", "false");
  await page.getByRole("button", { name: "Hold", exact: true }).tap();
  await page.locator(".tfx-pad").tap();
  await expect(held(page)).toHaveCount(1); // stays on: the finger has left
  await page.getByRole("button", { name: "Hold", exact: true }).tap();
  await expect(held(page)).toHaveCount(0);
  await page.context().close();
});

test("search finds sounds and your other songs, and adds or opens them", async ({ page }) => {
  await openStudio(page, "intermediate");
  await goTo(page, "Mix");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("marimba");
  await expect(page.locator(".palette .result").first()).toContainText("Marimba");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Melody", exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.channels.at(-1).name)).toContain("Marimba");
  await page.evaluate(async () => { const pf = (window as any).__pulseforge, p = pf.PROJECT_TEMPLATES[0].create(); await pf.saveProject({ ...p, name: "Zebra crossing" }); });
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("zebra");
  await expect(page.locator(".palette .result").first()).toContainText("Zebra crossing");
  await page.keyboard.press("Enter");
  await expect(page.locator(".proj-btn")).toContainText("Zebra");
});

test("a recording never lands in another song", async ({ page }) => {
  await openStudio(page, "beginner");
  const open = (id: string) => page.evaluate((t) => { const pf = (window as any).__pulseforge; pf.useStudio.getState().setProject(pf.PROJECT_TEMPLATES.find((x: any) => x.id === t).create()); }, id);
  await open("hyperpop");
  await goTo(page, "Beat");
  await page.getByRole("button", { name: "Touch FX" }).click();
  await expect(page.locator(".tfx-pad")).toHaveAttribute("aria-disabled", "false");
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().setPlayMode("song"));
  await page.locator(".tfx .rec").click();
  await page.waitForTimeout(1800);
  await open("synthwave");
  await expect(page.locator(".tfx-take")).toContainText("not in this song");
  expect(await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.assets.filter((a: any) => a.name.startsWith("Performance")).length)).toBe(0);
  await expect(page.getByRole("button", { name: "Chop it" })).toHaveCount(0);
  const file = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save WAV" }).click();
  expect((await file).suggestedFilename()).toContain("Performance 1");
});

test("on a phone, what the sliding tools open is not cut to their line", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStudio(page, "intermediate");
  await page.evaluate(() => { const pf = (window as any).__pulseforge; pf.useStudio.getState().setProject(pf.PROJECT_TEMPLATES.find((t: any) => t.id === "hyperpop").create()); });
  /** the parts of the page that would clip or fade an open window */
  const clippedBy = (sel: string) => page.evaluate((q) => { const out: string[] = []; for (let e = document.querySelector(q)?.parentElement; e && e !== document.body; e = e.parentElement) { const s = getComputedStyle(e); if (s.maskImage !== "none" || s.overflowX !== "visible" || s.transform !== "none" || s.filter !== "none") out.push(e.className); } return out; }, sel);
  await goTo(page, "Song");
  await page.getByRole("button", { name: "Song blueprint" }).click();
  await expect(page.getByRole("heading", { name: "Song Blueprints" })).toBeVisible();
  expect(await clippedBy(".modal-backdrop")).toEqual([]);
  await page.locator(".groove-card").first().click();
  await expect(page.locator(".modal-backdrop")).toHaveCount(0);
  await goTo(page, "Melody");
  await page.locator(".pr-toolbar").getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Edit notes" })).toBeVisible();
  expect(await clippedBy("[role=dialog][aria-label='Edit notes']")).toEqual([]);
});
