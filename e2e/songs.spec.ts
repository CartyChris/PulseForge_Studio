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

/** What is wrong with a mix, in words; nothing when it is right. */
function faults(r: SongReport, genre: GenreId): string[] {
  const b = { ...BALANCE[genre] }, out: string[] = [], kick = r.parts.kick ?? 0;
  const within = (what: string, v: number | null | undefined, lo: number, hi: number) => { if (v === undefined || v === null || !(v >= lo && v <= hi)) out.push(`${r.id}: ${what} is ${v}, wanted ${lo} to ${hi}`); };
  b.hats = 10 * Math.log10(10 ** (b.hats / 10) + 10 ** (b.open / 10)); // open and closed are measured together here
  if (!r.finite) out.push(`${r.id}: NaN`);
  for (const [part, v] of Object.entries(r.parts)) if (v < -55) out.push(`${r.id}: ${part} is silent`);
  // each part near its place against the kick: loud enough to be heard, never on top of the drums
  for (const [part, room] of [["snare", 4], ["hats", 5], ["bass", 4], ["chords", 4.5], ["melody", 4.5], ["counter", 5]] as const) if (r.parts[part] !== undefined) within(`${part} against the kick`, Math.round((r.parts[part]! - kick) * 10) / 10, b[part] - room, b[part] + room);
  within("loudness", r.lufs, loudnessTarget({ genre }) - 2.5, loudnessTarget({ genre }) + 2);
  within("true peak", r.truePeak, -8, -1);
  if (r.id !== "sample-flip") within("width (side against middle, dB)", r.widthDb, -27, -8); // drums and bass only: nothing to spread yet
  within("side below 120 Hz against the middle", r.lowSideDb, -200, -25);
  if (r.mask !== null) within("bass against kick under the kick's hits", r.mask, -90, 6);
  within("what still rings three seconds after the end", r.tailDb, -200, -45);
  return out;
}

if (!ALL) {
  // every song's mix; part by part for one of each kind, which is where the time goes
  const FULL = new Set(["trap-140", "electronic-128", "uk-drill", "drum-and-bass", "amapiano", "synthwave", "hyperpop", "rnb-slow", "lofi-tape", "dubstep"]);
  const quick = (id: string) => ({ bars: 4, rate: 22050, limit: false, parts: FULL.has(id) });
  const ids = Object.keys(SONGS);
  for (let from = 0; from < ids.length; from += 5) test(`finished songs are mixed: ${ids.slice(from, from + 5).join(", ")}`, async ({ page }) => {
    await openStudio(page);
    await page.evaluate(installSongsLab);
    const wrong: string[] = [];
    for (const id of ids.slice(from, from + 5)) {
      const r = await measure(page, "song", id, quick(id));
      report("songs.json", id, r);
      wrong.push(...faults(r, SONGS[id]!));
    }
    expect(wrong).toEqual([]);
  });

  // the genres no finished song covers, part by part; the songs above are the producer's other thirteen
  test("the producer's other genres are mixed", async ({ page }) => {
    await openStudio(page);
    await page.evaluate(installSongsLab);
    const wrong: string[] = [], covered = new Set(Object.values(SONGS));
    for (const g of GENRE_IDS.filter((x) => !covered.has(x))) {
      const r = await measure(page, "genre", g, quick(g));
      report("songs.json", g, r);
      wrong.push(...faults(r, g));
    }
    expect(wrong).toEqual([]);
  });

  test("Home: listen to a finished song, then open it and find it whole", async ({ page }) => {
    await openStudio(page);
    const tiles = page.locator(".song-tile");
    await expect(tiles).toHaveCount(ids.length);
    const play = page.getByRole("button", { name: "Listen to Night Bus" });
    await play.click();
    const stop = page.getByRole("button", { name: "Stop Night Bus" });
    await expect(stop.locator(".song-wait")).toHaveCount(0, { timeout: 60_000 }); // rendered, and playing
    await expect(stop).toBeVisible();
    await stop.click();
    await expect(play).toBeVisible();
    const started = Date.now();
    await page.getByRole("button", { name: /^Night Bus/ }).click();
    await page.waitForFunction(() => (window as any).__pulseforge.useStudio.getState().project.name === "Night Bus");
    expect(Date.now() - started).toBeLessThan(5000);
    const p = await page.evaluate(() => { const p = (window as any).__pulseforge.useStudio.getState().project; return { sections: p.sections.length, markers: p.markers.length, moves: p.clips.filter((c: any) => c.kind === "automation").length }; });
    expect(p.sections).toBeGreaterThanOrEqual(6);
    expect(p.markers).toBeGreaterThanOrEqual(3);
    expect(p.moves).toBeGreaterThanOrEqual(2);
  });
}
