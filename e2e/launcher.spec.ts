/** The Live page: slots start on the bar and only their column sounds, a performance lands in the Song as it was played, and it all fits. */
import { test, expect, type Page } from "@playwright/test";
import { goTo, openStudio, report } from "./helpers";

const FILE = "launcher.json";

/** A song of two short tones a channel: scene 1 = low drum at 300 Hz and bass at 700, scene 2 = the same parts at 450 and 1100. 240 BPM: a bar is a second. */
async function jamSong(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const pf = (window as any).__pulseforge, RATE = 44100, S = pf.useStudio.getState();
    const p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create();
    const base = { muted: false, soloed: false, color: "#888888" };
    const tone = (hz: number) => { const b = new AudioBuffer({ length: RATE * 0.1, numberOfChannels: 1, sampleRate: RATE }), x = b.getChannelData(0); for (let i = 0; i < x.length; i++) x[i] = 0.3 * Math.sin((2 * Math.PI * hz * i) / RATE) * Math.min(1, (x.length - i) / 400); return b; };
    const HZ: Record<string, number> = { "Kick": 300, "Snare": 450, "Bass": 700, "Bass 2": 1100 };
    const buffers = new Map(Object.entries(HZ).map(([k, hz]) => [`a-${k}`, tone(hz)]));
    p.bpm = 240;
    p.channels = Object.keys(HZ).map((name) => ({ ...base, id: `c-${name}`, name, volumeDb: 0, pan: 0, mixerChannelId: null, instrument: { type: "sampler", assetId: `a-${name}`, params: { rootNote: 60, attack: 0.001, release: 0.01 } } }));
    p.assets = [...buffers].map(([id, b]) => ({ id, name: id, durationSec: b.duration, sampleRate: RATE, channels: 1, source: "import", blobKey: id, originalBlobKey: null, licenseNote: "", tags: [], favorite: false, bpmEstimate: null, keyEstimate: null, aiMeta: null }));
    const step = (index: number) => ({ index, velocity: 1, probability: 1, micro: 0 });
    p.patterns = [
      { id: "one", name: "One", color: "#e8663c", lengthSteps: 16, swing: 0, notes: {}, steps: { "c-Kick": [step(0), step(8)], "c-Bass": [step(4)] } },
      { id: "two", name: "Two", color: "#4cc2ff", lengthSteps: 16, swing: 0, notes: {}, steps: { "c-Snare": [step(0), step(8)], "c-Bass 2": [step(4), step(12)] } },
    ];
    p.tracks = []; p.clips = [];
    for (const c of p.mixer.channels) c.effects = [];
    await pf.engine.init();
    for (const [id, b] of buffers) pf.engine.setAssetBuffer(id, b);
    S.setProject(p);
    pf.Tone.getContext().lookAhead = 0.25; // a slow test machine must not be what is measured
    const ctx = pf.engine.destination().context.rawContext, tap = ctx.createAnalyser();
    tap.fftSize = 32768;
    pf.Tone.connect(pf.engine.destination(), tap);
    /** how much of a tone there is between two moments of the audio clock */
    const level = (x: Float32Array, from: number, to: number, hz: number, rate: number) => { let a = 0, b = 0, n = 0; for (let i = Math.max(0, Math.round(from * rate)); i < Math.min(x.length, to * rate); i++) { const w = (2 * Math.PI * hz * i) / rate; a += x[i]! * Math.cos(w); b += x[i]! * Math.sin(w); n++; } return (2 * Math.hypot(a, b)) / Math.max(1, n); };
    (window as any).__jam = {
      pf, HZ, level, buffers,
      /** which channels sound in the 60 ms after each half beat from tick `from` to `to`, by the audio clock: [tick, names] */
      async listen(from: number, to: number) {
        const eng = pf.engine, out: [number, string[]][] = [], x = new Float32Array(32768);
        for (let tick = from; tick < to; tick += 48) {
          const at = eng.startedAt.time + tick / 384 + 0.015;
          while (eng.audioTime < at + 0.08) await new Promise((r) => setTimeout(r, 4));
          tap.getFloatTimeDomainData(x);
          const end = eng.audioTime, start = x.length / ctx.sampleRate - (end - at);
          if (start < 0) { out.push([tick, ["missed"]]); continue; }
          out.push([tick, Object.keys(HZ).filter((k) => level(x, start, start + 0.06, HZ[k]!, ctx.sampleRate) > 0.04)]);
        }
        return out;
      },
    };
  });
}

/** the slot in this column (Drums, Bass) and scene */
const slot = (page: Page, column: string, scene: string) => page.locator(`.lv-slot[aria-label$=", ${column}, ${scene}"]`);

