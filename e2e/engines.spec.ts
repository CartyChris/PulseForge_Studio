/**
 * The studio in the browsers most people have that the other specs don't run in: WebKit (what Safari and every iPhone
 * browser is made of) at desktop and iPhone size, and Firefox. `npm run test:engines` runs it, with a sound card.
 */
import { readFileSync } from "node:fs";
import { expect, test as base, type Download, type Locator, type Page } from "@playwright/test";
import { decodeWavSamples } from "../shared/wav";
import { goTo, openStudio, report } from "./helpers";

/** every test also fails on an error the page reports */
const test = base.extend<{ errors: string[] }>({
  errors: [async ({ page }, use, info) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(`uncaught: ${e.message}\n${e.stack?.slice(0, 600) ?? ""}`));
    page.on("console", (m) => {
      const from = m.location().url;
      const outside = !!from && !from.startsWith("https://127.0.0.1:7804") && !from.startsWith("blob:"); // AI services out of the test machine's reach
      if (m.type() === "error" && !outside) errors.push(`${m.text().slice(0, 300)} (${from})`);
      if (/\[pulseforge\]/.test(m.text())) console.log(`${info.project.name}: ${m.type()}: ${m.text().slice(0, 300)}`);
    });
    await use(errors);
    expect(errors).toEqual([]);
  }, { auto: true }],
});
test.setTimeout(60_000);
const FILE = "engines.json", key = (what: string) => `${test.info().project.name} ${what}`;
const press = (at: Locator) => (test.info().project.use.hasTouch ? at.tap() : at.click());
const play = (page: Page) => press(page.locator('button[aria-label="Play or pause"]').first());

/** sits on the audio thread and keeps the loudest sample it has met; asked anything, it tells */
const EAR = `registerProcessor("e2e-ear", class extends AudioWorkletProcessor {
  constructor() { super(); this.peak = 0; this.port.onmessage = () => this.port.postMessage(this.peak); }
  process([input]) { for (const side of input) for (const x of side) this.peak = Math.max(this.peak, Math.abs(x)); return true; }
});`;
/**
 * The loudest sample leaving the studio while `act` happens and for a while after, and what the audio engine says about itself.
 * Every sample counts, and the wait begins when `act` is done: on a busy machine a tap can take over a second to land, and
 * looking in from the page now and then (an analyser holds 46 ms) misses a drum hit whenever the page is held up.
 */
async function listen(page: Page, ms: number, act = async () => {}) {
  const started = await page.evaluate(async ({ time, code }) => {
    const w = window as any, eng = w.__pulseforge.engine, until = performance.now() + time;
    while (!eng.masterTap && performance.now() < until) await new Promise((r) => setTimeout(r, 20));
    if (!eng.masterTap) return false;
    const raw = eng.masterTap.context.rawContext, url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    await raw.audioWorklet.addModule(url);
    const node = new AudioWorkletNode(raw, "e2e-ear"), silent = raw.createGain();
    silent.gain.value = 0;
    eng.masterTap.output.connect(node).connect(silent).connect(raw.destination); // a worklet that feeds nothing is never run
    w.__ear = { node, raw, t0: raw.currentTime };
    return true;
  }, { time: ms, code: EAR });
  if (!started) return { peak: 0, state: "never started", tick: 0 };
  await act();
  return page.evaluate(async (time) => {
    const w = window as any, { node, raw, t0 } = w.__ear;
    await new Promise((r) => setTimeout(r, time));
    const peak = await new Promise<number>((r) => { node.port.onmessage = (e: MessageEvent) => r(e.data); node.port.postMessage("peak"); setTimeout(() => r(-1), 5000); }); // -1: the audio thread stands still
    return { peak: +peak.toFixed(4), state: raw.state as string, clock: +(raw.currentTime - t0).toFixed(2), rate: raw.sampleRate, tick: Math.round(w.__pulseforge.engine.positionTicks) };
  }, ms);
}

