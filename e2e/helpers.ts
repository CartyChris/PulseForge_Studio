/** Shared by the browser specs: open the studio past onboarding, and move around it. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";

export const RESULTS = "e2e-results";

export async function openStudio(page: Page, level: "beginner" | "intermediate" | "expert" = "expert"): Promise<void> {
  await page.addInitScript((lv) => {
    localStorage.setItem("pf_level", lv);
    localStorage.setItem("pf_onboarded", "1");
    localStorage.setItem("pf_ai", "1");
  }, level);
  await page.goto("/");
  await page.waitForSelector(".topbar", { timeout: 20000 });
  await page.waitForFunction(() => (window as any).__pulseforge?.useStudio.getState().projectLoaded, undefined, { timeout: 20000 });
}

/** Click a section in the left rail by its exact label, and wait for its page. */
export async function goTo(page: Page, label: string): Promise<void> {
  await page.locator(".nav-rail button.nav-item").filter({ has: page.locator(`.nav-lbl:text-is("${label}")`) }).click();
  await expect(page.locator(".page-loading")).toHaveCount(0);
  // a page slides in for a moment: a place measured before it stands still is a few pixels off when the mouse gets there
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.playState === "running" && Number.isFinite(a.effect?.getComputedTiming().endTime)).map((a) => a.finished.catch(() => {}))));
}

/** Merge into a JSON report under e2e-results (specs restart their worker after a failure, so nothing is kept in memory). */
export function report(file: string, key: string, value: unknown): void {
  mkdirSync(RESULTS, { recursive: true });
  const at = path.join(RESULTS, file);
  let all: Record<string, unknown> = {};
  try { all = JSON.parse(readFileSync(at, "utf8")); } catch {}
  console.log(`${file} ${key}: ${JSON.stringify(value)}`); // the log is easier to reach than the uploaded file
  writeFileSync(at, JSON.stringify({ ...all, [key]: value }, null, 1));
}

/** Print offenders that are already known, and return the rest: only those fail a test. `id` is the part before ": ". */
export function unknownOffenders(area: string, offenders: string[], known: Record<string, string>): string[] {
  const id = (o: string) => o.split(": ")[0]!;
  const seen = new Set(offenders.map(id));
  for (const o of offenders) if (known[id(o)]) console.log(`KNOWN ISSUE  ${o}  [${known[id(o)]}]`);
  for (const k of Object.keys(known)) if (k.startsWith(`${area}/`) && !seen.has(k)) console.log(`FIXED? ${k} did not fail this time: if the bug is fixed, remove it from KNOWN_ISSUES`);
  return offenders.filter((o) => !known[id(o)]);
}
