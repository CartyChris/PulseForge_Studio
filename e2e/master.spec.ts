/** The Master panel with tones whose loudness, peak and width are known: live meter, reference A/B, listening checks, mix check. */
import { test, expect, type Page } from "@playwright/test";
import { goTo, openStudio, report } from "./helpers";

const FILE = "master.json";

/** Open Mix with a song of one 12 s, 997 Hz clip. */
async function song(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("pf_master_panel", '{"open":true}'));
  await openStudio(page);
  await page.click(".topbar .logo");
  await page.evaluate(async () => {
    const pf = (window as any).__pulseforge;
    await pf.engine.init();
    const rate = pf.engine.status().sampleRate, n = rate * 12;
    const make = (amp: number, hz: number, phase: number, right: number) => [1, right].map((s) => Float32Array.from({ length: n }, (_, i) => s * amp * Math.sin((2 * Math.PI * hz * i) / rate + phase)));
    const p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create();
    const asset = await pf.assetFromChannelData("tone", make(0.1, 997, 0, 1), rate, "import");
    const loudRef = await pf.assetFromChannelData("reference", make(0.4, 440, 0, 1), rate, "import");
    p.assets = [asset, loudRef];
    p.tracks = [{ id: "t", name: "t", color: "#888888", kind: "audio", height: 56, muted: false, soloed: false, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null }];
    p.clips = [{ id: "c", trackId: "t", kind: "audio", assetId: asset.id, startTick: 0, lengthTicks: 192 * 12, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [] }];
    pf.useStudio.getState().setProject(p);
    pf.useStudio.getState().setPlayMode("song");
  });
  await goTo(page, "Mix");
  await expect(page.locator(".mp-history")).toBeVisible();
  return errors;
}
/** Instead of the clip, put an exact tone into the master itself: what arrives there doesn't depend on the mixer. */
const feed = (page: Page, kind: "steady" | "opposite" | "between") => page.evaluate((kind) => {
  const w = window as any, pf = w.__pulseforge, dest = pf.engine.destination(), ctx = dest.context.rawContext, rate = ctx.sampleRate;
  pf.useStudio.getState().update((p: any) => ({ ...p, clips: [] }));
  w.__fed?.stop();
  const buf = ctx.createBuffer(2, rate, rate);
  // 997 Hz at -20 dBFS in both sides is -20 LUFS; a quarter of the sample rate at 45 degrees peaks between the samples
  for (const c of [0, 1]) for (let i = 0, x = buf.getChannelData(c); i < rate; i++) x[i] = kind === "between" ? 0.5 * Math.sin((Math.PI / 2) * i + Math.PI / 4) : (c && kind === "opposite" ? -1 : 1) * 0.1 * Math.sin((2 * Math.PI * 997 * i) / rate);
  const src = (w.__fed = ctx.createBufferSource());
  src.buffer = buf; src.loop = true; src.connect(dest.input); src.start();
}, kind);
const now = (page: Page) => page.evaluate(() => (window as any).__pulseforge.master.masterMeter.now);
const play = (page: Page) => page.evaluate(() => (window as any).__pulseforge.engine.play(0));
const stop = (page: Page) => page.evaluate(() => (window as any).__pulseforge.engine.stop());
/** level at the speakers over about a third of a second, dB RMS */
const heard = (page: Page, node: "output" | "mix" = "output") => page.evaluate(async (node) => {
  const { monitor } = (window as any).__pulseforge.master, at = monitor[node], an = at.context.createAnalyser();
  an.fftSize = 16384;
  at.connect(an);
  await new Promise((r) => setTimeout(r, 600));
  const x = new Float32Array(16384);
  an.getFloatTimeDomainData(x);
  at.disconnect(an);
  return 10 * Math.log10(x.reduce((s, v) => s + v * v, 0) / x.length + 1e-14);
}, node);

