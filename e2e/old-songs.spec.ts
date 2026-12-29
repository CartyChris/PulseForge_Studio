/** Songs made with the first version of the sound engine, opened today: the balance their makers left is still there. */
import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { openStudio, report } from "./helpers";
import { measureSong, type Sound } from "./old-songs/measure";

/** what the same songs measured in the version they were made with */
const then = JSON.parse(readFileSync("e2e/old-songs/then.json", "utf8")) as Record<string, { mix: Sound; parts: Record<string, Sound> }>;

for (const name of Object.keys(then)) {
  test(`${name}: as loud and as bright as it was, part by part`, async ({ page }) => {
    await openStudio(page);
    const saved = JSON.parse(readFileSync(`e2e/old-songs/${name}.json`, "utf8"));
    const song = await page.evaluate(async (p) => { const pf = (window as any).__pulseforge; await pf.saveProject(p); return (await pf.loadProjectWithRecovery(p.id)).project; }, saved);
    expect(song.soundVersion).toBe(2);
    const now = await page.evaluate(measureSong, song), was = then[name]!;
    const off = Object.fromEntries(Object.entries(was.parts).map(([k, v]) => [k, +((now.parts[k]?.lufs ?? -99) - v.lufs).toFixed(1)]));
    const bands = now.mix.bands.map((v, i) => +(v - was.mix.bands[i]!).toFixed(1));
    report("old-songs.json", name, { mix: +(now.mix.lufs - was.mix.lufs).toFixed(1), bands, parts: off });
    expect(Math.abs(now.mix.lufs - was.mix.lufs)).toBeLessThan(0.8);
    for (const d of bands) expect(Math.abs(d)).toBeLessThan(3);
    // stereo and a reverb that is really there may add a little; nothing may jump out of the mix or drop out of it
    for (const [part, d] of Object.entries(off)) expect(Math.abs(d), part).toBeLessThan(3.2);
  });
}
