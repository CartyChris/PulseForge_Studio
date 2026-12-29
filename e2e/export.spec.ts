/** The Export window, through to the files: right format, right length, right tags, right loudness, and an MP3 that sounds like its WAV. */
import { readFileSync } from "node:fs";
import { expect, test, type Download, type Page } from "@playwright/test";
import { unzipSync } from "fflate";
import { measureLoudness } from "../shared/loudness";
import { decodeWavSamples, parseWavHeader } from "../shared/wav";
import { openStudio, report } from "./helpers";

const bytesOf = async (d: Download) => new Uint8Array(readFileSync(await d.path()));
const whole = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
/** let the browser's own decoder read a file back */
const decode = async (page: Page, file: Uint8Array): Promise<Float32Array[]> => {
  const out = await page.evaluate(async (b64) => {
    const bin = atob(b64), bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const a = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(bytes.buffer);
    return [0, 1].map((c) => { const u = new Uint8Array(a.getChannelData(c).slice().buffer); let s = ""; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); });
  }, Buffer.from(file).toString("base64"));
  return out.map((s) => { const b = Buffer.from(s, "base64"); return new Float32Array(whole(new Uint8Array(b))); });
};

/** a short song: the kit's drums and a synth line over two bars, a loop over them, one marker */
async function song(page: Page): Promise<void> {
  await openStudio(page);
  await page.evaluate(() => {
    const { useStudio, PROJECT_TEMPLATES } = (window as any).__pulseforge;
    const p = PROJECT_TEMPLATES.find((t: any) => t.id === "beat-rack").create();
    const pattern = p.patterns[0], tick = 2 * 384;
    const drums = p.channels.slice(0, 4);
    for (const [i, c] of drums.entries()) pattern.steps[c.id] = [0, 4, 8, 12].map((s) => ({ index: s + i, velocity: 0.9, probability: 1, micro: 0 }));
    const track = p.tracks[0];
    p.clips = [{ id: "clip_exp", kind: "pattern", trackId: track.id, patternId: pattern.id, name: "A", startTick: 0, lengthTicks: tick, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0 }];
    p.markers = [{ id: "mk_1", name: "Hook", tick: 384, color: "#ffffff" }];
    p.loop = { enabled: true, startTick: 0, endTick: tick };
    useStudio.getState().setProject({ ...p, name: "Night Drive", key: "F#", scale: "minor", bpm: 90 });
  });
}
async function openExport(page: Page): Promise<void> {
  await page.click(".proj-btn");
  await page.locator('.menu-pop [role=menuitem]:has-text("Export…")').click();
  await expect(page.locator(".export-win")).toBeVisible();
}
/** press Export and collect the files it hands over */
async function files(page: Page, count: number): Promise<Map<string, Uint8Array>> {
  const got: Download[] = [];
  const take = (d: Download) => got.push(d);
  page.on("download", take);
  await page.click('.export-win .btn.primary:has-text("Export")');
  await expect.poll(() => got.length, { timeout: 60000 }).toBe(count);
  page.off("download", take);
  await expect(page.locator(".ex-results")).toBeVisible();
  return new Map(await Promise.all(got.map(async (d) => [d.suggestedFilename(), await bytesOf(d)] as const)));
}

test("WAV, FLAC and MP3 in one go: length, tags, loudness and sound", async ({ page }) => {
  await song(page);
  await openExport(page);
  const box = page.locator(".export-win");
  for (const f of ["FLAC", "MP3"]) await box.getByRole("checkbox", { name: new RegExp(`^${f}`) }).click();
  await box.getByRole("radio", { name: /Streaming/ }).click();
  await box.locator("summary").click();
  await box.getByLabel("Artist").fill("Chris");
  const out = await files(page, 3), base = "Night Drive_90bpm_F#min";
  expect([...out.keys()].sort()).toEqual([`${base}.flac`, `${base}.mp3`, `${base}.wav`]);

  const wav = decodeWavSamples(whole(out.get(`${base}.wav`)!)), want = (2 * 4 * 60) / 90 + 2;
  expect(wav.info.bitDepth).toBe(24);
  expect(wav.info.durationSec).toBeCloseTo(want, 1);
  const words = (b: Uint8Array) => new TextDecoder("latin1").decode(b);
  for (const w of ["INAM", "Night Drive", "Chris", "Hook", "bext"]) expect(words(out.get(`${base}.wav`)!)).toContain(w);
  for (const w of ["TITLE=Night Drive", "ARTIST=Chris", "BPM=90", "INITIALKEY=F#m"]) expect(words(out.get(`${base}.flac`)!)).toContain(w);
  for (const w of ["TIT2", "Night Drive", "TBPM", "TKEY", "F#m"]) expect(words(out.get(`${base}.mp3`)!)).toContain(w);

  const flac = await decode(page, out.get(`${base}.flac`)!), mp3 = await decode(page, out.get(`${base}.mp3`)!);
  const source = wav.channelData, n = source[0]!.length;
  expect(flac[0]!.length).toBe(n);
  expect(Math.max(...[0, 1].map((c) => flac[c]!.reduce((m, v, i) => Math.max(m, Math.abs(v - source[c]![i]!)), 0)))).toBeLessThan(1e-6); // lossless
  expect(Math.abs(mp3[0]!.length - n)).toBeLessThan(1153);
  let signal = 0, noise = 0;
  for (const c of [0, 1]) for (let i = 0; i < Math.min(n, mp3[c]!.length); i++) { signal += source[c]![i]! ** 2; noise += (source[c]![i]! - mp3[c]![i]!) ** 2; }
  const snr = 10 * Math.log10(signal / noise), loud = { wav: measureLoudness(source, 44100), flac: measureLoudness(flac, 44100), mp3: measureLoudness(mp3, 44100) };
  report("export.json", "formats", { snrDb: snr, lufs: Object.fromEntries(Object.entries(loud).map(([k, v]) => [k, v.integrated])), truePeak: loud.wav.truePeak, bytes: Object.fromEntries([...out].map(([k, v]) => [k, v.length])) });
  expect(snr).toBeGreaterThan(18); // also proves nothing shifted: one sample off would ruin it
  for (const l of Object.values(loud)) expect(Math.abs(l.integrated + 14)).toBeLessThan(0.3);
  expect(loud.wav.truePeak).toBeLessThanOrEqual(-0.99);
  await expect(page.locator(".ex-loudness")).toContainText("-14.0 LUFS");
});