test("live loudness of a known tone, its history, and holding still when stopped", async ({ page }) => {
  const errors = await song(page);
  await feed(page, "steady");
  await play(page);
  await page.waitForTimeout(4500);
  const m = await now(page);
  report(FILE, "steady", m);
  for (const k of ["momentary", "shortTerm", "integrated"]) expect(Math.abs(m[k] + 20), `${k} ${m[k]}`).toBeLessThan(0.2);
  expect(Math.abs(m.truePeakDb + 20)).toBeLessThan(0.3);
  expect(m.correlation).toBeGreaterThan(0.99);
  await expect(page.locator('[data-v="whole"]')).toHaveText(/^-(19\.[89]|20\.[0-2])$/);
  await expect(page.locator("[data-advice]")).toHaveText(/quieter than streaming services play it/);
  await expect(page.locator('[data-v="mono"]')).toHaveText(/^Mono-safe/);
  expect(await page.evaluate(() => (window as any).__pulseforge.master.masterMeter.history.length)).toBeGreaterThan(30);
  // something is drawn, and React is not what draws it
  expect(await page.evaluate(() => [...document.querySelectorAll<HTMLCanvasElement>(".mp canvas")].map((c) => c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data.some((v) => v > 0)))).toEqual([true, true, true]);

  await page.evaluate(() => (window as any).__pulseforge.engine.pause());
  await page.waitForTimeout(300);
  const held = (await now(page)).blocks;
  await page.waitForTimeout(700);
  expect((await now(page)).blocks).toBe(held);
  await page.evaluate(() => (window as any).__pulseforge.engine.play()); // on from the same place: keeps counting
  await page.waitForTimeout(700);
  expect((await now(page)).blocks).toBeGreaterThan(held);
  await stop(page);
  await play(page); // from the top: starts over
  await page.waitForTimeout(700);
  expect((await now(page)).blocks).toBeLessThan(held);

  // folded away: nothing is drawn, and it stays folded next time
  await page.click(".mp-toggle");
  await expect(page.locator(".mp-history")).toHaveCount(0);
  await expect(page.locator(".mp-toggle")).toContainText(/-\d+\.\d LUFS/); // the bar still says how loud it is
  const frames = () => page.evaluate(() => (window as any).__pulseforge.master.drawStats.frames);
  await page.waitForTimeout(100);
  const before = await frames();
  await page.waitForTimeout(400);
  expect(await frames()).toBe(before);
  await goTo(page, "Beat");
  await goTo(page, "Mix");
  await expect(page.locator(".mp-toggle")).toHaveAttribute("aria-expanded", "false");
  expect(errors).toEqual([]);
});

test("opposite sides read -1, and a peak between samples reads above every sample", async ({ page }) => {
  await song(page);
  await feed(page, "opposite");
  await play(page);
  await page.waitForTimeout(1500);
  expect((await now(page)).correlation).toBeLessThan(-0.99);
  await expect(page.locator('[data-v="mono"]')).toHaveText(/Not mono-safe/);
  await page.getByRole("button", { name: "Mono", exact: true }).click();
  const mono = await heard(page);
  await page.getByRole("button", { name: "Sides only", exact: true }).click();
  const side = await heard(page);
  report(FILE, "opposite", { mono, side });
  expect(mono).toBeLessThan(-80); // cancels out completely
  expect(side).toBeGreaterThan(-24);
  await stop(page);

  await feed(page, "between");
  await page.getByRole("button", { name: "Sides only", exact: true }).click();
  await play(page);
  await page.waitForTimeout(1200);
  const m = await now(page);
  report(FILE, "between", m);
  expect(m.truePeakDb).toBeGreaterThan(m.samplePeakDb + 2.5);
  expect(Math.abs(m.truePeakDb + 6)).toBeLessThan(0.5);
});

