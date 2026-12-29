/** A first evening in the studio, done the way a newcomer does it: only what is on the screen is clicked, dragged, tapped or typed.
 *  The store is read to see what the clicks did, never to do them. */
import { test, expect, type Page } from "@playwright/test";
import { audit } from "./audit";
import { goTo, openStudio } from "./helpers";

const read = <T>(page: Page, fn: string): Promise<T> => page.evaluate((f) => new Function("s", "p", `return ${f}`)((window as any).__pulseforge.useStudio.getState(), (window as any).__pulseforge.useStudio.getState().project), fn);
const ready = (page: Page) => page.waitForFunction(() => (window as any).__pulseforge?.useStudio.getState().projectLoaded, undefined, { timeout: 20_000 });
/** the loudest sample to reach the speakers in the next `ms` */
const loudest = (page: Page, ms = 500) => page.evaluate(async (long) => {
  const tap = (window as any).__pulseforge.engine.masterTap, an = tap.context.rawContext.createAnalyser(), d = new Float32Array(an.fftSize);
  tap.connect(an);
  let peak = 0;
  for (const end = performance.now() + long; performance.now() < end; await new Promise((r) => setTimeout(r, 15))) { an.getFloatTimeDomainData(d); for (const v of d) peak = Math.max(peak, Math.abs(v)); }
  tap.disconnect(an);
  return peak;
}, ms);
const playButton = (page: Page) => page.getByRole("button", { name: "Play or pause" });
const stop = (page: Page) => page.getByRole("button", { name: "Stop", exact: true }).first().click();
const menu = async (page: Page, item: string) => { await page.locator(".proj-btn").click(); await page.getByRole("menuitem", { name: item, exact: true }).click(); };
const answer = async (page: Page, title: string, text: string) => { const box = page.getByRole("dialog", { name: title }); await box.getByRole("textbox").fill(text); await page.keyboard.press("Enter"); await expect(box).toHaveCount(0); };
/** drag from the middle of something */
const drag = async (page: Page, el: ReturnType<Page["locator"]>, dx: number, dy: number) => {
  await el.scrollIntoViewIfNeeded();
  const b = (await el.boundingBox())!, x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 }); await page.mouse.move(x + dx, y + dy, { steps: 4 }); await page.mouse.up();
};

test.beforeEach(({ page }) => { page.setDefaultTimeout(12_000); });

test("1. first launch: hear a finished song in two clicks, open it, change it, undo, name it, and it is there tomorrow", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await page.getByRole("button", { name: "Let's go" }).click();
  await page.getByRole("button", { name: "Listen to Corner Light" }).click();
  await expect(page.getByRole("button", { name: "Stop Corner Light" }).locator("svg")).toBeVisible({ timeout: 40_000 });
  expect(await loudest(page)).toBeGreaterThan(0.02);
  await page.getByRole("button", { name: /^Corner Light Hip-hop/ }).click();
  await expect(page.getByRole("heading", { name: "Song", exact: true })).toBeVisible();
  // a tempo is typed one digit at a time, over the old one
  const bpm = page.getByRole("spinbutton", { name: "BPM" });
  await bpm.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("104", { delay: 30 });
  await page.keyboard.press("Enter");
  expect(await read(page, "p.bpm")).toBe(104);
  await expect(bpm).toHaveValue("104");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(bpm).toHaveValue("90");
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(bpm).toHaveValue("104");
  await menu(page, "Rename…");
  await answer(page, "Song name", "Night Shift");
  await expect(page.locator(".proj-btn")).toContainText("Night Shift");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator(".statusbar")).toContainText("✓ saved");
  await page.reload();
  await ready(page);
  await expect(page.locator(".modal")).toHaveCount(0); // not a first launch any more
  await expect(page.locator(".proj-btn")).toContainText("Night Shift");
  await expect(bpm).toHaveValue("104");
  await page.getByRole("button", { name: "Open Night Shift" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Song", exact: true })).toBeVisible();
});

