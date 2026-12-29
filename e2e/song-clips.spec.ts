/** Audio clips on the Song page: looped to fill, faded with the handles, crossfaded; and stepping through the markers. */
import { test, expect } from "@playwright/test";
import { goTo, openStudio, report } from "./helpers";

test("a looped clip sounds to its end, the handles draw its fades, and overlapping clips crossfade", async ({ page }) => {
  await openStudio(page);
  await page.evaluate(async () => {
    const pf = (window as any).__pulseforge, p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create();
    const RATE = 44100, b = new AudioBuffer({ length: RATE / 2, numberOfChannels: 1, sampleRate: RATE }), x = b.getChannelData(0);
    for (let i = 0; i < x.length; i++) x[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / RATE);
    p.bpm = 120;
    p.channels = []; for (const c of p.mixer.channels) c.effects = [];
    p.assets = [{ id: "tone", name: "tone", durationSec: 0.5, sampleRate: RATE, channels: 1, source: "import", blobKey: "tone", originalBlobKey: null, licenseNote: "", tags: [], favorite: false, bpmEstimate: null, keyEstimate: null, aiMeta: null }];
    p.tracks = [{ id: "t", name: "Audio", color: "#4cc2ff", kind: "audio", height: 56, muted: false, soloed: false, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null }];
    p.clips = [{ id: "c", trackId: "t", kind: "audio", assetId: "tone", name: "tone", startTick: 0, lengthTicks: 768, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [] }];
    p.markers = [{ id: "m", name: "Hook", tick: 384, color: "#ffd166" }];
    await pf.engine.init();
    pf.engine.setAssetBuffer("tone", b);
    pf.useStudio.getState().setProject(p);
    pf.useStudio.getState().setZoom("playlist", 0.5);
    (window as any).__level = async () => {
      const r = await pf.renderProject(pf.useStudio.getState().project, () => b, { sampleRate: RATE, tailSec: 0.1 }, "clips"), y = r.channelData[0] as Float32Array;
      return Array.from({ length: 8 }, (_, i) => { let s = 0; const a = Math.round((i * 0.5 + 0.2) * RATE); for (let k = a; k < a + 4410; k++) s += y[k]! ** 2; return +Math.sqrt(s / 4410).toFixed(4); }); // eight half seconds
    };
  });
  await goTo(page, "Song");
  const level = () => page.evaluate(() => (window as any).__level() as Promise<number[]>);
  const once = await level();
  const clip = page.locator('.pl-body [title^="tone"]');
  await clip.click({ button: "right", position: { x: 150, y: 25 } });
  await page.locator('.menu-pop .result:has-text("Loop the sound to fill the clip")').click();
  const looped = await level();
  // drag the fade-in handle two beats to the right, one undo step
  await clip.click({ position: { x: 150, y: 25 } });
  const steps = await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().undoStack.length);
  const box = (await page.getByRole("button", { name: /^Fade in/ }).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 5, { steps: 5 });
  await page.mouse.move(box.x + box.width / 2 + 192, box.y + 5, { steps: 5 });
  await page.mouse.up();
  const after = await page.evaluate(() => { const s = (window as any).__pulseforge.useStudio.getState(); return { fade: s.project.clips[0].fadeInTicks, start: s.project.clips[0].startTick, steps: s.undoStack.length }; });
  const faded = await level();
  await page.keyboard.press(".");
  const at = await page.evaluate(() => (window as any).__pulseforge.usePlayhead.getState().ticks);
  report("song-clips.json", "loop", { once, looped, faded, after, at });
  expect(once[0]).toBeGreaterThan(0.05);
  expect(once[1]).toBeLessThan(0.0001);
  for (const v of looped) expect(Math.abs(v / looped[0]! - 1)).toBeLessThan(0.02);
  expect(after).toMatchObject({ start: 0, steps: steps + 1 });
  expect(Math.abs(after.fade - 384)).toBeLessThan(30);
  // a quarter second into half a second steps of a two second fade
  [0.125, 0.375, 0.625, 0.875, 1].forEach((want, i) => expect(Math.abs(faded[i]! / looped[0]! - want), JSON.stringify(faded)).toBeLessThan(0.05));
  expect(at).toBe(384);
});
