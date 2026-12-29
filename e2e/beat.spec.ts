/** Programming drums on the Beat page: painting, selecting, the graph, keys, polymeter, choke. */
import { test, expect, type Locator, type Page } from "@playwright/test";
import { goTo, openStudio } from "./helpers";

type Step = { index: number; velocity: number; ratchet?: number; pitch?: number; probability: number; every?: [number, number] };

/** A fresh song with these drums and an open Beat page. */
async function beat(page: Page, roles: string[], lengthSteps = 16, level: "beginner" | "intermediate" | "expert" = "expert") {
  await openStudio(page, level);
  await page.evaluate(({ roles, lengthSteps }) => {
    const pf = (window as any).__pulseforge, st = pf.useStudio.getState();
    st.update((p: any) => ({
      ...p, clips: [], tracks: [],
      channels: roles.map((r: string, i: number) => ({ id: `c${i}`, name: r, color: "#4cc2ff", instrument: { type: "drum-sound", kitId: "trap-808", soundId: `trap-808/${r}` }, volumeDb: 0, pan: 0, muted: false, soloed: false, mixerChannelId: null })),
      patterns: [{ id: "p", name: "P", color: "#fff", lengthSteps, swing: 0, steps: {}, notes: {} }],
    }));
    st.select({ patternId: "p", channelId: "c0" });
  }, { roles, lengthSteps });
  await goTo(page, "Beat");
  await expect(page.locator(".rack-row[data-ch]")).toHaveCount(roles.length);
}
const steps = (page: Page, ch = "c0"): Promise<Step[]> => page.evaluate((id) => (window as any).__pulseforge.useStudio.getState().project.patterns[0].steps[id] ?? [], ch);
const on = async (page: Page, ch = "c0") => (await steps(page, ch)).map((s) => s.index);
const write = (page: Page, ch: string, at: number[]) => page.evaluate(({ ch, at }) => (window as any).__pulseforge.useStudio.getState().dispatch({ type: "setSteps", patternId: "p", channelId: ch, steps: at.map((index) => ({ index, velocity: 0.8, probability: 1, micro: 0 })) }), { ch, at });
const undos = (page: Page): Promise<number> => page.evaluate(() => (window as any).__pulseforge.useStudio.getState().undoStack.length);
const undo = (page: Page) => page.evaluate(() => (window as any).__pulseforge.useStudio.getState().undo());
const cell = (page: Page, ch: string, i: number) => page.locator(`.rack-row[data-ch="${ch}"] [data-i="${i}"]`);
async function drag(page: Page, a: Locator, b: Locator, o: { button?: "left" | "right"; key?: string; moves?: number } = {}) {
  const [p, q] = [(await a.boundingBox())!, (await b.boundingBox())!];
  if (o.key) await page.keyboard.down(o.key);
  await page.mouse.move(p.x + p.width / 2, p.y + p.height / 2);
  await page.mouse.down({ button: o.button });
  await page.mouse.move(q.x + q.width / 2, q.y + q.height / 2, { steps: o.moves ?? 3 });
  await page.mouse.up({ button: o.button });
  if (o.key) await page.keyboard.up(o.key);
}