test("2. a beat from nothing: kit, steps, a hat roll, a pitched kick, a choke, swing, an 808 that slides, chords, a song with a looped section", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openStudio(page, "intermediate");
  await page.getByRole("button", { name: "Drum Rack", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Beat", exact: true })).toBeVisible();
  await page.getByLabel("Drum kit").selectOption({ label: "Drill" });
  const rows: string[] = await read(page, "p.channels.map((c) => c.name)");
  const of = (re: RegExp) => rows.find((r) => re.test(r))!, kick = of(/kick/i), snare = of(/snare|clap/i), hat = of(/closed|hat/i);
  const step = (name: string, i: number) => page.getByRole("button", { name: new RegExp(`^${name.replace(/[()+.]/g, "\\$&")}, step ${i},`) });
  for (const i of [1, 7, 11]) await step(kick, i).click();
  for (const i of [5, 13]) await step(snare, i).click();
  for (const i of [1, 3, 5, 7, 9, 11, 13, 15]) await step(hat, i).click();
  await step(hat, 15).click({ button: "right" });
  let pop = page.getByRole("dialog", { name: "Edit step 15" });
  await pop.getByRole("radio", { name: "4", exact: true }).click();
  await pop.getByRole("button", { name: "Done" }).click();
  await step(kick, 11).click({ button: "right" });
  pop = page.getByRole("dialog", { name: "Edit step 11" });
  await pop.getByRole("slider", { name: "Pitch" }).focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: `${hat} options` }).click();
  await page.getByLabel("Cuts off").selectOption("2");
  await page.keyboard.press("Escape");
  await page.locator(".rack-toolbar input[type=range]").focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowRight");
  await page.locator(".rack-toolbar").getByRole("button", { name: "Rename" }).click();
  await answer(page, "Pattern name", "Verse drums");
  await expect(page.getByLabel("Pattern", { exact: true })).toContainText("Verse drums");
  // the length is typed like any number
  const len = page.getByLabel("Pattern length in steps");
  await len.click(); await page.keyboard.press("ControlOrMeta+a"); await page.keyboard.type("32", { delay: 30 }); await page.keyboard.press("Enter");
  const beat: any = await read(page, `{ pat: p.patterns.find((x) => x.name === "Verse drums"), ch: p.channels.map((c) => [c.name, c.id, c.chokeGroup]) }`.replace(/^/, "(") + ")");
  const id = (n: string) => beat.ch.find((c: any) => c[0] === n)[1];
  expect(beat.pat.steps[id(kick)].map((x: any) => [x.index, x.pitch ?? 0])).toEqual([[0, 0], [6, 0], [10, -3]]);
  expect(beat.pat.steps[id(hat)].at(-1).ratchet).toBe(4);
  expect(beat.pat.steps[id(snare)]).toHaveLength(2);
  expect(beat.pat.lengthSteps).toBe(32);
  expect(beat.pat.swing).toBeCloseTo(0.2, 1);
  expect(beat.ch.find((c: any) => c[0] === hat)[2]).toBe(2);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Space");
  expect(await loudest(page, 900)).toBeGreaterThan(0.05);
  await page.keyboard.press("Space");

  // an 808 with a slide
  await page.getByRole("button", { name: "+ Add Channel" }).click();
  await page.getByLabel("Search sounds and instruments").fill("808 bass");
  await page.locator(".add-channel .add-list button", { hasText: /808/ }).last().click();
  await goTo(page, "Melody");
  await page.getByLabel("Channel", { exact: true }).selectOption({ index: rows.length });
  const roll = page.locator("canvas.roll-canvas"), box = (await roll.boundingBox())!;
  const spot = await page.evaluate(() => { const b = document.querySelector(".pr-body")!.getBoundingClientRect(), z = (window as any).__pulseforge.useStudio.getState().zoom.pianoRoll; return { right: b.right, mid: b.top + b.height / 2, z }; });
  await page.getByLabel("New note length").selectOption({ label: "1/2" });
  const x0 = box.x + 90;
  await page.mouse.click(x0, spot.mid);
  await page.getByRole("radio", { name: "Slide", exact: true }).click();
  await page.mouse.click(x0 + 96 * spot.z, spot.mid - 60);
  const bass: any[] = await read(page, "p.patterns.find((x) => x.name === 'Verse drums').notes[p.channels.at(-1).id]");
  expect(bass).toHaveLength(2);
  expect(bass.filter((n) => n.slide)).toHaveLength(1);
  expect(bass.find((n) => n.slide).pitch).toBeGreaterThan(bass.find((n) => !n.slide).pitch);

  // chords from the strip, on a new part
  await goTo(page, "Beat");
  await page.getByRole("button", { name: "+ Add Channel" }).click();
  await page.getByLabel("Search sounds and instruments").fill("piano");
  await page.locator(".add-channel .add-list button").first().click();
  await goTo(page, "Melody");
  await page.getByLabel("Channel", { exact: true }).selectOption({ index: rows.length + 1 });
  await page.getByRole("button", { name: /^Add a chord at/ }).click();
  const pal = page.getByRole("dialog", { name: /^Chord at/ });
  await pal.getByRole("button", { name: /^Add / }).first().click();
  await pal.getByRole("button", { name: /^Add .*good next chord/ }).first().click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".roll-chord:not(.add)")).toHaveCount(2);

  // onto the Song: place it twice, name a section, loop it
  await goTo(page, "Song");
  await page.getByLabel("Pattern to place").selectOption({ label: "Verse drums" });
  await page.getByRole("button", { name: "Back to start" }).click();
  await page.getByRole("button", { name: "Place", exact: true }).click();
  await page.getByRole("button", { name: "Place", exact: true }).click();
  expect(await read(page, "p.clips.map((c) => c.startTick)")).toEqual([0, 768]);
  // or a double-click on an empty lane, which the page's own tip promises
  const lane = (await page.locator(".pl-ruler").boundingBox())!, zoom: number = await read(page, "s.zoom.playlist");
  await page.mouse.dblclick(lane.x + 384 * 5 * zoom + 3, lane.y + lane.height + 25);
  expect(await read(page, "p.clips.map((c) => c.startTick)")).toEqual([0, 768, 1920]);
  await page.getByRole("button", { name: "Back to start" }).click();
  await page.getByRole("button", { name: "+ Section" }).click();
  await answer(page, "Section name", "Hook");
  await page.locator('[data-ruler-part="section"]').click();
  expect(await read(page, "[p.loop.enabled, p.loop.startTick, p.loop.endTick, s.playMode]")).toEqual([true, 0, 1536, "song"]);
  await playButton(page).click();
  expect(await loudest(page, 700)).toBeGreaterThan(0.05);
  await stop(page);
});

