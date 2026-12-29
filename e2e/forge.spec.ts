/** Forge in the real app: its worklet plays live and in exports, knobs reach a ringing note, and the panel fits every screen. */
import { test, expect, type Page } from "@playwright/test";
import { goTo, openStudio, report, RESULTS } from "./helpers";

/** A song with one Forge channel holding one long note, opened in the studio. */
async function openForge(page: Page, presetId: string, level: "beginner" | "intermediate" | "expert" = "expert"): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`uncaught: ${e.message}`));
  page.on("console", (m) => { if (/\[pulseforge\]/.test(m.text()) || (m.type() === "error" && !/Failed to load resource|net::ERR_|CORS/.test(m.text()))) errors.push(m.text().slice(0, 300)); });
  await openStudio(page, level);
  await page.evaluate((id) => {
    const pf = (window as any).__pulseforge, preset = pf.INSTRUMENT_PRESETS.find((x: any) => x.id === id);
    const p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create();
    p.channels = [{ id: "fg", name: "Forge", color: "#ff6a3d", instrument: { type: "synth", synthId: "forge", presetId: id, params: preset.params }, volumeDb: 0, pan: 0, muted: false, soloed: false, mixerChannelId: null }];
    p.patterns = [{ id: "pat", name: "x", color: "#888888", lengthSteps: 64, swing: 0, steps: {}, notes: { fg: [{ id: "n", pitch: 48, startTick: 0, lengthTicks: 1536, velocity: 0.8, pan: 0, probability: 1 }] } }];
    p.tracks = [{ id: "t", name: "t", color: "#888888", kind: "pattern", height: 56, muted: false, soloed: false, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null }];
    p.clips = [{ id: "c", trackId: "t", kind: "pattern", startTick: 0, lengthTicks: 1536, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [], patternId: "pat" }];
    pf.useStudio.getState().setProject(p);
  }, presetId);
  return errors;
}

/** What the speakers get: level and brightness (share above 1.5 kHz), averaged over a moment. */
const listen = (page: Page, ms = 600) => page.evaluate(async (ms) => {
  const pf = (window as any).__pulseforge, tap = pf.engine.getVizTap().mono as AnalyserNode, x = new Float32Array(2048), f = new Float32Array(1024);
  let sum = 0, n = 0, hi = 0, all = 0;
  for (const end = performance.now() + ms; performance.now() < end; await new Promise((r) => setTimeout(r, 40))) {
    tap.getFloatTimeDomainData(x); tap.getFloatFrequencyData(f);
    for (const v of x) sum += v * v; n += x.length;
    f.forEach((d, i) => { const e = 10 ** (d / 10); if (!Number.isFinite(e)) return; all += e; if (i * (tap.context.sampleRate / 2048) > 1500) hi += e; });
  }
  return { db: 20 * Math.log10(Math.sqrt(sum / n) + 1e-9), bright: hi / (all || 1) };
}, ms);