test("reference: same loudness as the song with one key, looped, and gone from what you share", async ({ page }) => {
  await song(page);
  await page.getByLabel("Reference track", { exact: true }).locator("select").selectOption({ label: "reference (0:12)" });
  await page.waitForFunction(() => (window as any).__pulseforge.master.useReference.getState().status === "ready", undefined, { timeout: 20000 });
  await play(page);
  await page.waitForTimeout(3500);
  const song1 = await heard(page);
  await page.click(".topbar .logo");
  await page.keyboard.press("x");
  await expect(page.locator(".monitor-chip")).toContainText("the reference");
  const ref = await heard(page);
  const meter = await now(page);
  const pos = await page.evaluate(() => { const pf = (window as any).__pulseforge; return [pf.master.referencePosition(), pf.engine.positionTicks / 192]; }) as [number, number];
  await page.keyboard.press("x");
  const song2 = await heard(page);
  report(FILE, "reference", { song1, ref, song2, pos, lufs: meter.integrated });
  // raw, the reference is at least 12 dB hotter; 440 Hz and 997 Hz weigh about 0.6 dB differently in LUFS
  expect(Math.abs(ref - song1)).toBeLessThan(1);
  expect(Math.abs(ref - song1)).toBeGreaterThan(0.2);
  expect(Math.abs(song2 - song1)).toBeLessThan(0.2);
  expect(Math.abs(meter.integrated - (song1 + 3.01))).toBeLessThan(0.3); // the meter keeps measuring your song
  expect(Math.abs(pos[0] - pos[1])).toBeLessThan(0.15); // in step with it
  await page.evaluate(() => (window as any).__pulseforge.engine.seek(192 * 8));
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => { const pf = (window as any).__pulseforge; return [pf.master.referencePosition(), pf.engine.positionTicks / 192]; }) as [number, number];
  expect(after[0]).toBeGreaterThan(8);
  expect(Math.abs(after[0] - after[1])).toBeLessThan(0.15);
  await stop(page);

  await page.getByRole("button", { name: "Loop a part" }).click();
  await expect(page.getByLabel("Loop end")).toBeVisible();
  await page.getByRole("button", { name: "Play it" }).click();
  expect(await heard(page)).toBeGreaterThan(-40);
  await page.getByRole("button", { name: "Stop it" }).click();
  await expect(page.locator(".monitor-chip")).toHaveCount(0);

  await page.getByRole("button", { name: /Match EQ/ }).click();
  await expect(page.locator(".mp-match")).toBeVisible({ timeout: 20000 });
  const steps = () => page.evaluate(() => (window as any).__pulseforge.useStudio.getState().undoStack.length);
  const before = await steps();
  const go = page.getByRole("button", { name: "Go halfway there for me" });
  await go.click();
  expect(await steps()).toBe(before + 1);
  expect(await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.mixer.channels.find((c: any) => c.id === "master").effects[0].type)).toBe("eq3");
});

test("listening checks change what you hear, say so on every page, and never reach an export", async ({ page }) => {
  await song(page);
  const render = () => page.evaluate(async () => {
    const pf = (window as any).__pulseforge, r = await pf.renderProject(pf.useStudio.getState().project, (id: string) => pf.engine.getAssetBuffer(id), { toTick: 384, tailSec: 0.2 }, "t");
    let sum = 0, hash = 0;
    for (const c of r.channelData) for (let i = 0; i < c.length; i++) { sum += c[i] ** 2; hash = (Math.imul(hash, 31) + Math.round(c[i] * 1e7)) | 0; }
    return { hash, rms: Math.sqrt(sum / r.channelData[0].length / 2) };
  });
  const plain = await render();
  expect(plain.rms).toBeGreaterThan(0.03);
  await play(page);
  const normal = await heard(page);
  await page.getByRole("button", { name: "Dim", exact: true }).click();
  const dim = await heard(page);
  await page.getByRole("button", { name: "Dim", exact: true }).click();
  await page.getByRole("button", { name: "Phone speaker", exact: true }).click();
  await expect(page.locator(".monitor-chip")).toHaveText("Listening through: phone speaker");
  // a low note all but disappears on the phone and grows on the club system
  const low = () => page.evaluate(async () => {
    const { monitor } = (window as any).__pulseforge.master, ctx = monitor.mix.context, osc = ctx.createOscillator(), g = ctx.createGain();
    osc.frequency.value = 50; g.gain.value = 0.2; osc.connect(g); g.connect(monitor.mix); osc.start();
    await new Promise((r) => setTimeout(r, 200));
    const an = ctx.createAnalyser(); an.fftSize = 16384; an.smoothingTimeConstant = 0; monitor.output.connect(an);
    await new Promise((r) => setTimeout(r, 700));
    const f = new Float32Array(8192); an.getFloatFrequencyData(f);
    const k = Math.round((50 * 16384) / ctx.sampleRate);
    osc.stop(); g.disconnect(); monitor.output.disconnect(an);
    return Math.max(...f.slice(k - 2, k + 3));
  });
  const phone = await low();
  await page.getByRole("button", { name: "Club sub", exact: true }).click();
  const club = await low();
  await page.getByRole("button", { name: "Club sub", exact: true }).click();
  const flat = await low();
  report(FILE, "monitor", { normal, dim, phone, club, flat });
  expect(Math.abs(dim - normal + 20)).toBeLessThan(0.5);
  expect(phone).toBeLessThan(flat - 40);
  expect(club).toBeGreaterThan(flat + 0.8); // 8 dB up, turned down 6 so it can't clip
  await stop(page);

  for (const s of [{ listen: "mono" }, { listen: "side" }, { listen: "stereo", speaker: "phone" }, { speaker: "car" }, { speaker: "club" }, { speaker: null, dim: true }, { listen: "mono", speaker: "phone", dim: true, source: "reference" }]) {
    await page.evaluate((s) => (window as any).__pulseforge.master.useMonitor.getState().set(s), s);
    expect(await render(), JSON.stringify(s)).toEqual(plain);
  }
  await goTo(page, "Beat");
  await expect(page.locator(".monitor-chip")).toBeVisible();
  await page.locator(".monitor-chip").click();
  await expect(page.locator(".monitor-chip")).toHaveCount(0);
});