test("3. playing: letters and a controller, count-in, quantise, Capture, a knob on a fader; then the same keys by finger", async ({ page, browser }) => {
  await page.addInitScript(() => {
    const input: any = { id: "fake", name: "Fake Keys", state: "connected", onmidimessage: null };
    Object.defineProperty(navigator, "requestMIDIAccess", { configurable: true, value: async () => ({ inputs: new Map([["fake", input]]), onstatechange: null }) });
    (window as any).midi = (...data: number[]) => input.onmidimessage?.({ data: new Uint8Array(data), timeStamp: performance.now() });
  });
  await openStudio(page, "intermediate");
  await page.getByRole("button", { name: "Drum Rack", exact: true }).click();
  await page.getByRole("button", { name: "+ Add Channel" }).click();
  await page.locator(".add-channel .add-list").last().getByRole("button").first().click();
  await goTo(page, "Melody");
  await page.getByLabel("Channel", { exact: true }).selectOption({ index: 6 });
  const count = () => read<number>(page, "Object.values(p.patterns[0].notes).flat().length");
  await page.getByRole("button", { name: "Typing keyboard" }).first().click();
  await page.getByRole("button", { name: "Recording options" }).click();
  const options = page.getByRole("dialog", { name: "Recording options" });
  await options.getByLabel("Count-in").selectOption("1");
  await options.getByLabel("Quantize as you play").selectOption("1/8");
  await page.keyboard.press("Escape");
  const rec = page.locator(".live-rec .rec");
  await rec.click();
  await expect(rec).toHaveText(/Count-in/);
  await expect(rec).toHaveText(/Recording/, { timeout: 8000 });
  for (const k of ["a", "d", "g"]) { await page.keyboard.down(k); await page.waitForTimeout(140); await page.keyboard.up(k); await page.waitForTimeout(150); }
  await stop(page);
  await expect(rec).toHaveText("Rec");
  const notes: any[] = await read(page, "Object.values(p.patterns[0].notes).flat()");
  expect(notes).toHaveLength(3);
  for (const n of notes) expect(n.startTick % 48).toBe(0);
  // nobody pressed record, but it was good
  await page.getByRole("button", { name: "Play or pause" }).click();
  await page.waitForTimeout(250);
  for (const k of ["h", "j"]) { await page.keyboard.down(k); await page.waitForTimeout(130); await page.keyboard.up(k); await page.waitForTimeout(120); }
  await stop(page);
  await page.getByRole("button", { name: "Capture", exact: true }).click();
  await expect.poll(count).toBe(5);
  await page.getByRole("button", { name: "Typing keyboard" }).first().click();
  // the controller, and its knob on the first fader
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Keyboard & MIDI" }).click();
  await page.getByRole("switch", { name: "MIDI controller" }).click();
  await expect(page.locator(".settings-body")).toContainText("Fake Keys");
  await page.keyboard.press("Escape");
  await goTo(page, "Mix");
  await page.getByRole("slider", { name: "Master volume" }).click({ button: "right" });
  await page.getByRole("menuitem").or(page.locator(".menu-pop .result")).filter({ hasText: /knob/i }).first().click();
  await page.evaluate(async () => { for (let v = 10; v < 128; v += 9) { (window as any).midi(0xb0, 20, v); await new Promise((r) => setTimeout(r, 40)); } });
  await expect.poll(() => read<number>(page, "p.mixer.channels.find((c) => c.id === 'master').volumeDb")).toBeGreaterThan(3);

  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage();
  phone.setDefaultTimeout(12_000);
  await openStudio(phone, "intermediate");
  await phone.getByRole("button", { name: "Drum Rack", exact: true }).tap();
  await phone.getByRole("button", { name: "+ Add Channel" }).tap();
  await phone.locator(".add-channel .add-list").last().getByRole("button").first().tap();
  await goTo(phone, "Instrument");
  await expect(phone.locator(".toast")).toHaveCount(0, { timeout: 10_000 }); // a message lies over the bottom of a phone for a moment
  const key = phone.getByRole("button", { name: "E3", exact: true });
  await key.scrollIntoViewIfNeeded();
  const heard = loudest(phone, 900), at = (await key.boundingBox())!, cdp = await phone.context().newCDPSession(phone);
  const point = [{ x: at.x + at.width / 2, y: at.y + at.height * 0.85 }];
  await phone.waitForTimeout(100);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point });
  await expect(key).toHaveAttribute("aria-pressed", "true");
  await phone.waitForTimeout(300);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(key).toHaveAttribute("aria-pressed", "false");
  expect(await heard).toBeGreaterThan(0.01);
  await phone.context().close();
});