/** two bars of drums and one part on `synth`, 90 BPM */
const song = (page: Page, synth: string) => page.evaluate((id) => {
  const pf = (window as any).__pulseforge, p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "beat-rack").create(), pat = p.patterns[0];
  const preset = pf.INSTRUMENT_PRESETS.find((x: any) => x.id === id);
  p.channels.push({ ...p.channels[0], id: "syn", name: "Syn", instrument: { type: "synth", synthId: preset.engineId, presetId: preset.id, params: preset.params } });
  pat.steps[p.channels[0].id] = [0, 4, 8, 12].map((index) => ({ index, velocity: 0.9, probability: 1, micro: 0 }));
  pat.notes.syn = [0, 96, 192, 288].map((startTick, i) => ({ id: `n${i}`, pitch: 57 + i * 3, startTick, lengthTicks: 72, velocity: 0.8, pan: 0, probability: 1 }));
  p.clips = [{ id: "clip", kind: "pattern", trackId: p.tracks[0].id, patternId: pat.id, name: "A", startTick: 0, lengthTicks: 768, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [] }];
  pf.useStudio.getState().setProject({ ...p, name: "Other browsers" });
  pf.useStudio.getState().select({ patternId: pat.id, channelId: "syn" });
}, synth);

test("the first tap starts the sound, and a starter song plays", async ({ page }) => {
  await openStudio(page);
  await press(page.locator(".song-open").first());
  await expect.poll(() => page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.sections.length)).toBeGreaterThan(2);
  await play(page);
  const heard = await listen(page, 5000);
  const about = await page.evaluate(() => { const w = window as any, pf = w.__pulseforge; return { loudness: pf.master.masterMeter.available, meter: !!pf.engine.meterNode, integrated: pf.master.masterMeter.now?.integrated ?? null, latencyMs: Math.round(pf.engine.outputLatency * 1000), midi: "requestMIDIAccess" in navigator, agent: navigator.userAgent }; });
  report(FILE, key("starter song"), { ...heard, ...about });
  expect(heard.state).toBe("running");
  expect(heard.peak).toBeGreaterThan(0.05);
  expect(heard.tick).toBeGreaterThan(96);
  expect([about.loudness, about.meter]).toEqual([true, true]);
  await play(page);
  expect(await page.evaluate(() => (window as any).__pulseforge.engine.playing)).toBe(false);
});

test("a drum pad is the first thing touched: sound may start when the finger lifts, as iPhones have it", async ({ page }) => {
  // Safari on a phone lets a page start its sound while a finger lifts or a click arrives, not while the finger lands. This browser is laxer, so hold it to that.
  await page.addInitScript(() => {
    const real = AudioContext.prototype.resume, waiting: Array<() => void> = [];
    let allowed = false;
    AudioContext.prototype.resume = function (this: AudioContext) {
      allowed ||= ["pointerup", "touchend", "click", "keydown"].includes(window.event?.type ?? "");
      if (allowed) { for (const go of waiting.splice(0)) go(); return real.call(this); }
      return new Promise<void>((done) => waiting.push(() => done(real.call(this))));
    };
  });
  await openStudio(page, "beginner");
  await song(page, "piano-studio");
  await goTo(page, "Beat");
  const pad = page.locator(".pad").first();
  await press(pad);
  await page.waitForFunction(() => (window as any).__pulseforge.engine.initialized, undefined, { timeout: 8000 });
  const heard = await listen(page, 1200, () => press(pad));
  report(FILE, key("pad"), heard);
  expect(heard.peak).toBeGreaterThan(0.05);
});

