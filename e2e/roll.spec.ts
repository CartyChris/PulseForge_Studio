/** Piano roll with a real mouse, keyboard and touch: every tool writes what it shows, in one undo step. */
import { test, expect, type Page } from "@playwright/test";
import { goTo, openStudio, report } from "./helpers";

type N = { id?: string; pitch: number; startTick: number; lengthTicks: number; velocity?: number; pan?: number; probability?: number; muted?: boolean; slide?: boolean };
const chord = (ps: number[], startTick: number, lengthTicks = 192): N[] => ps.map((pitch) => ({ pitch, startTick, lengthTicks }));

/** One synth part with these notes, in C minor, on the Melody page. */
async function part(page: Page, notes: N[], steps = 64, level: "beginner" | "intermediate" | "expert" = "expert"): Promise<void> {
  await openStudio(page, level);
  await page.evaluate(({ notes, steps }) => {
    const s = (window as any).__pulseforge.useStudio.getState();
    const base = s.project;
    const synth = { id: "roll-ch", name: "Test lead", color: "#3ec6ff", instrument: { type: "synth", synthId: "epiano", presetId: "ep-warm", params: {} }, volumeDb: -6, pan: 0, muted: false, soloed: false, mixerChannelId: null };
    const list = notes.map((n: any, i: number) => ({ id: `n${i}`, velocity: 0.8, pan: 0, probability: 1, ...n }));
    s.setProject({ ...base, key: "C", scale: "minor", channels: [synth, ...base.channels], patterns: [{ id: "roll-pat", name: "Roll test", color: "#4cc2ff", lengthSteps: steps, steps: {}, notes: { "roll-ch": list }, swing: 0 }, ...base.patterns] });
  }, { notes, steps });
  await goTo(page, "Melody");
  await expect(page.locator("canvas.roll-canvas")).toBeVisible();
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().select({ patternId: "roll-pat", channelId: "roll-ch", noteIds: [] }));
  await expect(page.locator("canvas.roll-canvas")).toHaveAttribute("data-drawn", /\d/);
}
const state = (page: Page) => page.evaluate(() => {
  const s = (window as any).__pulseforge.useStudio.getState();
  const notes = [...s.project.patterns.find((p: any) => p.id === "roll-pat").notes["roll-ch"]].sort((a: any, b: any) => a.startTick - b.startTick || a.pitch - b.pitch);
  return { notes: notes as Required<N>[], undo: s.undoStack.length as number, selected: s.selection.noteIds as string[], zoom: s.zoom.pianoRoll as number };
});
/** Screen position of a moment and pitch, scrolling it into view first. */
async function at(page: Page, tick: number, pitch: number, scroll = false): Promise<[number, number]> {
  return page.evaluate(async ({ tick, pitch, scroll }) => {
    const c = document.querySelector<HTMLCanvasElement>("canvas.roll-canvas")!, body = document.querySelector<HTMLElement>(".pr-body")!;
    const k = (window as any).__pulseforge.useStudio.getState().zoom.pianoRoll, rowH = Number(c.dataset.rowH), y = (108 - pitch + 0.5) * rowH;
    const r = c.getBoundingClientRect();
    if (scroll) { body.scrollLeft = Math.max(0, tick * k - 60); body.scrollTop = y - r.height / 2; await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))); }
    return [r.left + 56 + tick * k - body.scrollLeft, r.top + y - body.scrollTop] as [number, number];
  }, { tick, pitch, scroll });
}
async function drag(page: Page, from: [number, number], to: [number, number], steps = 8): Promise<void> {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps });
  await page.mouse.up();
}
const undo = (page: Page) => page.keyboard.press("Control+z");
const chosen = (page: Page) => expect(page.locator("canvas.roll-canvas"));

