/** With no connection at all: the studio opens, every page is there, Forge plays, and a song leaves as MP3 and FLAC. */
import { test, expect } from "@playwright/test";
import { goTo, openStudio, report } from "./helpers";

test("opens, plays Forge and exports MP3 and FLAC with no connection", async ({ page, context }) => {
  await openStudio(page);
  // the hosted app does this by itself on https; the first visit downloads everything a later one needs
  await page.evaluate(async () => { await navigator.serviceWorker.register("/sw.js"); await navigator.serviceWorker.ready; });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  const missing: string[] = [], broke: string[] = [];
  page.on("requestfailed", (r) => { const u = new URL(r.url()); if (u.port === "7802" && !u.pathname.startsWith("/api/")) missing.push(u.pathname); });
  page.on("pageerror", (e) => broke.push(e.message));
  page.on("console", (m) => { if (/\[pulseforge\].*(needs AudioWorklet|unavailable|could not start)/.test(m.text())) broke.push(m.text()); });
  await openStudio(page);
  for (const label of ["Beat", "Melody", "Song", "Mix", "Instrument", "Visualizer", "Record", "Sample", "Home"]) {
    await goTo(page, label);
    await expect(page.locator(".page-crash"), label).toHaveCount(0);
  }
  const r = await page.evaluate(async () => {
    const pf = (window as any).__pulseforge, p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create(), base = { muted: false, soloed: false, color: "#888888" };
    p.channels = [{ ...base, id: "fg", name: "Forge", instrument: { type: "synth", synthId: "forge", presetId: "", params: {} }, volumeDb: 0, pan: 0, mixerChannelId: null }];
    p.patterns = [{ id: "pat", name: "x", color: "#888888", lengthSteps: 32, swing: 0, steps: {}, notes: { fg: [{ id: "n", pitch: 48, startTick: 0, lengthTicks: 700, velocity: 0.8, pan: 0, probability: 1 }] } }];
    p.tracks = [{ ...base, id: "t", name: "t", kind: "pattern", height: 56, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null }];
    p.clips = [{ id: "c", trackId: "t", kind: "pattern", startTick: 0, lengthTicks: 768, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [], patternId: "pat" }];
    p.mixer.channels[0].effects = [{ id: "o", type: "ott", enabled: true, params: {} }];
    pf.useStudio.getState().setProject(p);
    pf.engine.setPlayContext("song", null);
    await pf.engine.play(0);
    await new Promise((f) => setTimeout(f, 1500));
    const x = new Float32Array(2048); pf.engine.getVizTap().mono.getFloatTimeDomainData(x);
    const live = Math.max(...x.map(Math.abs)), forge = typeof pf.engine.instrumentOf("fg").now === "function"; // the real one, not its stand-in
    pf.engine.stop();
    const song = await pf.renderProject(p, () => null, { sampleRate: 44100, tailSec: 0.5 }, "offline");
    const out = await pf.encodeInWorker({ kind: "encode", formats: ["mp3", "flac"], data: song.channelData, sampleRate: 44100, bitDepth: 24, mp3Kbps: 192, dither: "tpdf", loudness: { kind: "off" }, tags: {} });
    const files = [];
    for (const f of out.files) { const b = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(f.data.slice(0)); files.push({ sec: +b.duration.toFixed(2), peak: Math.max(...Array.from({ length: 4000 }, (_, i) => Math.abs(b.getChannelData(0)[44100 + i]!))) }); }
    return { live, forge, peak: song.peak, sec: song.durationSec, files };
  });
  report("offline.json", "offline", { ...r, missing, broke });
  expect(r.forge).toBe(true);
  expect(r.live).toBeGreaterThan(0.01);
  expect(r.files).toHaveLength(2);
  for (const f of r.files) { expect(Math.abs(f.sec - r.sec)).toBeLessThan(0.1); expect(f.peak).toBeGreaterThan(0.01); }
  expect(missing).toEqual([]);
  expect(broke).toEqual([]);
});
