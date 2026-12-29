/**
 * Every page of the studio at laptop, tablet and phone size, with a real song loaded: a picture of each
 * (e2e-results/screens/<size>-<page>.png), no console errors, and no control sticking out sideways.
 */
import { test, expect, type Page } from "@playwright/test";
import { goTo, openStudio, report, RESULTS, unknownOffenders } from "./helpers";

/** App bugs these tests found and that are still open, as "layout/<size>-<page>" or "escape/<page>" -> the bug. They are printed on
 *  every run; whoever fixes one removes its line, and from then on it is enforced. */
export const KNOWN_ISSUES: Record<string, string> = {
  "escape/settings": "Settings listens for Esc, but the global shortcut's own Esc handling (src/keyboard.ts) changes the store first; that re-renders the window, which re-adds its listener (src/ui/Settings.tsx, the effect on onClose) in the middle of the key press",
  "escape/export": "the Export window has no Esc handling at all (src/ui/ProjectMenu.tsx, ExportDialog), though Help says Esc closes",
};

const RAIL: Record<string, string> = {
  home: "Home", beat: "Beat", melody: "Melody", song: "Song", instrument: "Instrument", sample: "Sample",
  record: "Record", mix: "Mix", visualizer: "Visualizer", sounds: "Sounds",
};
const ALL = [...Object.keys(RAIL), "settings", "export", "project-menu"];
const FEW = ["beat", "melody", "song", "mix", "home"];
const SIZES = [
  { width: 1440, height: 900, pages: ALL },
  { width: 1024, height: 768, pages: FEW },
  { width: 390, height: 844, pages: FEW },
];

/** Buttons and inputs that reach past the box they must stay in: the screen, their card, or the nearest box that
 *  clips or scrolls. Strips made to be swiped sideways are fine to run on, as long as you can scroll to the control. */
function stickingOut(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const SWIPE = ".nav-rail, .mixer, .viz-scenes, .statusbar, .settings-side, .seg, .tabs, .steps, .rack, .pr-body, .pl-body, .ae-canvas-wrap";
    const CARD = ".card, .modal, .palette, .page-bar, .rack-toolbar, .strip, .pad, .topbar, .side-panel, .workspace-body";
    const GAP = 2;
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("button, input, select, textarea, [role=button], [role=menuitem]")) {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const css = getComputedStyle(el);
      if (css.pointerEvents === "none") continue;
      const say = (box: string, by: number) => {
        const name = el.getAttribute("aria-label") || el.textContent?.trim().slice(0, 30) || el.title.slice(0, 30) || el.className;
        out.push(`${el.tagName.toLowerCase()} "${name}" ${Math.round(by)}px past ${box}`);
      };
      const past = (b: { left: number; right: number }) => Math.max(b.left - r.left, r.right - b.right);
      const label = (b: Element) => `${b.tagName.toLowerCase()}.${String(b.className).split(" ")[0]}`;
      let swiped = false, done = false;
      for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
        const b = box.getBoundingClientRect(), s = getComputedStyle(box);
        const scrolls = /auto|scroll/.test(s.overflowX), clips = /hidden|clip/.test(s.overflowX);
        if (scrolls && box.scrollWidth > box.clientWidth + 1 && (box.matches(SWIPE) || box.style.overflowX === "auto")) {
          // reachable unless it starts before the scrolled content does
          if (b.left - box.scrollLeft - r.left > GAP) { say(`the start of ${label(box)}`, b.left - box.scrollLeft - r.left); done = true; }
          swiped = true;
          break;
        }
        if ((scrolls || clips || box.matches(CARD)) && past(b) > GAP) { say(label(box), past(b)); done = true; break; }
        if (s.position === "fixed") break;
      }
      const edge = past({ left: 0, right: window.innerWidth });
      if (!swiped && !done && edge > GAP) say("the screen", edge);
    }
    return [...new Set(out)];
  });
}

async function show(page: Page, name: string): Promise<void> {
  if (RAIL[name]) {
    await goTo(page, RAIL[name]);
    await expect(page.locator(".nav-item.active .nav-lbl")).toHaveText(RAIL[name]);
    await expect(page.locator(".page-loading")).toHaveCount(0);
  } else if (name === "settings") {
    await page.click('button[aria-label="Settings"]');
    await expect(page.locator(".settings-window")).toBeVisible();
  } else {
    await page.click(".proj-btn");
    await expect(page.locator(".menu-pop")).toBeVisible();
    if (name === "export") {
      await page.locator('.menu-pop [role=menuitem]:has-text("Export…")').click();
      await expect(page.locator('.modal h2:text-is("Export Audio")')).toBeVisible();
    }
  }
  await page.waitForTimeout(700); // entrance animations, first canvas frames
}

/** The help sheet promises "Esc: cancel / close". */
async function closedByEscape(page: Page): Promise<boolean> {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  return (await page.locator(".modal-backdrop, .menu-pop").count()) === 0;
}

test("the layout check itself notices a control that sticks out", async ({ page }) => {
  await openStudio(page);
  await page.evaluate(() => {
    const card = document.createElement("div");
    card.className = "card";
    card.style.cssText = "position:fixed;left:100px;top:100px;width:200px;z-index:999";
    card.innerHTML = '<button style="margin-left:150px;width:120px">planted</button><button>fine</button>';
    document.body.append(card);
  });
  const found = await stickingOut(page);
  expect(found.filter((f) => f.includes('"planted"'))).toHaveLength(1);
  expect(found.filter((f) => f.includes('"fine"'))).toHaveLength(0);
});

for (const { width, height, pages } of SIZES) {
  test(`pages at ${width}x${height}: no errors, nothing sticks out`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const errors: string[] = [];
    const home = "http://127.0.0.1:7802";
    page.on("pageerror", (e) => errors.push(`uncaught: ${e.message}`));
    page.on("console", (m) => {
      const from = m.location().url;
      // outside AI services may be unreachable from the test machine; everything the studio itself serves must load
      const outside = /Failed to load resource|net::ERR_|CORS policy/.test(m.text()) && !!from && !from.startsWith(home);
      if (m.type() === "error" && !outside) errors.push(`${m.text().slice(0, 300)} (${from})`);
    });
    await openStudio(page);
    await page.evaluate(() => {
      const pf = (window as any).__pulseforge;
      pf.useStudio.getState().setProject(pf.PROJECT_TEMPLATES.find((t: any) => t.id === "lofi-tape").create());
    });
    await page.keyboard.press("Shift"); // wakes the audio engine, presses nothing
    const offenders: string[] = [];
    const stuck: string[] = [];
    for (const name of pages) {
      await show(page, name);
      await page.screenshot({ path: `${RESULTS}/screens/${width}x${height}-${name}.png` });
      const out = await stickingOut(page);
      if (out.length) offenders.push(`layout/${width}x${height}-${name}: ${out.join("; ")}`);
      await expect.soft(page.locator(".page-crash"), `${name} page crashed`).toHaveCount(0);
      if (!RAIL[name] && !(await closedByEscape(page))) {
        stuck.push(`escape/${name}: Esc does not close it`);
        await page.locator(".modal").getByRole("button", { name: "Close", exact: true }).click();
        await expect(page.locator(".modal-backdrop"), `${name} did not close`).toHaveCount(0);
      }
    }
    report("screens.json", `${width}x${height}`, { offenders, errors, stuck });
    expect.soft(errors).toEqual([]);
    expect.soft(unknownOffenders("layout", offenders, KNOWN_ISSUES)).toEqual([]);
    if (pages.includes("settings")) expect.soft(unknownOffenders("escape", stuck, KNOWN_ISSUES)).toEqual([]);
  });
}