test("paint, knife, marquee, mute, slide and right-drag: each stroke is one undo step", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await part(page, []);
  await at(page, 0, 72, true);

  // the keys, the row and a note really are on the canvas
  await page.mouse.click(...(await at(page, 0, 72)));
  const colour = async (tick: number, pitch: number) => {
    const [x, y] = await at(page, tick, pitch);
    await page.waitForTimeout(60);
    return page.evaluate(({ x, y }) => {
      const c = document.querySelector<HTMLCanvasElement>("canvas.roll-canvas")!, r = c.getBoundingClientRect(), k = c.width / r.width;
      return [...c.getContext("2d")!.getImageData((x - r.left) * k, (y - r.top) * k, 1, 1).data].slice(0, 3);
    }, { x, y });
  };
  const lit = await colour(30, 72), empty = await colour(200, 72);
  expect(lit[0]! - empty[0]!).toBeGreaterThan(80);
  await undo(page);
  expect((await state(page)).notes).toHaveLength(0);

  await page.keyboard.press("d");
  await chosen(page).toHaveAttribute("data-tool", "paint");
  await drag(page, await at(page, 4, 72), await at(page, 380, 72), 3); // three jumps: no gaps may be left between them
  let s = await state(page);
  expect(s.notes.map((n) => [n.pitch, n.startTick, n.lengthTicks])).toEqual([0, 48, 96, 144, 192, 240, 288, 336].map((t) => [72, t, 48]));
  expect(s.undo).toBe(1);
  await undo(page);
  expect((await state(page)).notes).toHaveLength(0);

  // three long notes cut by one slanted stroke, then put back together
  await page.keyboard.press("p");
  await page.getByLabel("New note length").selectOption("384");
  for (const p of [76, 74, 72]) await page.mouse.click(...(await at(page, 2, p)));
  s = await state(page);
  expect(s.notes.map((n) => [n.pitch, n.startTick, n.lengthTicks])).toEqual([[72, 0, 384], [74, 0, 384], [76, 0, 384]]);
  expect(s.undo).toBe(3);
  await page.keyboard.press("k");
  const [kx, ky] = await at(page, 96, 77), [lx, ly] = await at(page, 288, 71);
  await drag(page, [kx, ky], [lx, ly]);
  s = await state(page);
  expect(s.notes).toHaveLength(6);
  expect(s.undo).toBe(4);
  const cut = (pitch: number) => s.notes.filter((n) => n.pitch === pitch)[1]!.startTick;
  expect(cut(76)).toBeLessThan(cut(74));
  expect(cut(74)).toBeLessThan(cut(72));
  expect(s.notes.every((n) => n.startTick % 24 === 0)).toBe(true);
  await page.keyboard.press("Escape");
  await page.keyboard.press("g"); // glue
  s = await state(page);
  expect(s.notes.map((n) => n.lengthTicks)).toEqual([384, 384, 384]);
  expect(s.undo).toBe(5);

  // a box around two of the three
  await page.keyboard.press("b");
  await drag(page, await at(page, 420, 77), await at(page, 100, 74));
  s = await state(page);
  expect(s.notes.filter((n) => s.selected.includes(n.id)).map((n) => n.pitch)).toEqual([74, 76]);
  expect(s.undo).toBe(5); // selecting is not an edit

  // mute by sweeping over all three, then bring them back
  await page.keyboard.press("x");
  await drag(page, await at(page, 50, 76), await at(page, 60, 72), 12);
  s = await state(page);
  expect(s.notes.map((n) => !!n.muted)).toEqual([true, true, true]);
  expect(s.undo).toBe(6);

  await page.keyboard.press("s");
  await page.mouse.click(...(await at(page, 480, 79)));
  s = await state(page);
  expect(s.notes.find((n) => n.pitch === 79)?.slide).toBe(true);

  // right-button drag erases what it touches
  await page.mouse.move(...(await at(page, 50, 76)));
  await page.mouse.down({ button: "right" });
  await page.mouse.move(...(await at(page, 60, 72)), { steps: 12 });
  await page.mouse.up({ button: "right" });
  s = await state(page);
  expect(s.notes.map((n) => n.pitch)).toEqual([79]);
  expect(s.undo).toBe(8);

  // Esc in the middle of a drag drops it
  await page.mouse.move(...(await at(page, 490, 79)));
  await page.mouse.down();
  await page.mouse.move(...(await at(page, 700, 84)), { steps: 4 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  s = await state(page);
  expect([s.notes[0]!.pitch, s.notes[0]!.startTick, s.undo]).toEqual([79, 480, 8]);
});

test("drum channels get no slide tool", async ({ page }) => {
  await part(page, []);
  await expect(page.getByRole("radio", { name: "Slide", exact: true })).toBeVisible();
  await page.evaluate(() => {
    const s = (window as any).__pulseforge.useStudio.getState();
    s.select({ channelId: s.project.channels.find((c: any) => c.instrument.type === "drum-sound").id });
  });
  await expect(page.getByRole("radio", { name: "Slide", exact: true })).toHaveCount(0);
});

test("Stay in key: drawing and dragging land on the scale; folding shows only its rows", async ({ page }) => {
  await part(page, []);
  await at(page, 0, 66, true);
  await page.mouse.click(...(await at(page, 2, 66)));
  expect((await state(page)).notes[0]!.pitch).toBe(66); // free: F# is allowed
  await undo(page);
  await page.getByRole("button", { name: "Stay in key" }).click();
  const [x, y] = await at(page, 98, 66);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(...(await at(page, 98, 71)), { steps: 6 });
  await page.mouse.up();
  const s = await state(page);
  expect(s.notes).toHaveLength(1);
  expect([0, 2, 3, 5, 7, 8, 10]).toContain(s.notes[0]!.pitch % 12); // C minor
  expect(s.notes[0]!.pitch).toBeGreaterThan(66);
  expect(s.undo).toBe(1); // drawn and dragged in one go
  const all = await page.evaluate(() => document.querySelector(".pr-body")!.scrollHeight);
  await page.getByLabel("Rows").selectOption("scale");
  await expect.poll(() => page.evaluate(() => document.querySelector(".pr-body")!.scrollHeight)).toBeLessThan(all * 0.65);
});

test("edit panel: the preview shows but writes nothing; Apply is one undo step", async ({ page }) => {
  await part(page, [{ pitch: 60, startTick: 7, lengthTicks: 40 }, { pitch: 62, startTick: 55, lengthTicks: 40 }, { pitch: 63, startTick: 100, lengthTicks: 40 }]);
  const before = await state(page);
  await page.keyboard.press("Shift+Q");
  const panel = page.getByRole("dialog", { name: "Quantize" });
  await expect(panel).toBeVisible();
  await panel.getByLabel("Strength").fill("0.5");
  await panel.getByLabel("Strength").fill("1");
  expect(await state(page)).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  expect(await state(page)).toEqual(before);
  await page.keyboard.press("Shift+Q");
  await panel.getByRole("button", { name: "Apply" }).click();
  const s = await state(page);
  expect(s.notes.map((n) => n.startTick)).toEqual([0, 48, 96]);
  expect(s.undo).toBe(before.undo + 1);
  // every item of the Edit menu runs without breaking the part
  for (const item of ["Voice lead", "Double speed", "Reverse", "Mirror in key", "Up a scale step", "Legato", "Add 7ths", "Roll"]) {
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("dialog", { name: "Edit notes" }).getByRole("button", { name: item, exact: true }).click();
  }
  const end = await state(page);
  expect(end.notes.length).toBe(12);
  expect(end.notes.every((n) => Number.isInteger(n.pitch) && n.lengthTicks >= 1 && n.startTick >= 0)).toBe(true);
  await expect(page.locator(".page-crash")).toHaveCount(0);
});

test("chord strip: names in the song's spelling, click selects, drag moves, + adds a chord that fits", async ({ page }) => {
  await part(page, [...chord([60, 63, 67, 70], 0), ...chord([58, 63, 67], 192), ...chord([57, 60, 65], 384)]);
  await expect(page.locator(".roll-chord:not(.add)")).toHaveText(["Cm7", "Eb/Bb", "F/A"]);
  await page.getByRole("button", { name: "Chord Eb/Bb, bar 1 beat 3" }).click();
  let s = await state(page);
  expect(s.notes.filter((n) => s.selected.includes(n.id)).map((n) => n.pitch)).toEqual([58, 63, 67]);
  const box = (await page.getByRole("button", { name: /Chord F\/A/ }).boundingBox())!;
  await drag(page, [box.x + 10, box.y + 8], [box.x + 10 + 96 * s.zoom, box.y + 8]);
  s = await state(page);
  expect(s.notes.filter((n) => n.startTick === 480).map((n) => n.pitch)).toEqual([57, 60, 65]);
  expect(s.undo).toBe(1);
  await undo(page);
  await page.getByRole("button", { name: /^Add a chord at/ }).click();
  const pal = page.getByRole("dialog", { name: /Chord at bar 2 beat 3/ });
  await pal.getByRole("button", { name: /^Add Ab/ }).click();
  s = await state(page);
  expect(s.notes.filter((n) => n.startTick === 576).map((n) => n.pitch % 12).sort((a, b) => a - b)).toEqual([0, 3, 8]);
  await expect(page.locator(".roll-chord:not(.add)")).toHaveText(["Cm7", "Eb/Bb", "F/A", /^Ab/]);
  await page.keyboard.press("Escape");
});

test("lanes: freehand and straight lines set velocity and chance, selected notes first", async ({ page }) => {
  await part(page, [0, 48, 96, 144, 192].map((t) => ({ pitch: 60, startTick: t, lengthTicks: 40, velocity: 0.5 })));
  const lane = (await page.locator(".roll-lane canvas").boundingBox())!;
  const k = (await state(page)).zoom;
  const p = (tick: number, h: number): [number, number] => [lane.x + tick * k, lane.y + 86 - h * 82];
  await page.keyboard.down("Shift");
  await drag(page, p(0, 0.2), p(192, 1));
  await page.keyboard.up("Shift");
  let s = await state(page);
  s.notes.forEach((n, i) => expect(n.velocity).toBeCloseTo(0.2 + i * 0.2, 1));
  expect(s.undo).toBe(1);
  await page.getByLabel("Lane mode").selectOption("chance");
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().select({ noteIds: ["n1", "n2"] }));
  await drag(page, p(48, 0.4), p(192, 0.4), 6); // starts on a selected note: only the selection changes
  s = await state(page);
  expect(s.notes.map((n) => +n.probability.toFixed(1))).toEqual([1, 0.4, 0.4, 1, 1]);
  expect(s.undo).toBe(2);
});

