/** Stereo through every effect, synced effects under a moving tempo, no worklets at all, and a page that didn't download. */
import { test, expect } from "@playwright/test";
import { openStudio, report } from "./helpers";

const FILE = "polish.json";

/** window.__pol.song(...): audio clips and Forge notes through one mixer channel at 120 BPM (192 ticks = 1 s). Runs in the page. */
function install(): void {
  const pf = (window as any).__pulseforge, RATE = 44100;
  const base = { muted: false, soloed: false, color: "#888888" };
  const make = (sec: number, f: (t: number, c: number) => number) => {
    const b = new AudioBuffer({ length: sec * RATE, numberOfChannels: 2, sampleRate: RATE });
    for (let c = 0; c < 2; c++) { const x = b.getChannelData(c); for (let i = 0; i < x.length; i++) x[i] = f(i / RATE, c); }
    return b;
  };
  const chord = (t: number) => 0.12 * [110, 440, 1500].reduce((s, hz) => s + Math.sin(2 * Math.PI * hz * t), 0);
  const buffers: Record<string, AudioBuffer> = { side: make(2, (t, c) => (c ? -1 : 1) * chord(t)), tone: make(8, (t) => 0.4 * Math.sin(2 * Math.PI * 500 * t)), click: make(0.05, (t) => (t < 0.004 ? 0.8 : 0)) };
  const strip = (id: string, effects: object[] = [], more: object = {}) => ({ ...base, id, name: id, kind: "track", volumeDb: 0, pan: 0, effects: effects.map((f, i) => ({ id: `${id}${i}`, enabled: true, params: {}, ...f })), sends: [], outputId: null, sidechainFromId: null, sidechainDepth: 0.85, sidechainRelease: 0.12, ...more });
  const clip = (trackId: string, kind: string, startTick: number, lengthTicks: number, more: object) => ({ id: `${trackId}-${startTick}`, trackId, kind, startTick, lengthTicks, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [], ...more });
  const track = (id: string, kind: string, mixerChannelId: string | null) => ({ ...base, id, name: id, kind, height: 56, mixerChannelId, groupId: null, armed: false, inputDeviceId: null });
  /** clips: [buffer, start tick, length in ticks, mixer channel]; slow: the tick where 120 BPM becomes 60; synth: { id, params, at } */
  const song = ({ strips = [], clips = [], slow, synth }: any) => {
    const p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create();
    p.bpm = 120;
    p.mixer.channels = [...p.mixer.channels.filter((c: any) => c.kind === "master").map((c: any) => ({ ...c, effects: [], volumeDb: 0 })), ...strips];
    p.assets = Object.entries(buffers).map(([id, b]) => ({ id, name: id, durationSec: b.duration, sampleRate: RATE, channels: 2, source: "import", blobKey: id, originalBlobKey: null, licenseNote: "", tags: [], favorite: false, bpmEstimate: null, keyEstimate: null, aiMeta: null }));
    p.tracks = []; p.clips = []; p.channels = [];
    clips.forEach(([assetId, start, length, to]: any, i: number) => { p.tracks.push(track(`a${i}`, "audio", to)); p.clips.push(clip(`a${i}`, "audio", start, length, { assetId })); });
    if (synth) {
      p.channels = [{ ...base, id: "syn", name: "syn", volumeDb: 0, pan: 0, mixerChannelId: strips[0]?.id ?? null, instrument: { type: "synth", synthId: synth.id, presetId: "", params: synth.params } }];
      p.patterns = [{ id: "pat", name: "x", color: "#888888", lengthSteps: 64, swing: 0, steps: {}, notes: { syn: synth.at.map((startTick: number) => ({ id: `n${startTick}`, pitch: 72, startTick, lengthTicks: synth.length ?? 4, velocity: 0.9, pan: 0, probability: 1 })) } }];
      p.tracks.push(track("p", "pattern", null)); p.clips.push(clip("p", "pattern", 0, 1536, { patternId: "pat" }));
    }
    if (slow) {
      p.tracks.push(track("m", "automation", null));
      p.clips.push(clip("m", "automation", 0, 1536, { automationTarget: { kind: "bpm" }, automationPoints: [[0, 120], [slow - 1, 120], [slow, 60], [1536, 60]].map(([tick, bpm]) => ({ tick, value: (bpm! - 20) / 380, curve: 0 })) }));
    }
    return p;
  };
  const render = async (p: any, opts: object = {}) => (await pf.renderProject(p, (id: string) => buffers[id] ?? null, { sampleRate: RATE, tailSec: 0.5, ...opts }, "polish")).channelData as [Float32Array, Float32Array];
  const rms = (x: ArrayLike<number>, a: number, b: number) => { let s = 0; const from = Math.floor(a * RATE), to = Math.floor(b * RATE); for (let i = from; i < to; i++) s += x[i]! ** 2; return +(10 * Math.log10(s / (to - from) + 1e-18)).toFixed(2); };
  /** seconds at which something louder than `level` starts after 30 ms of quiet */
  const onsets = (x: Float32Array, level = 0.02) => { const out: number[] = []; let quiet = 1e9; for (let i = 0; i < x.length; i++) { if (Math.abs(x[i]!) > level) { if (quiet > 0.03 * RATE) out.push(+(i / RATE).toFixed(3)); quiet = 0; } else quiet++; } return out; };
  (window as any).__pol = { pf, RATE, buffers, strip, song, render, rms, onsets };
}