test("paint, erase, copy and reorder by dragging; one undo per drag", async ({ page }) => {
  await beat(page, ["kick", "snare", "hat-closed"]);
  const before = await undos(page);
  await drag(page, cell(page, "c0", 2), cell(page, "c0", 9)); // 3 moves over 8 cells: none may be skipped
  expect(await on(page)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
  expect(await undos(page)).toBe(before + 1);
  await drag(page, cell(page, "c0", 4), cell(page, "c0", 6)); // starts on a lit step: erases
  expect(await on(page)).toEqual([2, 3, 7, 8, 9]);
  await drag(page, cell(page, "c0", 7), cell(page, "c0", 8), { button: "right" });
  expect(await on(page)).toEqual([2, 3, 9]);
  await expect(page.locator(".step-pop")).toHaveCount(0);
  await undo(page);
  expect(await on(page)).toEqual([2, 3, 7, 8, 9]);

  await drag(page, cell(page, "c0", 0), cell(page, "c2", 0), { key: "Alt" });
  expect(await on(page, "c2")).toEqual([2, 3, 7, 8, 9]);
  await drag(page, page.locator('.rack-row[data-ch="c2"] .chan-color'), page.locator('.rack-row[data-ch="c0"] .chan-color'));
  expect(await page.locator(".rack-row[data-ch]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.ch))).toEqual(["c2", "c0", "c1"]);
});

test("right-click edits all selected steps; copy, paste, nudge, delete", async ({ page }) => {
  await beat(page, ["kick", "snare"]);
  await write(page, "c0", [0, 2, 4, 8]);
  await cell(page, "c0", 0).click({ button: "right" });
  await expect(page.locator(".step-pop")).toContainText("Step 1");
  await page.keyboard.press("Escape");
  await expect(page.locator(".step-pop")).toHaveCount(0);

  await cell(page, "c0", 0).click({ modifiers: ["Shift"] });
  await cell(page, "c0", 4).click({ modifiers: ["Shift"] });
  expect(await on(page)).toEqual([0, 2, 4, 8]); // selecting changes nothing
  await expect(page.locator(".step.sel")).toHaveCount(5);
  await cell(page, "c0", 2).click({ button: "right" });
  const pop = page.locator(".step-pop");
  await pop.getByRole("radio", { name: "3", exact: true }).click();
  await pop.getByLabel("Pitch").fill("-5");
  await pop.getByLabel("Plays").selectOption("2:4");
  await pop.getByRole("button", { name: "Done" }).click();
  expect((await steps(page)).map((s) => [s.index, s.ratchet, s.pitch, s.every?.join(":")])).toEqual([[0, 3, -5, "2:4"], [2, 3, -5, "2:4"], [4, 3, -5, "2:4"], [8, undefined, undefined, undefined]]);
  await expect(cell(page, "c0", 0).locator(".mk-roll, .mk-pitch, .mk-every")).toHaveCount(3);

  await page.keyboard.press("Control+c");
  await page.getByRole("button", { name: "Move selection later" }).click();
  expect(await on(page)).toEqual([1, 3, 5, 8]);
  await page.keyboard.press("Delete");
  expect(await on(page)).toEqual([8]);
  await cell(page, "c1", 10).click({ modifiers: ["Shift"] }); // stretches the selection over both rows…
  await page.keyboard.press("Escape");
  await expect(page.locator(".step.sel")).toHaveCount(0);
  await cell(page, "c1", 10).click({ modifiers: ["Shift"] });
  await page.keyboard.press("Control+v");
  expect((await steps(page, "c1")).map((s) => [s.index, s.ratchet])).toEqual([[10, 3], [12, 3], [14, 3]]);
  // Select mode does it without a key
  await page.getByRole("radio", { name: "Select", exact: true }).click();
  await drag(page, cell(page, "c0", 6), cell(page, "c1", 12));
  await expect(page.locator(".step.sel")).toHaveCount(14);
  expect(await on(page)).toEqual([8]);
});

test("the graph draws values across steps in one undo step", async ({ page }) => {
  await beat(page, ["kick", "hat-closed"]);
  await write(page, "c0", [0, 4, 8, 12]);
  const slots = page.locator(".lane-slot");
  const box = async (i: number) => (await slots.nth(i).boundingBox())!;
  /** where a slot is once it has stopped moving */
  const still = async (i: number) => { for (let was = await box(i); ;) { await page.waitForTimeout(50); const now = await box(i); if (now.x === was.x && now.y === was.y) return now; was = now; } };
  const draw = async (from: number, y0: number, to: number, y1: number) => {
    const a = await still(from), b = await box(to);
    await page.mouse.move(a.x + a.width / 2, a.y + a.height * (1 - y0));
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height * (1 - y1), { steps: 6 });
    await page.mouse.up();
  };
  const before = await undos(page);
  await draw(0, 0.98, 12, 0.2);
  const v = (await steps(page)).map((s) => s.velocity);
  expect(v).toHaveLength(4);
  for (let i = 1; i < 4; i++) expect(v[i]!).toBeLessThan(v[i - 1]! - 0.1);
  expect(await undos(page)).toBe(before + 1);
  await undo(page);
  expect((await steps(page)).map((s) => s.velocity)).toEqual([0.8, 0.8, 0.8, 0.8]);
  const roll = page.getByRole("radio", { name: "Roll", exact: true });
  await roll.click();
  await expect(roll).toBeChecked(); // the graph shows rolls now
  await draw(4, 0.4, 4, 0.45);
  expect((await steps(page)).map((s) => s.ratchet)).toEqual([undefined, 3, undefined, undefined]);
  // the graph stands exactly under the grid
  expect(Math.abs((await box(12)).x - (await cell(page, "c0", 12).boundingBox())!.x)).toBeLessThan(1.5);
});

test("the grid works from the keyboard, and Space still plays after a click", async ({ page }) => {
  await beat(page, ["kick", "snare"]);
  await cell(page, "c0", 5).click();
  expect(await on(page)).toEqual([5]);
  await page.keyboard.press("Space");
  await expect.poll(() => page.evaluate(() => (window as any).__pulseforge.engine.playing)).toBe(true);
  expect(await on(page)).toEqual([5]); // it played, it did not toggle
  await page.keyboard.press("Space");
  await expect.poll(() => page.evaluate(() => (window as any).__pulseforge.engine.playing)).toBe(false);

  await expect(page.locator('.steps [tabindex="0"]')).toHaveCount(1);
  await cell(page, "c0", 0).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, "c1", 1)).toBeFocused();
  await expect(page.locator('.steps [tabindex="0"]')).toHaveCount(1);
  await page.keyboard.press("Space");
  expect(await on(page, "c1")).toEqual([1]);
  expect(await page.evaluate(() => (window as any).__pulseforge.engine.playing)).toBe(false);
  await page.keyboard.press("-");
  await expect(cell(page, "c1", 1)).toHaveAttribute("aria-label", "snare, step 2, on, 80%");
  await expect(cell(page, "c1", 1)).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Enter");
  await expect(cell(page, "c1", 1)).toHaveAttribute("aria-label", "snare, step 2, off");
  await page.keyboard.press("End");
  await expect(cell(page, "c1", 15)).toBeFocused();
});