test("Forge and the typing keyboard sound, live and in a file", async ({ page }) => {
  await openStudio(page);
  await page.keyboard.press("Shift"); // wakes the audio engine, presses nothing
  await page.evaluate(() => (window as any).__pulseforge.engine.init());
  await song(page, "forge-bass-pluck");
  await goTo(page, "Melody");
  await page.keyboard.press("n");
  await expect(page.locator(".live-hud")).toBeVisible();
  const live = await listen(page, 600, async () => { for (const k of ["a", "d", "g"]) await page.keyboard.press(k, { delay: 250 }); });
  await page.keyboard.press("n");
  const made = await page.evaluate(async () => {
    const pf = (window as any).__pulseforge, p = pf.useStudio.getState().project, start = performance.now();
    const r = await pf.renderProject({ ...p, channels: p.channels.filter((c: any) => c.id === "syn") }, () => null, { tailSec: 1 }, "engines");
    return { worklet: "now" in pf.engine.graph.instruments.get("syn"), peak: r.peak, seconds: r.channelData[0].length / r.sampleRate, tookMs: Math.round(performance.now() - start) };
  });
  report(FILE, key("forge"), { live, made });
  expect(live.peak).toBeGreaterThan(0.02);
  expect(made.peak).toBeGreaterThan(0.02);
  expect(made.seconds).toBeCloseTo(16 / 3 + 1, 1);
});

test("every kind of instrument and effect works here", async ({ page }) => {
  await openStudio(page);
  await song(page, "piano-studio");
  const rows = await page.evaluate(async () => {
    const pf = (window as any).__pulseforge, base = pf.useStudio.getState().project, out: Array<{ what: string; peak: number; said?: string }> = [];
    const drums = { ...base, channels: base.channels.filter((c: any) => c.id !== "syn") };
    const measure = async (what: string, p: any) => {
      try {
        const r = await pf.renderProject(p, () => null, { toTick: 192, tailSec: 0.5 }, "engines");
        out.push({ what, peak: r.channelData.some((c: Float32Array) => c.some((x) => !Number.isFinite(x))) ? NaN : +r.peak.toFixed(3) });
      } catch (e) { out.push({ what, peak: 0, said: String(e).slice(0, 200) }); }
    };
    const kinds = new Map<string, any>(pf.INSTRUMENT_PRESETS.map((x: any) => [x.engineId, x]));
    for (const x of kinds.values()) if (x.category !== "FX") await measure(`synth ${x.engineId}`, { ...base, channels: base.channels.filter((c: any) => c.id === "syn").map((c: any) => ({ ...c, instrument: { type: "synth", synthId: x.engineId, presetId: x.id, params: x.params } })) });
    for (const type of Object.keys(pf.EFFECT_DEFS)) await measure(`effect ${type}`, { ...drums, mixer: { channels: drums.mixer.channels.map((m: any) => (m.id === "master" ? { ...m, effects: [{ id: "fx", type, enabled: true, params: Object.fromEntries(pf.EFFECT_DEFS[type].params.map((d: any) => [d.key, d.default])) }] } : m)) } });
    return out;
  });
  report(FILE, key("sounds"), rows.map((r) => `${r.what} ${r.said ?? r.peak}`));
  expect(rows.length).toBeGreaterThan(40);
  expect(rows.filter((r) => !(r.peak > 0.005 && r.peak < 4))).toEqual([]);
});

