/** The studio's parts used together: Esc, single-letter keys, knobs by MIDI, and controls that must not lie on top of each other. */
import { test, expect, type Page } from "@playwright/test";
import { goTo, openStudio, report } from "./helpers";

async function song(page: Page, level: "beginner" | "expert" = "expert"): Promise<void> {
  await openStudio(page, level);
  await page.evaluate(() => {
    const pf = (window as any).__pulseforge, p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "lofi-tape").create();
    p.mixer.channels[0].effects = ["eq8", "ott"].map((type, i) => ({ id: `e${i}`, type, enabled: true, params: {} }));
    pf.useStudio.getState().setProject(p);
  });
}
const OPEN = ".modal, .menu-pop, .brain-pop, .palette, .viz-pop, .tb-more-pop";
const send = (page: Page, name: string, detail?: string) => page.evaluate(([n, d]) => window.dispatchEvent(new CustomEvent(n!, { detail: d })), [name, detail]);
const project = <T>(page: Page, fn: string): Promise<T> => page.evaluate((f) => new Function("p", `return ${f}`)((window as any).__pulseforge.useStudio.getState().project), fn);

test("Esc closes every window, menu and popup, whatever has the focus, and the topmost first", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await song(page);
  await page.evaluate(() => { const s = (window as any).__pulseforge.useStudio.getState(); s.select({ channelId: s.project.channels.find((c: any) => c.instrument.type === "synth").id }); });
  const click = (selector: string) => () => page.locator(selector).first().click();
  const menu = (item: string) => async () => { await page.click(".proj-btn"); await page.locator(`.menu-pop [role=menuitem]:has-text("${item}")`).first().click(); };
  const ways: Array<[page: string, what: string, open: () => Promise<unknown>]> = [
    ["Home", "Settings", click('button[aria-label="Settings"]')], ["", "help", () => send(page, "pf-cheatsheet")], ["", "search", () => page.keyboard.press("Control+k")],
    ["", "version history", () => send(page, "pf-panel", "versions")], ["", "undo history", () => send(page, "pf-panel", "undo")], ["", "share", () => send(page, "pf-panel", "share")],
    ["", "project menu", click(".proj-btn")], ["", "new project", menu("New")], ["", "open project", menu("Open")], ["", "save as", menu("Save As")], ["", "export", menu("Export…")],
    ["", "AI and model", click(".statusbar .brain-btn")], ["", "more transport options", click('button[aria-label="More transport options"]')],
    ["Beat", "add channel", click('button:has-text("+ Add Channel")')], ["", "feel", click('button:has-text("Feel…")')], ["", "channel menu", click('.rack button:text-is("⋯")')],
    ["", "Beat Brain", click('button:has-text("Beat Brain")')], ["", "step window", () => page.locator(".rack [data-i]").first().click({ button: "right" })],
    ["Melody", "edit menu", click('button[title^="Every note edit"]')], ["", "quantize panel", () => page.keyboard.press("Shift+Q")], ["", "chord picker", click(".roll-chord.add")],
    ["", "chord progressions", click('button:has-text("Chord progressions")')], ["", "recording options", click('button[aria-label="Recording options"]')],
    ["Song", "blueprints", click('button:has-text("Song blueprint")')],
    ["Mix", "effect window", click(".fx-name")], ["", "effect options", click('button[aria-label$=" options"]')],
    ["Visualizer", "look", () => page.locator('button[title="Colours, intensity and glow"]').dispatchEvent("click")], // its controls fade away by themselves
  ];
  const stuck: string[] = [];
  let at = "";
  page.setDefaultTimeout(15_000);
  const fail = async (what: string) => {
    console.log(`STUCK ${what}`);
    stuck.push(what);
    await page.reload();
    await page.waitForFunction(() => (window as any).__pulseforge?.useStudio.getState().projectLoaded);
    if (at !== "Home") await goTo(page, at);
  };
  for (const [where, what, open] of ways) {
    if (where) { await goTo(page, where); at = where; }
    try {
      await open();
      await expect(page.locator(OPEN).first(), `${at}: ${what} opens`).toBeVisible();
    } catch (e) { await fail(`${at}: ${what} did not open (${String(e).split("\n").slice(0, 3).join(" ").slice(0, 200)})`); continue; }
    await page.keyboard.press("Escape");
    try { await expect(page.locator(OPEN)).toHaveCount(0, { timeout: 1500 }); } catch { await fail(`${at}: ${what} stays open`); }
  }
  expect(stuck).toEqual([]);

  // two at once: the menu inside the window goes first, then the window
  await goTo(page, "Mix");
  await page.locator(".fx-name").first().click();
  await expect(page.locator(".fx-editor")).toBeVisible();
  await send(page, "pf-settings", "midi");
  await expect(page.locator(".settings-window")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".settings-window")).toHaveCount(0);
  await expect(page.locator(".fx-editor")).toBeVisible();
  // a number half typed in it is put back first, and nothing under the window hears the keys
  const box = page.locator(".fx-editor .num-field").first(), was = await box.inputValue();
  await box.click(); await box.fill("99"); await page.keyboard.press("Escape");
  await expect(box).toHaveValue(was);
  await expect(page.locator(".fx-editor")).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press("m");
  expect(await project(page, "p.metronome")).toBe(false);
  await page.keyboard.press("Escape");
  await expect(page.locator(".fx-editor")).toHaveCount(0);
});