test("4. sound: Forge from the Instrument page, a preset of your own, an EQ by hand, a synced delay, A/B, the verdict and a fix", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openStudio(page, "intermediate");
  await page.getByRole("button", { name: /^Corner Light Hip-hop/ }).click();
  await goTo(page, "Melody"); // leaves a melodic part chosen
  await goTo(page, "Instrument");
  await page.getByRole("button", { name: "Open in Forge" }).click();
  const forge = page.getByTestId("forge"), chosen = "p.channels.find((c) => c.id === s.selection.channelId).instrument";
  const params = () => read<Record<string, number>>(page, `${chosen}.params`);
  const was = await params();
  await drag(page, forge.locator(".fg-macros [role=slider]").first(), 0, -60);
  await drag(page, forge.locator(".fg-wave"), 60, 0);
  await forge.getByLabel("Filter 1 type").or(forge.getByLabel(/filter.*type/i)).first().selectOption({ index: 2 });
  const now = await params();
  expect(now.mac1).toBeGreaterThan(was.mac1 ?? 0);
  expect(now.aPos).not.toBe(was.aPos);
  expect(now.f1Type).toBe(2);
  await forge.getByRole("button", { name: "Surprise me" }).click();
  await expect(forge).toContainText("Your own sound");
  const mine = await params();
  await page.getByRole("button", { name: "Save Preset" }).click();
  await answer(page, "Name this preset", "Glass teeth");
  await forge.getByRole("button", { name: "Next sound" }).click();
  expect(await params()).not.toEqual(mine);
  await page.getByLabel("User presets").selectOption("Glass teeth");
  expect(await params()).toMatchObject(mine);

  await goTo(page, "Mix");
  const master = () => read<any>(page, "p.mixer.channels.find((c) => c.name === 'Melody')");
  await page.getByLabel("Add an effect to Melody").selectOption("eq8");
  await page.getByLabel("Add an effect to Melody").selectOption("delay");
  await page.locator(".strip", { hasText: "Melody" }).getByRole("button", { name: /^Edit EQ 8/ }).click();
  await drag(page, page.locator('[data-band="3"]'), 30, -45);
  expect((await master()).effects.find((e: any) => e.type === "eq8").params.b4gain).toBeGreaterThan(2);
  await page.keyboard.press("Escape");
  await page.locator(".strip", { hasText: "Melody" }).getByRole("button", { name: /^Edit Delay/ }).click();
  const note = page.getByRole("button", { name: "Note length" }).first();
  if ((await note.getAttribute("aria-pressed")) !== "true") await note.click();
  await page.getByRole("combobox", { name: /note length/ }).first().selectOption("1/4");
  expect((await master()).effects.find((e: any) => e.type === "delay").sync.time).toBe("1/4");
  await page.keyboard.press("Escape");
  // B starts as a copy; what changes there stays there
  await page.getByRole("button", { name: /Copy (A )?to B|A → B|to B/ }).click();
  await page.getByRole("button", { name: "Mix B" }).click();
  await page.getByRole("slider", { name: "Bass", exact: true }).focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowLeft");
  const level = () => read<number>(page, "p.mixer.channels.find((c) => c.name === 'Bass').volumeDb");
  const b = await level();
  await page.getByRole("button", { name: "Mix A" }).click();
  expect(await level()).toBeGreaterThan(b);
  // the verdict, a fix, and back
  const panel = page.getByRole("button", { name: /^Master/ });
  if ((await panel.getAttribute("aria-expanded")) !== "true") await panel.click();
  await page.getByLabel("Loudness target").selectOption({ index: 0 });
  await page.getByRole("button", { name: "Check my mix" }).click();
  await expect(page.getByRole("button", { name: "Check again" })).toBeVisible({ timeout: 40_000 });
  const fix = page.locator(".mp-findings li button").first();
  if (await fix.count()) {
    const before = await read(page, "JSON.stringify(p.mixer)");
    await fix.click();
    await expect(fix).toHaveText("Done");
    expect(await read(page, "JSON.stringify(p.mixer)")).not.toBe(before);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    expect(await read(page, "JSON.stringify(p.mixer)")).toBe(before);
    await expect(fix, "an undone fix can be pressed again").not.toHaveText("Done");
  } else await expect(page.locator(".mp-check")).toContainText("Nothing wrong");
});

