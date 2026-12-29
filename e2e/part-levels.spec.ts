/**
 * The loudness table the producer balances with (shared/part-levels.generated.ts) must match what the sounds really do.
 * `npm run levels` measures every sound and writes the table; without it a sample is checked.
 */
import { writeFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { KIT_ENERGY, PRESET_ENERGY } from "../shared/part-levels.generated";
import { openStudio } from "./helpers";
import { installSongsLab } from "./songs-lab";

const ALL = !!process.env.PF_LEVELS;

test("the loudness table matches the sounds", async ({ page }) => {
  test.setTimeout(ALL ? 1_800_000 : 180_000);
  await openStudio(page);
  await page.evaluate(installSongsLab);
  const { ids, kits } = await page.evaluate(() => { const pf = (window as any).__pulseforge; return { ids: pf.INSTRUMENT_PRESETS.map((p: any) => p.id) as string[], kits: pf.DRUM_KITS.map((k: any) => k.id) as string[] }; });
  const preset = (id: string) => page.evaluate((id) => (window as any).__songs.presetEnergy((window as any).__pulseforge.INSTRUMENT_PRESETS.find((p: any) => p.id === id)) as Promise<number[]>, id);
  const kit = (id: string) => page.evaluate((id) => (window as any).__songs.kitEnergy(id) as Record<string, number>, id);
  if (ALL) {
    const line = (k: string, v: string) => `  ${JSON.stringify(k)}: ${v},\n`;
    let text = "/**\n * Generated: run `npm run levels` after changing a kit, a preset or an instrument. Don't edit by hand.\n * How loud every built-in sound is, as K-weighted energy in dB (0 = one second at full scale).\n */\n/** One hit of each kit sound at full velocity, one channel. */\nexport const KIT_ENERGY: Record<string, Record<string, number>> = {\n";
    for (const id of kits) text += line(id, `{ ${Object.entries(await kit(id)).map(([r, v]) => `${JSON.stringify(r)}: ${v}`).join(", ")} }`);
    text += "};\n/** A short, a medium and a long note of each preset at two pitches (LENGTHS and levelPitches in part-levels.ts), both channels. */\nexport const PRESET_ENERGY: Record<string, number[]> = {\n";
    for (const id of ids) text += line(id, `[${(await preset(id)).join(", ")}]`);
    writeFileSync("shared/part-levels.generated.ts", `${text}};\n`);
    return;
  }
  expect(ids.filter((id) => !PRESET_ENERGY[id]), "run `npm run levels`: new presets are missing").toEqual([]);
  expect(kits.filter((id) => !KIT_ENERGY[id]), "run `npm run levels`: new kits are missing").toEqual([]);
  const off: string[] = [], worst = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));
  for (const id of ["forge-808-long", "bass-synth", "forge-reese-midnight", "forge-keys-dusty", "grand-piano", "forge-lead-festival", "forge-pad-aurora", "marimba", "flute", "supersaw-chords"]) {
    const now = await preset(id), d = worst(now, PRESET_ENERGY[id]!);
    if (d > 1.5) off.push(`${id}: ${d.toFixed(1)} dB (${now} instead of ${PRESET_ENERGY[id]})`);
  }
  for (const id of ["trap-808", "house", "lofi-dust", "amapiano"]) {
    const now = await kit(id), d = worst(Object.values(now), Object.keys(now).map((r) => KIT_ENERGY[id]![r]!));
    if (d > 1.5) off.push(`${id}: ${d.toFixed(1)} dB`);
  }
  expect(off, "run `npm run levels`").toEqual([]);
});