test("fit, zoom around the pointer, and a 2,500-note part that only draws what you see", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await part(page, Array.from({ length: 2500 }, (_, i) => ({ pitch: 48 + ((i * 7) % 36), startTick: (i % 250) * 24, lengthTicks: 20 })), 256);
  const drawn = () => page.evaluate(() => Number(document.querySelector<HTMLCanvasElement>("canvas.roll-canvas")!.dataset.drawn));
  await at(page, 0, 60, true);
  const some = await drawn();
  expect(some).toBeGreaterThan(20);
  expect(some).toBeLessThan(900);
  /** how long one repaint takes, over 40 of them while scrolling */
  const paintMs = () => page.evaluate(async () => {
    const body = document.querySelector<HTMLElement>(".pr-body")!, c = document.querySelector<HTMLCanvasElement>("canvas.roll-canvas")!;
    const ms: number[] = [];
    for (let i = 0; i < 40; i++) { body.scrollLeft += i % 20 < 10 ? 40 : -40; body.scrollTop += i % 2 ? 6 : -6; await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))); ms.push(Number(c.dataset.ms)); }
    ms.sort((a, b) => a - b);
    return { median: ms[20]!, worst: ms[39]! };
  });
  const scrolling = await paintMs();

  const [x, y] = await at(page, 1200, 60, true);
  await page.mouse.move(x, y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -240);
  await page.keyboard.up("Control");
  await expect.poll(async () => (await state(page)).zoom).toBeGreaterThan(1.6);
  const [x2, y2] = await at(page, 1200, 60);
  expect(Math.abs(x2 - x)).toBeLessThan(3); // the moment under the pointer stayed there
  expect(Math.abs(y2 - y)).toBeLessThan(3);

  await page.keyboard.press("f");
  await expect.poll(drawn).toBe(2500);
  const fits = await page.evaluate(() => { const b = document.querySelector<HTMLElement>(".pr-body")!; return { left: b.scrollLeft, w: b.clientWidth - 56, k: (window as any).__pulseforge.useStudio.getState().zoom.pianoRoll }; });
  expect(fits.left).toBe(0);
  expect(fits.k * 256 * 24).toBeLessThanOrEqual(fits.w);
  expect(fits.k * 256 * 24).toBeGreaterThan(fits.w * 0.85);
  const everything = await paintMs();
  report("roll.json", "paint", { drawnWhenZoomedIn: some, scrolling, all2500: everything });
  expect(scrolling.median).toBeLessThan(8); // half of a 60 fps frame
  expect(everything.median).toBeLessThan(16);
});