test("a Forge sound plays live, turns with a knob while it rings, and exports the same", async ({ page }) => {
  const errors = await openForge(page, "forge-pad-velour");
  await goTo(page, "Instrument");
  await expect(page.getByTestId("forge")).toBeVisible();
  await page.evaluate(async () => { const pf = (window as any).__pulseforge; pf.engine.setPlayContext("song", null); await pf.engine.play(0); });
  await page.waitForTimeout(2200);
  const dark = await listen(page);
  const rebuilds = await page.evaluate(() => (window as any).__pulseforge.engine.rebuildCount);
  const cutoff = page.getByRole("slider", { name: "Cutoff" });
  await cutoff.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press("PageUp");
  await page.waitForTimeout(300);
  const open = await listen(page);
  const now = await page.evaluate(() => { const pf = (window as any).__pulseforge; return { playing: pf.engine.playing, rebuilds: pf.engine.rebuildCount, inside: pf.engine.instrumentOf("fg").now() }; });
  await page.evaluate(() => (window as any).__pulseforge.engine.stop());
  await page.waitForTimeout(2500);
  const after = await listen(page, 300);

  const r = await page.evaluate(async () => {
    const pf = (window as any).__pulseforge, project = pf.useStudio.getState().project;
    const once = () => pf.renderProject(project, () => null, { sampleRate: 48000, tailSec: 2 }, `forge-${Math.random()}`);
    const a = await once(), b = await once();
    const x = a.channelData[0] as Float32Array, y = b.channelData[0] as Float32Array;
    // both sides together, as the live tap hears them
    const rms = (from: number, to: number) => { let s = 0; for (let i = from * 48000; i < to * 48000; i++) s += ((x[i]! + a.channelData[1][i]!) / 2) ** 2; return 20 * Math.log10(Math.sqrt(s / ((to - from) * 48000)) + 1e-9); };
    const right = a.channelData[1] as Float32Array;
    let diff = 0, width = 0; for (let i = 0; i < x.length; i++) { diff = Math.max(diff, Math.abs(x[i]! - y[i]!)); width = Math.max(width, Math.abs(x[i]! - right[i]!)); }
    return { sec: a.durationSec, len: x.length, hold: rms(3, 4), end: rms(9.5, 10), diff, width, start: x.findIndex((v) => Math.abs(v) > 1e-6) };
  });
  report("forge.json", "live and export", { dark, open, after, now, r });
  expect(dark.db).toBeGreaterThan(-40);
  expect(open.bright).toBeGreaterThan(dark.bright * 1.5);
  expect(now.playing).toBe(true);
  expect(now.rebuilds, "turning a knob must not restart the sound").toBe(rebuilds);
  expect(now.inside?.on).toBe(true);
  expect(after.db).toBeLessThan(-60);
  // the export: 8 s of song and 2 s of tail, as loud as it was live, its first note there, and the same every time
  expect(r.sec).toBeCloseTo(10, 1);
  expect(r.len).toBe(480000);
  expect(Math.abs(r.hold - open.db)).toBeLessThan(2.5);
  expect(r.start).toBeLessThan(200);
  expect(r.end).toBeLessThan(-50);
  expect(r.diff).toBeLessThan(1e-6);
  expect(errors).toEqual([]);
});

test("a busy pattern exports with every note in it", async ({ page }) => {
  const errors = await openForge(page, "forge-arp-neon");
  const hits = await page.evaluate(async () => {
    const pf = (window as any).__pulseforge, st = pf.useStudio.getState();
    const project = structuredClone(st.project);
    project.channels[0].instrument.params = { ...project.channels[0].instrument.params, fxDelay: 0, rMix: 0, e1D: 0.05, e1S: 0, e1R: 0.02 };
    project.patterns[0].notes.fg = Array.from({ length: 128 }, (_, i) => ({ id: `n${i}`, pitch: 60 + (i % 12), startTick: i * 12, lengthTicks: 8, velocity: 0.8, pan: 0, probability: 1 }));
    const a = await pf.renderProject(project, () => null, { sampleRate: 48000, tailSec: 1 }, "busy"), x = a.channelData[0] as Float32Array;
    let heard = 0;
    for (let i = 0; i < 128; i++) { let peak = 0; for (let k = 0; k < 1200; k++) peak = Math.max(peak, Math.abs(x[i * 3000 + k]!)); if (peak > 0.01) heard++; }
    return heard;
  });
  expect(hits).toBe(128);
  expect(errors).toEqual([]);
});