test("a row with its own length loops inside the pattern", async ({ page }) => {
  await beat(page, ["kick", "cowbell"], 16, "intermediate");
  await write(page, "c1", [0, 14]);
  const len = page.locator('.rack-row[data-ch="c1"]').getByLabel("cowbell length in steps");
  await len.fill("6");
  expect(await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.patterns[0].channelLengths)).toEqual({ c1: 6 });
  await expect(page.locator('.rack-row[data-ch="c1"] .step.ghost')).toHaveCount(10);
  await expect(page.locator('.rack-row[data-ch="c1"] .step.ghost.on')).toHaveCount(2); // steps 7 and 13 repeat step 1
  await cell(page, "c1", 8).click(); // a repeat stands for its step
  expect(await on(page, "c1")).toEqual([0, 2, 14]);
  await len.fill("16");
  await expect(page.locator('.rack-row[data-ch="c1"] .step.ghost')).toHaveCount(0);
  await expect(cell(page, "c1", 14)).toHaveAttribute("aria-pressed", "true"); // nothing was lost
});

test("hats: new ones cut each other, saved ones only when asked; fills and search", async ({ page }) => {
  await beat(page, ["hat-closed", "hat-open"]);
  const groups = () => page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.channels.map((c: any) => c.chokeGroup ?? 0));
  expect(await groups()).toEqual([0, 0]);
  await page.getByRole("button", { name: "Hats cut each other" }).click();
  expect(await groups()).toEqual([1, 1]);
  await expect(page.getByRole("button", { name: "Hats cut each other" })).toHaveCount(0);

  await beat(page, ["kick", "hat-closed"]);
  await page.getByRole("button", { name: "+ Add Channel" }).click();
  await page.getByLabel("Search sounds and instruments").fill("trap open hat");
  await expect(page.locator(".add-channel .add-list button")).toHaveCount(1);
  await page.locator(".add-channel .add-list button").click();
  expect(await groups()).toEqual([0, 1, 1]);

  await page.getByRole("button", { name: "kick options" }).click();
  const menu = page.locator(".chan-menu");
  await menu.getByLabel("Fill offset").fill("3");
  await menu.getByRole("button", { name: "Fill every 4 steps" }).click();
  expect(await on(page)).toEqual([2, 6, 10, 14]);
  await menu.getByLabel("Cuts off").selectOption("2");
  expect((await groups())[0]).toBe(2);
  await menu.getByRole("button", { name: "Clear steps" }).click();
  expect(await on(page)).toEqual([]);
  await expect(menu).toHaveCount(0);
});