test("the view follows the playhead, and each pattern remembers where you were", async ({ page }) => {
  await part(page, [{ pitch: 84, startTick: 0, lengthTicks: 48 }, { pitch: 60, startTick: 600, lengthTicks: 48 }]);
  const scroll = () => page.evaluate(() => { const b = document.querySelector(".pr-body")!; return [Math.round(b.scrollLeft), Math.round(b.scrollTop)]; });
  const [x, y] = await at(page, 0, 84);
  const box = (await page.locator("canvas.roll-canvas").boundingBox())!;
  expect(x > box.x && y > box.y && y < box.y + box.height).toBe(true); // opened on the notes
  await at(page, 700, 50, true);
  const mine = await scroll();
  await page.getByLabel("Pattern", { exact: true }).selectOption({ index: 1 });
  await expect.poll(scroll).not.toEqual(mine);
  await page.getByLabel("Pattern", { exact: true }).selectOption({ index: 0 });
  await expect.poll(async () => { const s = await scroll(); return Math.abs(s[0]! - mine[0]!) + Math.abs(s[1]! - mine[1]!); }).toBeLessThan(16);

  await at(page, 0, 72, true);
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().setZoom("pianoRoll", 5));
  await page.evaluate(() => { document.querySelector(".pr-body")!.scrollLeft = 0; });
  await page.click('button[aria-label="Play or pause"]');
  await expect.poll(async () => (await scroll())[0], { timeout: 15000 }).toBeGreaterThan(400);
  await page.click('button[aria-label="Stop"]');
});

