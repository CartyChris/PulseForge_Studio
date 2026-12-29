import { test } from "@playwright/test";
import { openStudio } from "./helpers";
import { installSongsLab } from "./songs-lab";
for (let part = 0; part < 10; part++) test(`preset levels ${part}`, async ({ page }) => {
  test.setTimeout(900_000);
  await openStudio(page); await page.evaluate(installSongsLab);
  const n = await page.evaluate(() => (window as any).__pulseforge.INSTRUMENT_PRESETS.length);
  const t = Date.now();
  for (let i = part; i < n; i += 10) console.log("LEVEL " + JSON.stringify(await page.evaluate(async (i) => { const p = (window as any).__pulseforge.INSTRUMENT_PRESETS[i]; return [p.id, await (window as any).__songs.presetEnergy(p)]; }, i)));
  console.log("took", Date.now() - t);
});
