/**
 * What the producer makes and the finished songs on Home, measured like a mix engineer would: each part against
 * the kick, the whole mix, the master. PF_SONGS=all measures every genre and song in full and only prints
 * (that is where STRIPS in shared/part-levels.ts comes from).
 */
import { test, expect, type Page } from "@playwright/test";
import { GENRE_IDS, type GenreId } from "../shared/producer";
import { BALANCE, loudnessTarget } from "../shared/part-levels";
import { openStudio, report } from "./helpers";
import { installSongsLab, type SongReport } from "./songs-lab";

const SONGS: Record<string, GenreId> = {
  "hiphop-90": "boom-bap", "trap-140": "trap", "electronic-128": "house", "uk-drill": "drill", "tech-house": "house", "melodic-techno": "techno", "drum-and-bass": "dnb", amapiano: "afrobeats",
  synthwave: "synthwave", hyperpop: "pop", "rnb-slow": "rnb", "lofi-tape": "lofi", "phonk-memphis": "phonk", "screwed-tape": "screwed", "sample-flip": "boom-bap",
};
const ALL = !!process.env.PF_SONGS;

const measure = (page: Page, kind: "genre" | "song", id: string, opts: object): Promise<SongReport> => page.evaluate(({ kind, id, opts }) => {
  const pf = (window as any).__pulseforge;
  return (window as any).__songs.measure(id, kind === "genre" ? pf.produced(id, { genre: id, seed: 42 }) : pf.PROJECT_TEMPLATES.find((t: any) => t.id === id).create(), opts);
}, { kind, id, opts });

if (ALL) for (const [kind, ids] of [["genre", GENRE_IDS], ["song", Object.keys(SONGS)]] as const) for (const id of ids) test(`numbers: ${kind} ${id}`, async ({ page }) => {
  await openStudio(page);
  await page.evaluate(installSongsLab);
  report("songs.json", id, await measure(page, kind, id, {}));
});