test("the panel: sounds, wave, links and surprise work by mouse and by keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 2400 }); // everything in view, so a drag can go straight across
  const errors = await openForge(page, "forge-bass-pluck");
  await goTo(page, "Instrument");
  const inst = () => page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.channels[0].instrument);
  await page.getByRole("group", { name: "Kind of sound" }).getByRole("button", { name: "Organ", exact: true }).click();
  await page.getByRole("option", { name: "Chapel Organ", exact: true }).click();
  expect((await inst()).presetId).toBe("forge-organ-chapel");
  // drag the wave to morph
  const wave = page.getByRole("slider", { name: "Oscillator A wave position" }), box = (await wave.boundingBox())!, before = (await inst()).params.aPos;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.6);
  await page.mouse.down(); await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 5 }); await page.mouse.up();
  expect((await inst()).params.aPos).toBeCloseTo(before + 0.3, 1);
  await wave.focus(); await page.keyboard.press("ArrowLeft");
  expect((await inst()).params.aPos).toBeLessThan(before + 0.3);
  // tap a source, press Enter on a knob: a link
  await page.getByRole("button", { name: "LFO 3", exact: true }).click();
  await page.getByRole("slider", { name: "Resonance" }).focus(); await page.keyboard.press("Enter");
  const links = (p: Record<string, number>) => Array.from({ length: 12 }, (_, i) => `${p[`m${i + 1}Src`]}>${p[`m${i + 1}Dst`]}`);
  expect(links((await inst()).params)).toContain("6>15");
  // drag a source onto a knob
  const from = (await page.getByRole("button", { name: "Envelope 3", exact: true }).boundingBox())!;
  await page.mouse.move(from.x + 10, from.y + 10); await page.mouse.down();
  await page.mouse.move(from.x + 30, from.y + 30, { steps: 4 });
  const subBox = (await page.getByRole("slider", { name: "Sub level" }).boundingBox())!;
  await page.mouse.move(subBox.x + 20, subBox.y + 20, { steps: 6 }); await page.mouse.up();
  expect(links((await inst()).params)).toContain("3>8");
  // surprise, then undo
  const old = await inst();
  await page.getByRole("button", { name: "Surprise me" }).click();
  expect((await inst()).params).not.toEqual(old.params);
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().undo());
  expect((await inst()).params).toEqual(old.params);
  expect(errors).toEqual([]);
});

for (const [width, height, level] of [[1440, 900, "expert"], [1024, 768, "intermediate"], [390, 844, "expert"], [390, 844, "beginner"]] as const) {
  test(`the panel at ${width} px, ${level}: nothing cut off, no errors`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(() => localStorage.setItem("pf_nav_custom", '{"instrument":"show"}')); // Beginner has to pin this page first
    const errors = await openForge(page, "forge-growl-beast", level);
    await goTo(page, "Instrument");
    await expect(page.getByTestId("forge")).toBeVisible();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${RESULTS}/screens/forge-${width}-${level}.png` });
    const found = await page.evaluate(() => {
      const root = document.querySelector(".fg")!, out: string[] = [];
      for (const el of root.querySelectorAll<HTMLElement>("button, select, input, canvas, .fg-knob, li")) {
        const r = el.getBoundingClientRect(), strip = el.closest<HTMLElement>(".fg-chips"), box = el.closest(".card") ?? root, b = box.getBoundingClientRect();
        if (!r.width || (strip && strip.scrollWidth > strip.clientWidth)) continue;
        if (r.left < b.left - 1 || r.right > b.right + 1 || r.right > innerWidth + 1) out.push(`${el.tagName} ${el.getAttribute("aria-label") ?? el.textContent?.slice(0, 20)} ${Math.round(r.left)}-${Math.round(r.right)} in ${Math.round(b.left)}-${Math.round(b.right)}`);
      }
      const c = root.querySelector<HTMLCanvasElement>(".fg-wave")!, px = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      let ink = 0; for (let i = 3; i < px.length; i += 4) if (px[i]! > 40) ink++;
      const unnamed = [...root.querySelectorAll("button, select, input, [role=slider]")].filter((e) => !(e.getAttribute("aria-label") || e.textContent?.trim())).length;
      return { out, ink: ink / (px.length / 4), unnamed, cards: root.querySelectorAll(".card").length, knobs: root.querySelectorAll(".fg-knob").length };
    });
    report("forge.json", `panel ${width} ${level}`, found);
    expect(found.out).toEqual([]);
    expect(found.ink, "the wave is drawn").toBeGreaterThan(0.01);
    expect(found.unnamed).toBe(0);
    expect(found.cards).toBe(level === "beginner" ? 2 : level === "intermediate" ? 7 : 11);
    expect(errors).toEqual([]);
  });
}