test("a WAV and an MP3 come out whole", async ({ page }) => {
  await openStudio(page);
  await song(page, "forge-bass-pluck");
  await press(page.locator(".proj-btn"));
  await press(page.locator('.menu-pop [role=menuitem]:has-text("Export…")'));
  const box = page.locator(".export-win"), got: Download[] = [];
  await press(box.getByRole("checkbox", { name: /^MP3/ }));
  page.on("download", (d) => got.push(d));
  await press(box.locator('.btn.primary:has-text("Export")'));
  await expect.poll(() => got.length, { timeout: 40_000 }).toBe(2);
  const of = async (ext: string) => new Uint8Array(readFileSync(await got.find((d) => d.suggestedFilename().endsWith(ext))!.path()));
  const wavFile = await of(".wav"), wav = decodeWavSamples(wavFile.buffer.slice(wavFile.byteOffset, wavFile.byteOffset + wavFile.byteLength) as ArrayBuffer);
  const mp3 = await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    try { const a = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(bytes.buffer); return { seconds: a.duration, peak: a.getChannelData(0).reduce((m, x) => Math.max(m, Math.abs(x)), 0) }; } catch (e) { return { seconds: 0, peak: 0, said: String(e) }; }
  }, Buffer.from(await of(".mp3")).toString("base64"));
  const want = 16 / 3 + 2, peak = wav.channelData[0]!.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  report(FILE, key("export"), { wav: { seconds: wav.info.durationSec, peak }, mp3 });
  expect(wav.info.durationSec).toBeCloseTo(want, 1);
  expect(peak).toBeGreaterThan(0.05);
  expect(Math.abs(mp3.seconds - want)).toBeLessThan(0.1);
  expect(mp3.peak).toBeGreaterThan(0.05);
});

test("a saved song and its audio are there after a reload", async ({ page }) => {
  await openStudio(page);
  const asset = await page.evaluate(async () => {
    const pf = (window as any).__pulseforge, s = pf.useStudio.getState();
    const a = await pf.assetFromChannelData("Beep", [Float32Array.from({ length: 22050 }, (_, i) => Math.sin(i / 10) / 2)], 44100, "import");
    s.update((p: any) => ({ ...p, name: "Still here", bpm: 97, assets: [...p.assets, a] }));
    await pf.useStudio.getState().save(true);
    return a.id as string;
  });
  await page.reload();
  await page.waitForFunction(() => (window as any).__pulseforge?.useStudio.getState().projectLoaded);
  const back = await page.evaluate(async (id) => {
    const pf = (window as any).__pulseforge, p = pf.useStudio.getState().project;
    await pf.ensureProjectAssetsLoaded(p);
    const files = await navigator.storage?.getDirectory?.().then(async (d) => { let n = 0; for await (const _ of (await d.getDirectoryHandle("pulseforge-audio") as any).keys()) n++; return `${n} in private files`; }).catch((e) => String(e));
    return { name: p.name, bpm: p.bpm, seconds: pf.engine.getAssetBuffer(id)?.duration ?? 0, files };
  }, asset);
  report(FILE, key("reload"), back);
  expect(back).toMatchObject({ name: "Still here", bpm: 97 });
  expect(back.seconds).toBeCloseTo(0.5, 2);
});

test("every page opens and fits, and MIDI is explained in plain words", async ({ page }) => {
  await openStudio(page);
  await song(page, "piano-studio");
  const wide: string[] = [];
  const labels = (await page.locator(".nav-rail button.nav-item .nav-lbl").allTextContents()).filter((l) => !/^(Settings|Help|Customize)/.test(l)); // those open windows
  expect(labels.length).toBeGreaterThan(8);
  for (const label of labels) {
    await goTo(page, label);
    await page.waitForTimeout(300);
    await expect(page.locator(".page-crash"), label).toHaveCount(0);
    const by = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth);
    const bar = await page.locator(".topbar").boundingBox();
    if (by > 1 || !bar || bar.x < -1 || bar.y < -1) wide.push(`${label}: ${by}px, top bar at ${JSON.stringify(bar)}`);
  }
  expect(wide).toEqual([]);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("pf-settings", { detail: "midi" })));
  const row = page.locator(".set-row", { has: page.locator('[role=switch][aria-label="MIDI controller"]') });
  await press(row.getByRole("switch"));
  const able = await page.evaluate(() => "requestMIDIAccess" in navigator);
  await expect(row).toContainText(able ? /Nothing is plugged in yet|Connected|Waiting for you to allow it|The browser refused/ : /This browser has no MIDI support/);
  report(FILE, key("pages and MIDI"), { pages: labels, midi: await row.innerText() });
});