test("every effect at its default settings lets the sides of a stereo sound through", async ({ page }) => {
  await openStudio(page);
  await page.evaluate(install);
  const r = await page.evaluate(async () => {
    const { pf, strip, song, render, rms } = (window as any).__pol, out: Record<string, number> = {};
    const side = async (effects: object[]) => { const [l, q] = await render(song({ strips: [strip("s", effects)], clips: [["side", 0, 384, "s"]] })); return rms(l.map((v: number, i: number) => (v - q[i]!) / 2), 0.3, 1.8); };
    const dry = await side([]);
    for (const type of Object.keys(pf.EFFECT_DEFS)) out[type] = +(await side([{ type }]) - dry).toFixed(1);
    return { dry, out };
  });
  report(FILE, "sides", r);
  expect(r.dry).toBeGreaterThan(-30);
  for (const [type, db] of Object.entries(r.out)) expect.soft(db, `${type}: what is left of the sides, in dB`).toBeGreaterThan(-8);
});

test("auto-pan: a centred sound swings all the way, at an even loudness", async ({ page }) => {
  await openStudio(page);
  await page.evaluate(install);
  const r = await page.evaluate(async () => {
    const { strip, song, render, rms } = (window as any).__pol;
    const [l, q] = await render(song({ strips: [strip("s", [{ type: "autopan" }])], clips: [["tone", 0, 384, "s"]] })); // 1 Hz: right at 0.25 s, left at 0.75 s
    const plain = await render(song({ strips: [strip("s")], clips: [["tone", 0, 384, "s"]] }));
    const at = (t: number) => [rms(l, t - 0.01, t + 0.01), rms(q, t - 0.01, t + 0.01)];
    return { right: at(0.25), left: at(0.75), centre: at(0.5), whole: rms(plain[0], 0.4, 0.6) + 3.01 };
  });
  report(FILE, "auto-pan", r);
  expect(r.right[1]! - r.right[0]!).toBeGreaterThan(25);
  expect(r.left[0]! - r.left[1]!).toBeGreaterThan(25);
  expect(Math.abs(r.right[1]! - r.left[0]!)).toBeLessThan(0.2);
  expect(Math.abs(r.right[1]! - r.centre[0]! - 3.01)).toBeLessThan(0.3); // equal power: the sum never jumps
});

