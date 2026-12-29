import { test } from "@playwright/test";
import { openStudio, report } from "./helpers";
import { installSongsLab } from "./songs-lab";
const GENRES = ["trap", "drill", "boom-bap", "lofi", "rnb", "pop", "house", "techno", "dnb", "dubstep", "afrobeats", "reggaeton", "dancehall", "phonk", "jersey-club", "synthwave", "screwed"];
for (const g of GENRES) test(`genre ${g}`, async ({ page }) => {
  await openStudio(page); await page.evaluate(installSongsLab);
  report("songs.json", g, await page.evaluate(async (g) => { const p = (window as any).__pulseforge.produced(g, { genre: g, seed: 42, length: "standard" }); console.log(g); return (window as any).__songs.measure(g, p); }, g));
});