test("keyboard only: move the cursor, add, move, resize; every step is spoken", async ({ page }) => {
  await part(page, []);
  const grid = page.locator("canvas.roll-canvas");
  await expect(grid).toHaveAttribute("aria-label", /Piano roll: Test lead/);
  await grid.focus();
  const said = page.locator(".piano-roll [role=status]");
  await page.keyboard.press("ArrowUp");
  await expect(said).toHaveText(/^[A-G]( flat| sharp)? \d, bar 1 beat 1$/);
  for (let i = 0; i < 20 && !/^C sharp 4|^D flat 4/.test((await said.textContent())!); i++) await page.keyboard.press("ArrowUp");
  for (let i = 0; i < 40 && !/^D flat 4/.test((await said.textContent())!); i++) await page.keyboard.press("ArrowDown");
  await expect(said).toHaveText("D flat 4, bar 1 beat 1");
  for (let i = 0; i < 16; i++) await page.keyboard.press("ArrowRight");
  await expect(said).toHaveText("D flat 4, bar 2 beat 1");
  await page.keyboard.press("Enter");
  expect((await state(page)).notes.map((n) => [n.pitch, n.startTick])).toEqual([[61, 384]]);
  await page.keyboard.press("Enter"); // pick it up
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  const s = await state(page);
  expect(s.notes.map((n) => [n.pitch, n.startTick, n.lengthTicks])).toEqual([[62, 408, 72]]);
  await expect(said).toHaveText("D 4, length 0.75 beats");
});