test("slots start on the bar with only their column's sounds; the recording plays back as it was performed", async ({ page }) => {
  await openStudio(page);
  await jamSong(page);
  await goTo(page, "Live");
  await page.getByRole("button", { name: "Fill from my patterns" }).click();
  await expect(page.locator(".lv-slot.full")).toHaveCount(4);
  await expect(page.locator(".lv-name span")).toHaveText(["Drums", "Bass"]);
  await page.getByRole("button", { name: "Record into Song" }).click();
  await slot(page, "Drums", "One").click();
  await expect(slot(page, "Drums", "One")).toHaveAttribute("data-state", "playing");
  // the bass of the other scene joins: queued first, then on the bar line
  await page.waitForFunction(() => (window as any).__pulseforge.engine.heardTick % 384 < 200);
  await slot(page, "Bass", "Two").click();
  await expect(slot(page, "Bass", "Two")).toHaveAttribute("data-state", /queued|playing/);
  const begun = await page.evaluate(() => (window as any).__pulseforge.engine.launched.map((c: any) => c.startTick));
  expect(begun).toHaveLength(2);
  expect(begun[0]).toBe(0);
  expect(begun[1]! % 384).toBe(0);
  expect(begun[1]).toBeGreaterThan(0);
  const heard = await page.evaluate((from) => (window as any).__jam.listen(from, from + 384), begun[1]!);
  await expect(slot(page, "Bass", "Two")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Stop Drums", exact: true }).click();
  const stopped = await page.evaluate(async () => { const { engine } = (window as any).__pulseforge, end = engine.launched.find((c: any) => c.endTick !== null)!.endTick; return { end, after: await (window as any).__jam.listen(end, end + 384) }; });
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
  const log = await page.evaluate(() => (window as any).__pulseforge.engine.launchLog.map((c: any) => ({ ...c })));
  await page.keyboard.press("Space");
  const r = await page.evaluate(async () => {
    const { pf, HZ, level, buffers } = (window as any).__jam, s = pf.useStudio.getState(), p = s.project;
    const x = await pf.renderProject(p, (id: string) => buffers.get(id) ?? null, { sampleRate: 44100, tailSec: 0.2 }, "jam"), mono = x.channelData[0] as Float32Array;
    const at: [number, string][] = [];
    for (let tick = 0; tick < x.durationSec * 384; tick += 96) for (const k of Object.keys(HZ)) if (level(mono, tick / 384 + 0.01, tick / 384 + 0.07, HZ[k]!, 44100) > 0.04) at.push([tick, k]);
    return { playing: pf.engine.playing, rendered: at, undo: s.undoStack.length, tracks: p.tracks.map((t: any) => t.name), clips: p.clips.map((c: any) => [p.tracks.find((t: any) => t.id === c.trackId).name, c.startTick, c.lengthTicks]), end: Math.max(...p.clips.map((c: any) => c.startTick + c.lengthTicks)) };
  });
  report(FILE, "jam", { begun, heard, stopped, log, r });
  const want = (tick: number, drums: boolean) => { const at = tick % 384; return [...(drums && at % 192 === 0 ? ["Kick"] : []), ...(at === 96 || at === 288 ? ["Bass 2"] : [])]; };
  const ok = (rows: [number, string[]][], drums: boolean) => { const got = rows.filter(([, x]) => x[0] !== "missed"); expect(got.length, JSON.stringify(rows)).toBeGreaterThan(3); for (const [tick, x] of got) expect(x, `tick ${tick}: ${JSON.stringify(rows)}`).toEqual(want(tick, drums)); };
  ok(heard, true);
  ok(stopped.after, false);
  // what the Song plays, against the list of what was started and stopped
  const hits: [number, string][] = [];
  for (let tick = 0; tick < r.end; tick += 96) for (const [name, patternId, steps] of [["Kick", "one", [0, 192]], ["Bass 2", "two", [96, 288]]] as const) {
    const c = log.find((l: any) => l.patternId === patternId);
    if (c && tick >= c.startTick && tick < (c.endTick ?? r.end) && (steps as readonly number[]).includes((tick - c.startTick) % 384)) hits.push([tick, name]);
  }
  expect(hits.length).toBeGreaterThan(5);
  expect(r.rendered).toEqual(hits);
  expect(r.playing).toBe(false);
  expect(r.tracks).toEqual(["Drums", "Bass"]);
  expect(r.clips).toEqual([["Drums", 0, stopped.end], ["Bass", begun[1], r.end - begun[1]!]]);
  expect(r.end % 384).toBe(0);
  // one undo takes the whole take back
  await page.keyboard.press("ControlOrMeta+z");
  expect(await page.evaluate(() => { const p = (window as any).__pulseforge.useStudio.getState().project; return [p.clips.length, p.tracks.length, p.patterns.length, p.live.scenes.length]; })).toEqual([0, 0, 2, 2]);
});

test("scenes by key, what follows a slot, capture without having recorded, and back to the Song", async ({ page }) => {
  await openStudio(page);
  await jamSong(page);
  await goTo(page, "Live");
  await page.getByRole("button", { name: "Fill from my patterns" }).click();
  // after 1 bar: the next slot
  await slot(page, "Drums", "One").click({ button: "right" });
  await page.getByRole("menuitem", { name: /What comes after/ }).click();
  await page.getByRole("menuitem", { name: /next slot/ }).click();
  await page.getByRole("menuitem", { name: "After 1 bar", exact: true }).click();
  await expect(slot(page, "Drums", "One")).toContainText("1 then next");
  await page.keyboard.press("1");
  await page.waitForFunction(() => (window as any).__pulseforge.engine.heardTick > 600);
  await page.keyboard.press("Shift+w");
  const log = await page.evaluate(async () => {
    const { engine } = (window as any).__pulseforge;
    const end = Math.max(...engine.launchLog.map((c: any) => c.endTick ?? 0));
    while (engine.heardTick < end + 20) await new Promise((r) => setTimeout(r, 20));
    return engine.launchLog.map((c: any) => [c.patternId, c.startTick, c.endTick]);
  });
  report(FILE, "follow", log);
  const drums = log.filter((_: unknown, i: number) => i !== 1);
  expect(log[0]).toEqual(["one", 0, 384]); // followed after its bar
  expect(log[1].slice(0, 2)).toEqual(["one", 0]);
  expect(log[1][2] % 384).toBe(0);
  expect(drums[1]).toEqual(["two", 384, null]); // no rule of its own: it plays on
  await page.getByRole("button", { name: "Capture 8 bars" }).click();
  await expect(page.locator(".toast.success")).toContainText("Captured: 3 clips");
  // Song page: the set plays on until it is stopped, then Play plays the song
  await page.keyboard.press("Space");
  await goTo(page, "Song");
  await expect(page.locator(".pl-track-head .name")).toHaveText(["Drums", "Bass"]);
  expect(await page.evaluate(() => [(window as any).__pulseforge.engine.performing, (window as any).__pulseforge.useStudio.getState().playMode])).toEqual([false, "song"]);
  // the grid comes back with the song after a reload
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().save(true));
  const back = await page.evaluate(async () => { const pf = (window as any).__pulseforge, id = pf.useStudio.getState().project.id; return (await pf.loadProjectWithRecovery(id)).project.live; });
  expect(back.scenes).toHaveLength(2);
  expect(Object.values(back.scenes[0].follow)).toEqual([{ bars: 1, action: "next" }]);
});