test("letters do one thing per page: X, S and B, the arrows, and Delete under a window", async ({ page }) => {
  await song(page);
  await goTo(page, "Melody");
  await page.keyboard.press("x");
  await expect(page.locator("canvas.roll-canvas")).toHaveAttribute("data-tool", "mute");
  await page.waitForTimeout(200);
  await expect(page.locator(".toast", { hasText: "reference" })).toHaveCount(0);
  await goTo(page, "Song");
  await page.keyboard.press("s");
  await expect(page.getByRole("button", { name: "Split tool" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("b");
  await expect(page.getByRole("button", { name: "Select tool" })).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => { const s = (window as any).__pulseforge.useStudio.getState(); s.select({ clipIds: [s.project.clips[0].id] }); });
  const clips = await project<number>(page, "p.clips.length");
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("pf-settings")));
  await expect(page.locator(".settings-window")).toBeVisible();
  await page.keyboard.press("Delete");
  expect(await project(page, "p.clips.length")).toBe(clips);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift"); // starts the engine
  await page.evaluate(() => (window as any).__pulseforge.engine.init());
  await goTo(page, "Visualizer");
  await page.keyboard.press("ArrowRight");
  expect(await page.evaluate(() => (window as any).__pulseforge.engine.positionTicks)).toBe(0);
});

test("right-click on any instrument slider offers its MIDI link, by name", async ({ page }) => {
  await song(page);
  await page.evaluate(() => { const s = (window as any).__pulseforge.useStudio.getState(); s.dispatch({ type: "createChannel", name: "Wob", instrument: { type: "synth", synthId: "subtractive", presetId: "bass-wobble", params: {} } }); });
  await page.evaluate(() => { const s = (window as any).__pulseforge.useStudio.getState(); s.select({ channelId: s.project.channels.at(-1).id }); });
  await goTo(page, "Instrument");
  const missing = await page.evaluate(() => [...document.querySelectorAll(".snd-group input[type=range], .snd-group select")].filter((e) => !e.getAttribute("data-param")).length);
  expect(missing).toBe(0);
  await page.getByRole("slider", { name: "Filter Cutoff", exact: true }).click({ button: "right" });
  await expect(page.getByRole("menu", { name: "MIDI link" })).toContainText("Wob: Filter Cutoff");
});

test("no control lies on top of another, with the Master panel, a Forge part and an EQ in the song", async ({ page }) => {
  await song(page);
  await page.evaluate(() => { const pf = (window as any).__pulseforge; pf.useStudio.getState().dispatch({ type: "createChannel", name: "Forge", instrument: { type: "synth", synthId: "forge", presetId: "forge-pad-velour", params: pf.INSTRUMENT_PRESETS.find((p: any) => p.id === "forge-pad-velour").params } }); });
  for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    for (const name of ["Beat", "Melody", "Song", "Instrument", "Mix"]) {
      await goTo(page, name);
      await page.waitForTimeout(500);
      const over = await page.evaluate(() => {
        const all = [...document.querySelectorAll<HTMLElement>(".topbar button, .page-bar button, .page-bar select, .pr-toolbar button, .pr-toolbar select, .rack-toolbar button, .rack-toolbar select, .pl-toolbar button, .mp button, .mp select, .mixer button, .mixer select, .fg button, .fg select, .loud-line")].filter((e) => {
          const r = e.getBoundingClientRect();
          const x = r.left + r.width / 2, y = r.top + r.height / 2;
          // scrolled out of its strip: reachable, just not on screen
          for (let p = e.parentElement; p; p = p.parentElement) { const b = p.getBoundingClientRect(), css = getComputedStyle(p); if ((css.overflowX !== "visible" || css.overflowY !== "visible") && (x < b.left || x > b.right || y < b.top || y > b.bottom)) return false; }
          return r.width > 4 && r.height > 4 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
        });
        // the middle of a control must belong to it: otherwise a tap there hits something else
        return all.flatMap((e) => {
          const r = e.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          if (!hit || e.contains(hit) || hit.contains(e) || getComputedStyle(e).pointerEvents === "none" || hit.closest(".monitor-chip, .toast, .toasts")) return [];
          return [`${e.getAttribute("aria-label") || e.textContent?.trim().slice(0, 24)} under ${hit.tagName}.${hit.className} ${hit.getAttribute("aria-label") ?? ""}`];
        });
      });
      report("joined.json", `${width} ${name}`, over);
      expect.soft(over, `${name} at ${width}`).toEqual([]);
    }
  }
});

test("the pitch wheel bends a Forge sound as far as its Bend range says, and any other by a tone", async ({ page }) => {
  await page.addInitScript(() => {
    const input: any = { id: "fake", name: "Fake Keys", state: "connected", onmidimessage: null };
    Object.defineProperty(navigator, "requestMIDIAccess", { configurable: true, value: async () => ({ inputs: new Map([["fake", input]]), onstatechange: null }) });
    (window as any).midi = (...data: number[]) => input.onmidimessage({ data: new Uint8Array(data), timeStamp: performance.now() });
  });
  await song(page);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("pf-settings", { detail: "midi" })));
  await page.click('button[role=switch][aria-label="MIDI controller"]');
  await expect(page.locator(".settings-body")).toContainText("Fake Keys");
  const bent = await page.evaluate(async () => {
    const w = window as any, pf = w.__pulseforge, out: number[] = [];
    await pf.engine.init();
    pf.engine.bend = (_c: string, semis: number) => { out.push(+semis.toFixed(1)); };
    for (const [synthId, params] of [["forge", { bendRange: 12 }], ["subtractive", {}]] as const) {
      pf.useStudio.getState().dispatch({ type: "createChannel", name: synthId, instrument: { type: "synth", synthId, presetId: "", params } });
      pf.useStudio.getState().select({ channelId: pf.useStudio.getState().project.channels.at(-1).id });
      out.length = 0;
      w.midi(0xe0, 127, 127);
      const top = out.at(-1)!;
      w.midi(0xe0, 0, 64);
      out.length = 0;
      (w.tops ??= []).push(top);
    }
    return w.tops;
  });
  expect(bent).toEqual([12, 2]);
});