test("two fingers pan and zoom, and draw nothing", async ({ browser }) => {
  const ctx = await browser.newContext({ hasTouch: true, deviceScaleFactor: 2.5, viewport: { width: 900, height: 900 }, baseURL: "http://127.0.0.1:7802" });
  const page = await ctx.newPage();
  await part(page, chord([60, 64, 67], 0), 128, "intermediate");
  const sharp = await page.evaluate(() => { const c = document.querySelector<HTMLCanvasElement>("canvas.roll-canvas")!; return c.width / c.getBoundingClientRect().width; });
  expect(sharp).toBeCloseTo(2.5, 1); // one canvas pixel per screen pixel, also on odd displays
  const cdp = await ctx.newCDPSession(page);
  const [x, y] = await at(page, 200, 60, true);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", pts: Array<[number, number]>) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([px, py], id) => ({ x: px, y: py, id })) });
  const before = await state(page);
  await touch("touchStart", [[x, y - 60]]);
  await touch("touchStart", [[x, y - 60], [x + 120, y - 60]]);
  for (let i = 1; i <= 6; i++) await touch("touchMove", [[x - i * 10, y - 60], [x + 120 + i * 10, y - 60]]);
  await touch("touchEnd", []);
  await expect.poll(async () => (await state(page)).zoom).toBeGreaterThan(before.zoom * 1.6);
  const s = await state(page);
  expect(s.notes).toHaveLength(3);
  expect(s.undo).toBe(before.undo);
  await ctx.close();
});

for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]] as const) {
  test(`toolbar fits at ${width} px for every level`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await part(page, chord([60, 63, 67], 0), 64, "beginner");
    const count: Record<string, number> = {};
    for (const level of ["beginner", "intermediate", "expert"]) {
      await page.evaluate((l) => (window as any).__pulseforge.useStudio.getState().setLevel(l), level);
      for (const more of [false, true]) {
        const b = page.locator(".pr-toolbar").getByRole("button", { name: "More tools" });
        if (more) { if (!(await b.count())) continue; await b.click(); }
        const out = await page.evaluate(() => {
          const bar = document.querySelector(".pr-toolbar")!.getBoundingClientRect();
          const all = [...document.querySelectorAll<HTMLElement>(".pr-toolbar button, .pr-toolbar select, .pr-toolbar label")];
          const el = document.querySelector(".pr-toolbar")!, line = innerWidth <= 760 && /auto|scroll/.test(getComputedStyle(el).overflowX), gone = line ? el.scrollLeft : 0, slides = line ? el.scrollWidth - el.clientWidth - gone : 0; // on a phone it is one line that slides
          return { n: all.length, bad: all.filter((e) => { const r = e.getBoundingClientRect(); return r.left < bar.left - gone - 1 || r.right > bar.right + slides + 1; }).map((e) => e.textContent || e.title) };
        });
        expect(out.bad, `${level}${more ? " with more tools" : ""}`).toEqual([]);
        if (!more) count[level] = out.n;
      }
      const roll = (await page.locator("canvas.roll-canvas").boundingBox())!;
      report("roll.json", `${width}-${level}`, { controls: count[level], toolbar: Math.round((await page.locator(".pr-toolbar").boundingBox())!.height), notes: Math.round(roll.height) });
      expect(roll.height, `${level}: room left for the notes`).toBeGreaterThan(110);
      await page.locator(".pr-toolbar").getByRole("button", { name: "Edit", exact: true }).click();
      const menu = (await page.getByRole("dialog", { name: "Edit notes" }).boundingBox())!;
      expect(menu.x).toBeGreaterThanOrEqual(0);
      expect(menu.x + menu.width).toBeLessThanOrEqual(width);
      await page.keyboard.press("Escape");
    }
    expect(count.beginner!).toBeLessThan(count.expert!);
  });
}