test("seamless loop: exact length and tempo; stems: one named zip at mix level", async ({ page }) => {
  await song(page);
  await openExport(page);
  const box = page.locator(".export-win");
  await box.getByRole("radio", { name: "Seamless loop" }).click();
  const [name, wav] = [...(await files(page, 1))][0]!;
  expect(name).toBe("Night Drive_90bpm_F#min_loop.wav");
  expect(parseWavHeader(whole(wav)).frames).toBe(Math.round((8 * 60 * 44100) / 90));
  const at = new TextDecoder("latin1").decode(wav).indexOf("acid"), acid = new DataView(whole(wav), at + 8, 24);
  expect([acid.getUint32(12, true), acid.getFloat32(20, true), acid.getUint16(4, true)]).toEqual([8, 90, 66]);

  await box.getByRole("radio", { name: "Stems" }).click();
  const [zipName, zip] = [...(await files(page, 1))][0]!;
  expect(zipName).toBe("Night Drive_90bpm_F#min_stems.zip");
  const parts = Object.entries(unzipSync(zip));
  report("export.json", "stems", parts.map(([k, v]) => [k, v.length]));
  expect(parts.length).toBeGreaterThan(1);
  for (const [part, data] of parts) {
    expect(part).toMatch(/^Night Drive_90bpm_F#min_.+\.wav$/);
    expect(measureLoudness(decodeWavSamples(whole(data)).channelData, 44100).samplePeak).toBeGreaterThan(-80);
  }
});

test("the window: MIDI, cancel, Esc, keyboard focus, and a page that stays awake while encoding", async ({ page }) => {
  await song(page);
  await openExport(page);
  const box = page.locator(".export-win");
  await expect(box).toBeFocused();
  for (let i = 0; i < 40; i++) { await page.keyboard.press("Tab"); expect(await page.evaluate(() => !!document.activeElement?.closest(".export-win"))).toBe(true); }

  await box.getByRole("radio", { name: "MIDI" }).click();
  const midi = page.waitForEvent("download");
  await box.locator(".btn.primary").click();
  const file = await midi;
  expect(file.suggestedFilename()).toBe("Night Drive_90bpm_F#min.mid");
  expect(String.fromCharCode(...(await bytesOf(file)).subarray(0, 4))).toBe("MThd");

  // three minutes of beat through the real worker client: how long, and does the page keep drawing?
  const speed = await page.evaluate(async () => {
    const { encodeInWorker } = (window as any).__pulseforge, n = 180 * 44100;
    const data = [0, 1].map((c) => { const x = new Float32Array(n); for (let i = 0; i < n; i++) { const t = i / 44100, k = t % 0.5; x[i] = 0.6 * Math.exp(-k * 9) * Math.sin(330 * k) + 0.1 * Math.sin(2071 * t + c) + 0.1 * Math.exp(-(t % 0.25) * 60) * (Math.random() * 2 - 1); } return x; });
    const job = { kind: "encode", data, sampleRate: 44100, bitDepth: 24, mp3Kbps: 320, dither: "tpdf", loudness: { kind: "off" }, tags: {} };
    const out: Record<string, number> = {};
    for (const f of ["flac", "mp3"]) {
      let last = performance.now(), gap = 0, on = true;
      const start = last;
      const tick = () => { const now = performance.now(); if (now - start > 1000) gap = Math.max(gap, now - last); last = now; if (on) requestAnimationFrame(tick); }; // the hand-over copy at the start is not the encoder's doing
      requestAnimationFrame(tick);
      await encodeInWorker({ ...job, formats: [f] });
      on = false;
      out[f] = Math.round(performance.now() - start);
      out[`${f}Gap`] = Math.round(gap);
    }
    return out;
  });
  report("export.json", "three minutes, ms", speed);
  for (const f of ["flac", "mp3"]) { expect(speed[f]!).toBeLessThan(30000); expect(speed[`${f}Gap`]!).toBeLessThan(700); }

  // cancel answers at once and writes nothing (two minutes of song: two bars are done before a hand gets to the button)
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().update((p: any) => ({ ...p, clips: p.clips.map((c: any) => ({ ...c, lengthTicks: 48 * 384 })) }), { undoable: false }));
  await box.getByRole("radio", { name: "Whole song" }).click();
  let written = 0;
  page.on("download", () => written++);
  await box.locator(".btn.primary").click();
  await box.getByRole("button", { name: "Cancel export" }).click();
  await expect(box.locator(".btn.primary")).toHaveText("Export", { timeout: 1500 });
  await page.waitForTimeout(500);
  expect(written).toBe(0);

  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  await expect(page.locator(".proj-btn")).toBeFocused();
});