for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]] as const) {
  test(`the grid fits at ${width}: it scrolls inside itself, nothing sticks out, no errors`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|net::ERR_|CORS/.test(m.text())) errors.push(m.text().slice(0, 300)); });
    await openStudio(page);
    await page.evaluate(() => { const pf = (window as any).__pulseforge; pf.useStudio.getState().setProject(pf.PROJECT_TEMPLATES.find((t: any) => t.id === "lofi-tape").create()); });
    await goTo(page, "Live");
    await page.getByRole("button", { name: "Fill from my song's sections" }).click();
    await page.getByRole("button", { name: "Columns", exact: true }).click();
    const r = await page.evaluate(() => {
      const box = document.querySelector(".lv-scroll")!.getBoundingClientRect(), page = document.querySelector(".lv-page")!.getBoundingClientRect(), out: string[] = [];
      for (const el of document.querySelectorAll<HTMLElement>(".lv-bar button, .lv-bar select, .lv-note button")) { const b = el.getBoundingClientRect(); if (b.width && (b.left < page.left - 1 || b.right > page.right + 1)) out.push(`${el.textContent} ${b.left}-${b.right}`); }
      for (const el of document.querySelectorAll<HTMLElement>(".lv-grid button, .lv-grid input")) { const b = el.getBoundingClientRect(), cell = el.closest(".lv-head, .lv-slot, .lv-scene, .lv-foot, .lv-corner")!.getBoundingClientRect(); if (b.left < cell.left - 1.5 || b.right > cell.right + 1.5) out.push(`${el.getAttribute("aria-label") ?? el.textContent} past its cell by ${Math.round(Math.max(cell.left - b.left, b.right - cell.right))}`); }
      const slots = [...document.querySelectorAll(".lv-slot")].map((el) => el.getBoundingClientRect());
      return { out, wide: document.documentElement.scrollWidth - innerWidth, boxRight: box.right - innerWidth, height: box.height, slots: slots.length, small: Math.min(...slots.map((b) => Math.min(b.width, b.height))), scenes: document.querySelectorAll(".lv-row").length };
    });
    report(FILE, `fit ${width}`, { ...r, errors });
    expect(r.out).toEqual([]);
    expect(r.wide).toBeLessThanOrEqual(0);
    expect(r.boxRight).toBeLessThanOrEqual(1);
    expect(r.height).toBeGreaterThan(200);
    expect(r.scenes).toBeGreaterThan(2);
    expect(r.small).toBeGreaterThanOrEqual(44);
    expect(errors).toEqual([]);
  });
}