test("5. Live: patterns become slots, a scene starts, the take lands in the Song and plays", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openStudio(page, "intermediate");
  await page.getByRole("button", { name: "Drum Rack", exact: true }).click();
  await page.getByRole("button", { name: /^Kick, step 1,/ }).click();
  await page.getByRole("button", { name: "Continue ▸" }).click();
  await goTo(page, "Live");
  await page.getByRole("button", { name: "Fill from my patterns" }).click();
  await page.getByRole("button", { name: "Record into Song" }).click();
  await page.getByRole("button", { name: /^Start scene/ }).first().click();
  await expect(page.locator('.lv-slot[data-state="playing"]')).not.toHaveCount(0);
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: /^Start scene/ }).nth(1).click();
  await page.waitForTimeout(3000);
  await page.getByRole("button", { name: /press to finish/ }).click();
  await stop(page);
  await goTo(page, "Song");
  expect(await read<number>(page, "p.clips.length")).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Back to start" }).click();
  await playButton(page).click();
  expect(await loudest(page, 700)).toBeGreaterThan(0.03);
  await stop(page);
});

test("6. out of the door: WAV and MP3 at streaming loudness, a link that opens elsewhere, yesterday's version, and a tidy shelf", async ({ page, context }) => {
  await openStudio(page, "beginner");
  await page.getByRole("button", { name: "Drum Rack", exact: true }).click();
  for (const i of [1, 5, 9, 13]) await page.getByRole("button", { name: new RegExp(`^Kick, step ${i},`) }).click();
  await goTo(page, "Song");
  await page.getByRole("button", { name: "Place", exact: true }).click();
  await menu(page, "Export…");
  const win = page.getByRole("dialog", { name: "Export Audio" });
  await win.getByRole("checkbox", { name: /^MP3/ }).click();
  await win.getByRole("radio", { name: /Streaming/ }).click();
  await win.locator("summary").click();
  await win.getByLabel("Artist").fill("Nightshift");
  const got: string[] = [];
  page.on("download", (d) => got.push(d.suggestedFilename()));
  await win.getByRole("button", { name: "Export", exact: true }).click();
  await expect(win.locator(".ex-results")).toContainText("-1", { timeout: 60_000 });
  expect(got.map((f) => f.split(".").at(-1)).sort()).toEqual(["mp3", "wav"]);
  await page.keyboard.press("Escape");
  // a link
  await menu(page, "Share as Link…");
  const link = await page.getByLabel("Song link").inputValue();
  await page.keyboard.press("Escape");
  const friend = await context.newPage();
  await friend.goto(link.replace(/^https?:\/\/[^/]+/, "http://127.0.0.1:7802"));
  await friend.getByRole("button", { name: "Open as new project" }).click();
  await expect(friend.getByRole("heading", { name: "Song", exact: true })).toBeVisible();
  expect(await read<number>(friend, "p.clips.length")).toBe(1);
  await expect(page.locator(".safety-bar"), "the friend's tab gives our song back").toHaveCount(0);
  await friend.close();
  // a version kept, a change, and back
  await menu(page, "Version History…");
  const sheet = page.getByRole("dialog", { name: "Version history" });
  await sheet.getByLabel("Name for this version").fill("Plain kick");
  await sheet.getByRole("button", { name: "Keep version" }).click();
  await expect(sheet).toContainText("Plain kick");
  await page.keyboard.press("Escape");
  await goTo(page, "Beat");
  await page.getByRole("button", { name: /^Kick, step 3,/ }).click();
  const hits = () => read<number>(page, "Object.values(p.patterns[0].steps).flat().length");
  expect(await hits()).toBe(5);
  await menu(page, "Version History…");
  await sheet.getByRole("button", { name: /^Restore.*Plain kick/ }).click();
  await expect.poll(hits).toBe(4);
  await page.keyboard.press("Escape");
  // the shelf (Home without AI)
  await page.getByRole("switch", { name: /AI/ }).click();
  await goTo(page, "Home");
  const rows = page.locator(".project-row"), before = await rows.count();
  expect(before).toBeGreaterThan(1);
  await expect(rows.first().locator(".song-thumb, .project-art").first()).toBeVisible();
  const other = page.locator(".project-row:not(.current)").first();
  await other.hover();
  await other.getByRole("button", { name: /^Rename/ }).click();
  await page.getByLabel("Project name").fill("Old sketch");
  await page.keyboard.press("Enter");
  const old = page.locator(".project-row", { hasText: "Old sketch" });
  await expect(old).toHaveCount(1);
  page.once("dialog", (d) => void d.accept());
  await old.hover();
  await old.getByRole("button", { name: /^Delete/ }).click();
  await expect(rows).toHaveCount(before - 1);
});