test("a tempo that changes on the way takes synced delays, tremolos and synths with it", async ({ page }) => {
  await openStudio(page);
  await page.evaluate(install);
  const r = await page.evaluate(async () => {
    const { pf, strip, song, render, onsets, RATE } = (window as any).__pol;
    // 120 BPM for 2 s (384 ticks), then 60. Hits at 0 s and at tick 576 = 4 s
    const hits = [["click", 0, 10, "s"], ["click", 576, 10, "s"]], echo = (type: string) => [{ type, params: { feedback: 0, wet: 0.5 }, sync: { time: "1/4" } }];
    const delay = onsets((await render(song({ strips: [strip("s", echo("delay"))], clips: hits, slow: 384 }), { tailSec: 2 }))[0]);
    const region = onsets((await render(song({ strips: [strip("s", echo("delay"))], clips: hits, slow: 384 }), { fromTick: 480, toTick: 768 }))[0]);
    const synth = (id: string, params: object, more: object = {}) => ({ id, params, at: [0, 576], ...more });
    const blip = { f1Type: 0, e1A: 0.001, e1D: 0.02, e1S: 0, e1R: 0.01 };
    const forge = onsets((await render(song({ synth: synth("forge", { ...blip, fxDelay: 1, dMix: 1, dFb: 0, dPing: 0, dSync: 9 }), slow: 384 })))[0]);
    const pluck = onsets((await render(song({ synth: synth("pluck", { decay: 0.05, delay: 1, cutoff: 16000 }), slow: 384 })))[0], 0.01);
    /** cycles a second of a level that goes up and down */
    const speed = (x: Float32Array, from: number, to: number) => {
      const env: number[] = [];
      for (let t = from; t < to; t += 0.01) { let m = 0; for (let i = Math.floor(t * RATE); i < (t + 0.01) * RATE; i++) m = Math.max(m, Math.abs(x[i]!)); env.push(m); }
      const mean = env.reduce((a, b) => a + b, 0) / env.length, ups: number[] = [];
      env.forEach((v, i) => { if (i && env[i - 1]! < mean && v >= mean) ups.push(i); });
      return +((ups.length - 1) / ((ups[ups.length - 1]! - ups[0]!) * 0.01)).toFixed(2);
    };
    const trem = (await render(song({ strips: [strip("s", [{ type: "tremolo", params: { depth: 1 }, sync: { rate: "1/8" } }])], clips: [["tone", 0, 960, "s"]], slow: 384 })))[0];
    const wobble = (await render(song({ synth: { id: "forge", at: [0], length: 1400, params: { f1Type: 0, e1S: 1, m1Src: 4, m1Dst: 19, m1Amt: 1, l1Sync: 9 } }, slow: 384 })))[0];
    // live: the same delay, listened to where it hangs in the mixer, then the song's own tempo again after stop
    const live = song({ strips: [strip("s", echo("delay"))], clips: hits, slow: 10 });
    pf.useStudio.getState().setProject(live);
    await pf.engine.init();
    pf.engine.setPlayContext("song", null);
    const slot = pf.engine.effectSlot("s", "s0"), raw = slot.input.context.rawContext, an = raw.createAnalyser(), wait = (ms: number) => new Promise((f) => setTimeout(f, ms));
    an.fftSize = 32768; slot.output.output.connect(an);
    /** how long after a click its echo comes, as the effect plays right now */
    const gap = async () => {
      const src = raw.createBufferSource(), b = raw.createBuffer(1, 200, raw.sampleRate); b.getChannelData(0).fill(0.8); src.buffer = b; src.connect(slot.input.input); src.start();
      const heard = new Float32Array(32768), at: number[] = [], began = raw.currentTime;
      let last = -1;
      for (; raw.currentTime < began + 1.3; await wait(50)) {
        const end = raw.currentTime; an.getFloatTimeDomainData(heard);
        for (let i = 0; i < heard.length; i++) { const t = end - (heard.length - i) / raw.sampleRate; if (Math.abs(heard[i]!) > 0.2 && t > began - 0.01 && t > last + 0.2) { at.push(t); last = t; } }
      }
      return +(at[1]! - at[0]!).toFixed(2);
    };
    await pf.engine.play(20);
    await wait(500);
    const playing = await gap();
    pf.engine.stop();
    await wait(500);
    return { delay, region, forge, pluck, trem: [speed(trem, 0.1, 1.9), speed(trem, 2.3, 7)], wobble: [speed(wobble, 0.1, 1.9), speed(wobble, 2.3, 7)], live: [playing, await gap()] };
  });
  report(FILE, "tempo", r);
  const near = (got: number[], want: number[]) => { expect(got.length, `${got} for ${want}`).toBe(want.length); got.forEach((v, i) => expect(Math.abs(v - want[i]!), `${got} for ${want}`).toBeLessThan(0.012)); };
  near(r.delay, [0, 0.5, 4, 5]);
  near(r.region, [1, 2]); // a stretch of the song starts at the tempo it has there
  near(r.forge, [0, 0.25, 4, 4.5]);
  near(r.pluck.slice(0, 2), [0, 0.25]);
  expect(r.pluck.some((t: number) => Math.abs(t - 4.5) < 0.02), `${r.pluck}`).toBe(true);
  for (const [fast, slow] of [r.trem, r.wobble]) { expect(Math.abs(fast! - 4)).toBeLessThan(0.15); expect(Math.abs(slow! - 2)).toBeLessThan(0.1); }
  expect(Math.abs(r.live[0]! - 1), `${r.live}`).toBeLessThan(0.06);
  expect(Math.abs(r.live[1]! - 0.5), `${r.live}`).toBeLessThan(0.06);
});

