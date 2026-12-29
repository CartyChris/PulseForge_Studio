/** What the producer makes and the songs on Home, measured like a mix engineer would: every part, the whole mix, the master. */
import { test, expect } from "@playwright/test";
import { GENRE_IDS, type GenreId } from "../shared/producer";
import { BALANCE, kindOf, loudnessTarget, type Balance } from "../shared/part-levels";
import { openStudio, report } from "./helpers";
import { installSongsLab, type SongReport } from "./songs-lab";

const STARTERS = ["hiphop-90", "trap-140", "electronic-128", "uk-drill", "tech-house", "melodic-techno", "drum-and-bass", "amapiano", "synthwave", "hyperpop", "rnb-slow", "lofi-tape", "phonk-memphis", "screwed-tape", "sample-flip"];
for (const [kind, ids] of [["genre", GENRE_IDS], ["song", STARTERS]] as const) for (const id of ids) test(`${kind} ${id}`, async ({ page }) => {
  await openStudio(page);
  await page.evaluate(installSongsLab);
  report("songs.json", id, await page.evaluate(({ kind, id }) => {
    const pf = (window as any).__pulseforge;
    return (window as any).__songs.measure(id, kind === "genre" ? pf.produced(id, { genre: id, seed: 42 }) : pf.PROJECT_TEMPLATES.find((t: any) => t.id === id).create());
  }, { kind, id }));
});
void expect; void BALANCE; void kindOf; void loudnessTarget; type _X = [Balance, GenreId, SongReport];