test("7. by keyboard, and with AI off: nothing about AI is left, focus is always seen, Space and Esc do what they say", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openStudio(page, "expert");
  await page.getByRole("switch", { name: /AI/ }).click();
  await expect(page.locator(".toast")).toHaveCount(0, { timeout: 10_000 });
  const trouble: string[] = [];
  for (const tab of ["Home", "Beat", "Sample", "Melody", "Instrument", "Live", "Song", "Record", "Mix", "Visualizer", "Sounds"]) {
    await goTo(page, tab);
    for (const hit of await page.evaluate(() => {
      const out: string[] = [];
      for (const e of document.querySelectorAll("*")) {
        if (e.closest(".ai-toggle") || !e.checkVisibility()) continue;
        const own = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ");
        for (const t of [own, e.getAttribute("title"), e.getAttribute("aria-label"), e.getAttribute("placeholder")]) if (t && /\bAI\b|\bprompts?\b|Claude|GPT/.test(t)) out.push(t.trim().slice(0, 90));
      }
      return out;
    })) trouble.push(`${tab} still says: ${hit}`);
    // twenty-five Tabs into the page: each stop has a name, is on screen and shows where you are
    await page.evaluate(() => { const m = document.querySelector<HTMLElement>("main")!; m.tabIndex = -1; m.focus(); }); // from the top of the page
    for (const stop of await (async () => {
      const seen: string[] = [];
      for (let i = 0; i < 25; i++) {
        await page.keyboard.press("Tab");
        const bad = await page.evaluate(() => {
          const e = document.activeElement as HTMLElement | null;
          if (!e || e === document.body) return "";
          const s = getComputedStyle(e), r = e.getBoundingClientRect(), what = `${e.tagName.toLowerCase()}.${typeof e.className === "string" ? e.className : ""} "${(e.getAttribute("aria-label") || e.innerText || e.title || "").slice(0, 30)}"`;
          if (s.outlineStyle === "none" && s.boxShadow === "none" && !e.matches("svg, circle, g")) return `${what} takes the focus without showing it`;
          if (r.width && (r.right < 0 || r.left > innerWidth || r.bottom < 0 || r.top > innerHeight)) return `${what} has the focus off screen`;
          return "";
        });
        if (bad) seen.push(bad);
      }
      return seen;
    })()) trouble.push(`${tab}: ${stop}`);
  }
  console.log(`keyboard: ${JSON.stringify([...new Set(trouble)], null, 1)}`);
  expect([...new Set(trouble)]).toEqual([]);
  // Space: play, whatever you clicked last; but a button you reached with Tab is pressed
  const playing = () => page.evaluate(() => (window as any).__pulseforge.engine.playing as boolean);
  await goTo(page, "Beat");
  await page.getByRole("button", { name: "Metronome" }).first().click();
  await page.keyboard.press("Space");
  await expect.poll(playing).toBe(true);
  await page.keyboard.press("Space");
  await expect.poll(playing).toBe(false);
  expect(await read(page, "p.metronome")).toBe(true);
  await page.getByRole("button", { name: "TAP" }).first().focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Metronome" }).first()).toBeFocused();
  await page.keyboard.press("Space");
  expect(await read(page, "p.metronome")).toBe(false);
  expect(await playing()).toBe(false);
  // search finds the new things by the words people use, and runs what is marked
  for (const [words, result] of [["loudness", "Go to Mix"], ["piano roll", "Go to Melody"], ["clip launcher", "Go to Live"], ["mp3", "Export: WAV, MP3, FLAC, stems or MIDI"], ["song rename", "Rename this song"]] as const) {
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type(words);
    await expect(page.getByRole("option", { name: result }).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".palette")).toHaveCount(0);
  }
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("rename this");
  await page.keyboard.press("Enter");
  await answer(page, "Song name", "From the keyboard");
  await expect(page.locator(".proj-btn")).toContainText("From the keyboard");
});