test("a big pattern: one edit redraws one row, fast clicks all count, the view follows the playhead", async ({ page }) => {
  await beat(page, Array.from({ length: 24 }, (_, i) => ["kick", "snare", "hat-closed", "perc"][i % 4]!), 64);
  const r = await page.evaluate(async () => {
    const pf = (window as any).__pulseforge;
    const frame = () => new Promise((f) => requestAnimationFrame(() => requestAnimationFrame(f)));
    await frame();
    const step = (i: number) => document.querySelector<HTMLElement>(`.rack-row[data-ch="c5"] [data-i="${i}"]`)!;
    const n0 = pf.rackRenders.rows;
    step(9).click();
    await frame();
    const one = pf.rackRenders.rows - n0;
    for (let k = 0; k < 41; k++) step(20).click(); // 41 toggles in one go: must end on
    for (let k = 0; k < 40; k++) step(21).click(); // 40: must end off
    await frame();
    return { one, on: pf.useStudio.getState().project.patterns[0].steps.c5.map((s: any) => s.index) };
  });
  console.log(`rows redrawn for one toggle in 24 x 64: ${r.one}`);
  expect(r.one).toBeGreaterThan(0);
  expect(r.one).toBeLessThanOrEqual(2);
  expect(r.on).toEqual([9, 20]);

  const rack = page.locator(".rack");
  await expect(page.locator(".mini-map")).toBeVisible();
  await page.locator(".mini-map").scrollIntoViewIfNeeded();
  const map = (await page.locator(".mini-map").boundingBox())!;
  await page.mouse.click(map.x + map.width - 4, map.y + map.height / 2);
  await expect(cell(page, "c0", 63)).toBeInViewport();
  await rack.evaluate((el) => { el.scrollLeft = 0; });
  // step 60 plays: the page turns to it, and playing redraws no rows
  const redrawn = await page.evaluate(async () => {
    const pf = (window as any).__pulseforge;
    const n = pf.rackRenders.rows;
    pf.usePlayhead.setState({ playing: true, ticks: 60 * 24 });
    const lit = document.querySelectorAll('.step.playing[data-i="60"]').length;
    return { lit, rows: pf.rackRenders.rows - n };
  });
  expect(redrawn).toEqual({ lit: 24, rows: 0 });
  await expect.poll(() => rack.evaluate((el) => el.scrollLeft)).toBeGreaterThan(200);
});

for (const width of [1440, 1024, 390]) {
  test(`nothing pokes out at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await beat(page, ["kick", "snare", "hat-closed"], 64, width === 390 ? "beginner" : "expert");
    await write(page, "c0", [0, 4]);
    if (width === 390) await page.getByRole("button", { name: "Graph" }).click();
    const inside = async (sel: string) => {
      const bad = await page.locator(sel).evaluateAll((els) => els.flatMap((e) => { const r = e.getBoundingClientRect(); return r.width && (r.left < -1 || r.right > innerWidth + 1) ? [`${e.className || e.tagName} ${Math.round(r.left)}..${Math.round(r.right)}`] : []; }));
      expect(bad, sel).toEqual([]);
    };
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await page.locator(".rack").evaluate((el) => { el.scrollLeft = 300; });
    await inside(".rack-toolbar *, .mini-map-row *, .rack-chan, .rack-chan button, .lane-head button");
    // inside the pinned column nothing is squeezed out of its box
    expect(await page.locator(".rack-chan").evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1 || [...e.querySelectorAll("button, input, .chan-name")].some((c) => { const r = c.getBoundingClientRect(); return r.width && r.right > e.getBoundingClientRect().right; })).length)).toBe(0);
    await page.locator('[aria-label="kick options"]').click();
    await inside(".chan-menu, .chan-menu *");
    await page.keyboard.press("Escape");
    await page.locator(".rack").evaluate((el) => { el.scrollLeft = 0; });
    await cell(page, "c0", 0).click({ button: "right" });
    await inside(".step-pop, .step-pop *");
    await page.locator(".step-pop").getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: "+ Add Channel" }).click();
    await inside(".add-channel, .add-channel button, .add-channel input");
  });
}