test("mix check finds the planted problems, and each fix is one undo step", async ({ page }) => {
  await song(page);
  await page.evaluate(() => {
    const s = (window as any).__pulseforge.useStudio.getState();
    s.update((p: any) => ({ ...p, clips: p.clips.map((c: any) => ({ ...c, gainDb: 24 })) }));
  });
  const checked = async () => { await page.getByRole("button", { name: /Check my mix|Check again/ }).click(); await expect(page.getByRole("button", { name: "Check again" })).toBeEnabled({ timeout: 30000 }); return page.locator("[data-finding]").evaluateAll((els) => els.map((e) => e.getAttribute("data-finding"))); };
  const found = await checked();
  report(FILE, "check", found);
  expect(found).toContain("clipping");
  expect(found).toContain("dull");
  const read = () => page.evaluate(() => { const s = (window as any).__pulseforge.useStudio.getState(); return { steps: s.undoStack.length, master: s.project.mixer.channels.find((c: any) => c.id === "master").volumeDb }; });
  const before = await read();
  await page.locator('[data-finding="clipping"] button').click();
  const after = await read();
  expect(after.steps).toBe(before.steps + 1);
  expect(after.master).toBeLessThan(-1.5);
  await expect(page.locator('[data-finding="clipping"] button')).toHaveText("Done");
  expect(await checked()).not.toContain("clipping");
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().undo());
  expect((await read()).master).toBe(before.master);
});

test("the panel fits at laptop, tablet and phone size, and beginners get one line", async ({ page }) => {
  await song(page);
  for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => { const s = (window as any).__pulseforge; s.master.useMonitor.getState().set({ speaker: "phone" }); });
    await page.waitForTimeout(300);
    const out = await page.evaluate(() => {
      const bad: string[] = [];
      for (const box of document.querySelectorAll<HTMLElement>(".mp, .mp-box")) {
        const b = box.getBoundingClientRect();
        if (box.scrollWidth > box.clientWidth + 1) bad.push(`${box.getAttribute("aria-label") ?? box.className} is ${box.scrollWidth - box.clientWidth}px too narrow`);
        for (const el of box.querySelectorAll<HTMLElement>("*")) { const r = el.getBoundingClientRect(); if (r.width && (r.right > b.right + 1 || r.left < b.left - 1)) bad.push(`${el.tagName} ${el.className} ${el.textContent?.slice(0, 20)}`); }
      }
      const chip = document.querySelector(".monitor-chip")!.getBoundingClientRect();
      if (chip.left < 0 || chip.right > innerWidth || chip.bottom > innerHeight) bad.push("chip off screen");
      return { bad, mixer: Math.round(document.querySelector(".mixer")!.getBoundingClientRect().height), wide: document.documentElement.scrollWidth - innerWidth };
    });
    report(FILE, `layout ${width}`, out);
    expect.soft(out.bad, `${width}`).toEqual([]);
    expect.soft(out.mixer, `mixer height at ${width}`).toBeGreaterThan(300);
    expect.soft(out.wide).toBeLessThanOrEqual(0);
  }
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().setLevel("beginner"));
  await expect(page.locator(".loud-line")).toHaveText(/^Loudness: /);
  await expect(page.locator(".mp")).toHaveCount(0);
});

test("performance read-out, and the studio still plays with the safest latency", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("pf_latency", "safest"));
  await song(page);
  await play(page);
  await page.waitForTimeout(3500);
  const m = await now(page);
  const load = await page.evaluate(() => { const { load, dropouts } = (window as any).__pulseforge.master.masterMeter; return { load, dropouts, ...(window as any).__pulseforge.engine.status() }; });
  report(FILE, "performance", load);
  expect(m.integrated).toBeGreaterThan(-30);
  if (load.load !== null) { expect(load.load).toBeGreaterThanOrEqual(0); expect(load.load).toBeLessThanOrEqual(1); }
  const info = page.locator(".engine-info").first();
  await expect(info).toHaveAttribute("title", /Dropouts since you opened the studio: \d+\nSounding right now: 1 notes/);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("pf-settings", { detail: "workspace" })));
  await expect(page.getByRole("radio", { name: "Safest" })).toHaveAttribute("aria-checked", "true");
});