/** part of a finding -> why it stays */
const KNOWN: Record<string, string> = {
  "28x34": "track heads on Song: five buttons side by side in a 56 px lane",
  "button.brain-btn": "the status bar is a thin line on a phone; Home and Connect have the same button in full size",
  "button.roll-chord.add": "the strip is a thin line; the button also takes taps below itself",
};
for (const [size, width, height, touch, level] of [["laptop", 1280, 720, false, "expert"], ["phone", 390, 844, true, "beginner"]] as const) {
  test(`every page on a ${size}: text can be read, nothing is cut off, controls have names and room`, async ({ browser }) => {
    const page = await (await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: "reduce" })).newPage();
    await openStudio(page, level);
    expect(await page.evaluate(() => document.querySelector(".app")!.classList.contains("reduced-motion") && document.documentElement.classList.contains("reduced-motion")), "the computer's own setting counts").toBe(true);
    await page.getByRole("button", { name: /^Corner Light Hip-hop/ }).click();
    const found: string[] = [];
    const themes = touch ? ["midnight"] : ["midnight", "graphite", "obsidian", "aurora", "dusk"];
    for (const tab of ["Home", "Beat", "Melody", "Song", "Mix", "Sounds", ...(touch ? [] : ["Instrument", "Live"])]) {
      await goTo(page, tab);
      for (const theme of themes) {
        await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
        for (const f of await audit(page, { touch })) if (theme === "midnight" || f.startsWith("contrast")) found.push(`${tab}: ${f}`);
      }
    }
    const open = [...new Set(found)].filter((f) => !/cut off .*\(has title\)/.test(f) && !Object.keys(KNOWN).some((k) => f.includes(k)));
    console.log(`${size}: ${JSON.stringify(open, null, 1)}`);
    expect(open).toEqual([]);
    await page.context().close();
  });
}