test("a MIDI pad starts a scene, Space brings the same slots back, and a jam over the song is written on top of it", async ({ page }) => {
  await page.addInitScript(() => {
    const input: any = { id: "fake", name: "Fake Pads", state: "connected", onmidimessage: null };
    Object.defineProperty(navigator, "requestMIDIAccess", { configurable: true, value: async () => ({ inputs: new Map([["fake", input]]), onstatechange: null }) });
    (window as any).midiReady = () => !!input.onmidimessage;
    (window as any).midi = (...data: number[]) => input.onmidimessage?.({ data: new Uint8Array(data), timeStamp: performance.now() });
  });
  await openStudio(page);
  await jamSong(page);
  await goTo(page, "Live");
  await page.getByRole("button", { name: "Fill from my patterns" }).click();
  await page.locator(".lv-scene-name", { hasText: "Two" }).click();
  await page.getByRole("menuitem", { name: "Link to a MIDI pad" }).click();
  await expect(page.locator(".live-hud")).toContainText("Live: scene 2");
  await page.waitForFunction(() => (window as any).midiReady());
  await page.evaluate(() => (window as any).midi(0x90, 40, 100));
  await expect(page.locator(".live-hud")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__pulseforge.engine.playing)).toBe(false); // the press that teaches it starts nothing
  await page.evaluate(() => (window as any).midi(0x90, 40, 100));
  await expect(slot(page, "Drums", "Two")).toHaveAttribute("data-state", "playing");
  await expect(slot(page, "Bass", "Two")).toHaveAttribute("data-state", "playing");
  await page.keyboard.press("Space");
  await expect(slot(page, "Bass", "Two")).not.toHaveAttribute("data-state", "playing");
  await page.keyboard.press("Space");
  await expect(slot(page, "Bass", "Two")).toHaveAttribute("data-state", "playing");
  await page.keyboard.press("Space");
  // over a song: the arrangement plays, the slot joins it on the next beat
  await page.evaluate(() => {
    const s = (window as any).__pulseforge.useStudio.getState();
    s.dispatch({ type: "createTrack", name: "Song", kind: "pattern" });
    const trackId = (window as any).__pulseforge.useStudio.getState().project.tracks[0].id;
    s.dispatch({ type: "placePatternClip", trackId, patternId: "one", startTick: 0, lengthTicks: 384 * 4 });
    s.setPlayMode("song");
    void (window as any).__pulseforge.engine.play(0);
  });
  await page.getByLabel("When started slots come in").selectOption("1/4");
  await page.getByLabel("Where the recording goes").selectOption("over");
  await page.getByRole("button", { name: "Record into Song" }).click();
  await page.waitForFunction(() => (window as any).__pulseforge.engine.heardTick > 120);
  await slot(page, "Bass", "Two").click();
  await expect(slot(page, "Bass", "Two")).toHaveAttribute("data-state", "playing");
  const began = await page.evaluate(() => (window as any).__pulseforge.engine.launched[0].startTick);
  const from = Math.ceil(began / 384) * 384;
  const both = await page.evaluate((at) => (window as any).__jam.listen(at, at + 384), from);
  await page.keyboard.press("Space");
  const p = await page.evaluate(() => { const q = (window as any).__pulseforge.useStudio.getState().project; return q.clips.map((c: any) => [q.tracks.find((t: any) => t.id === c.trackId).name, c.startTick, c.lengthTicks]); });
  report(FILE, "over", { began, both, p });
  expect(await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().playMode)).toBe("song"); // picked by hand: stopping doesn't change it
  expect(began % 96).toBe(0);
  const seen = both.filter(([, x]: [number, string[]]) => x[0] !== "missed");
  expect(seen.length).toBeGreaterThan(3);
  for (const [tick, x] of seen) {
    const song = tick < 1536 ? (tick % 192 === 0 ? ["Kick"] : tick % 384 === 96 ? ["Bass"] : []) : [], own = (tick - began) % 192 === 96 ? ["Bass 2"] : [];
    expect([...x].sort(), JSON.stringify({ began, both })).toEqual([...song, ...own].sort());
  }
  expect(p[0]).toEqual(["Song", 0, 1536]);
  expect(p[1]!.slice(0, 2)).toEqual(["Bass", began]);
  expect((p[1]![1] + p[1]![2]) % 384).toBe(0);
});