test("a browser without our worklets still plays and exports Forge, OTT and ducking", async ({ page }) => {
  const warned: string[] = [], broke: string[] = [];
  // Tone's audio library keeps a second promise of its own for each module and leaves it unhandled: that is the AbortError
  page.on("pageerror", (e) => { if (e.message !== "AbortError") broke.push(e.message); });
  page.on("console", (m) => { if (/\[pulseforge\]/.test(m.text())) warned.push(m.text()); });
  // the browser loads worklets past page.route, so they fail where they are asked for
  await page.addInitScript(() => {
    const load = AudioWorklet.prototype.addModule;
    AudioWorklet.prototype.addModule = function (url, options) { return /(forge-synth|ott|duck-follower)\.js/.test(String(url)) ? Promise.reject(new DOMException("blocked", "AbortError")) : load.call(this, url, options); };
  });
  await openStudio(page);
  await page.evaluate(install);
  const r = await page.evaluate(async () => {
    const { pf, strip, song, render, rms } = (window as any).__pol;
    const forge = song({ strips: [strip("s", [{ type: "ott" }])], synth: { id: "forge", at: [0], length: 384, params: pf.INSTRUMENT_PRESETS.find((x: any) => x.id === "forge-pad-velour").params } });
    const synth = (await render(forge))[0];
    // a tone ducked by another channel that only plays its second half
    const duck = song({ strips: [strip("s", [], { sidechainFromId: "key", sidechainAttack: 0.005 }), strip("key", [], { outputId: "mute" }), strip("mute", [], { volumeDb: -100 })], clips: [["tone", 0, 384, "s"], ["tone", 192, 192, "key"]] });
    const ducked = (await render(duck))[0];
    pf.useStudio.getState().setProject(forge);
    await pf.engine.init();
    pf.engine.setPlayContext("song", null);
    await pf.engine.play(0);
    await new Promise((f) => setTimeout(f, 1200));
    const x = new Float32Array(2048); pf.engine.getVizTap().mono.getFloatTimeDomainData(x);
    const live = rms(x, 0, 2048 / 44100 - 0.001);
    pf.engine.stop();
    return { forge: rms(synth, 0.5, 1.5), finite: synth.every(Number.isFinite), before: rms(ducked, 0.4, 0.9), after: rms(ducked, 1.5, 1.9), live };
  });
  report(FILE, "no worklets", { ...r, warned });
  expect(r.finite).toBe(true);
  expect(r.forge).toBeGreaterThan(-45);
  expect(r.live).toBeGreaterThan(-50);
  expect(r.before - r.after, "ducked").toBeGreaterThan(2);
  for (const what of ["Forge needs AudioWorklet", "OTT needs AudioWorklet", "sidechain attack needs AudioWorklet"]) expect(warned.some((w) => w.includes(what)), what).toBe(true);
  expect(broke).toEqual([]);
});

test("a page that did not download: Try again keeps the song, waits for a connection, and comes back on that page", async ({ page, context }) => {
  let down = true;
  await page.route(/\/assets\/Mix-[^/]*\.js/, (r) => (down ? r.abort() : r.continue()));
  await openStudio(page);
  await page.locator(".nav-rail button.nav-item").filter({ has: page.locator('.nav-lbl:text-is("Mix")') }).click();
  const card = page.locator(".page-crash");
  await expect(card).toContainText("Mix couldn't load");
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().update((p: any) => ({ ...p, name: "Kept across the reload" })));
  await context.setOffline(true);
  await card.getByRole("button", { name: "Try again" }).click();
  await expect(card).toContainText("Still no connection");
  await context.setOffline(false);
  down = false;
  await card.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(".tab-mixer .mixer")).toBeVisible({ timeout: 20000 });
  await expect(card).toHaveCount(0);
  await page.waitForFunction(() => (window as any).__pulseforge?.useStudio.getState().projectLoaded);
  expect(await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.name)).toBe("Kept across the reload");
  await page.reload(); // only that once: otherwise the studio opens on Home
  await expect(page.locator(".app.tab-home")).toBeVisible();
});
