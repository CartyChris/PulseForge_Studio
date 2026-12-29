/** Playing by hand: a pretend MIDI controller and the typing keyboard, through the real page and the real audio engine. */
import { test, expect, type Page } from "@playwright/test";
import { goTo, openStudio, report } from "./helpers";

/** A quiet 1-bar project at 120 bpm (1 tick = 5.2 ms) with a kick and a synth, the synth selected; a fake controller. */
async function setUp(page: Page, tab: string): Promise<void> {
  await page.addInitScript(() => {
    const input: any = { id: "fake", name: "Fake Keys 25", state: "connected", onmidimessage: null };
    const access: any = { inputs: new Map([["fake", input]]), onstatechange: null };
    Object.defineProperty(navigator, "requestMIDIAccess", { configurable: true, value: async () => access });
    const w = window as any;
    w.midi = (...data: number[]) => input.onmidimessage?.({ data: new Uint8Array(data), timeStamp: performance.now() });
    w.unplug = () => { input.state = "disconnected"; access.onstatechange?.(); };
    /** resolves when the player HEARS this tick: worked out from the audio clock, not from the studio's own latency sums */
    w.heard = () => { const e = w.__pulseforge.engine, c = e.masterTap.context, r = c.rawContext; return c.transport.getTicksAtTime(r.currentTime - (r.outputLatency || 0) - (r.baseLatency || 0)); };
    w.untilHeard = async (tick: number) => { for (let i = 0; i < 4000; i++) { const h = w.heard(); if (h >= tick && h < tick + 40) return h; await new Promise((r) => setTimeout(r, 2)); } throw new Error(`never heard ${tick}, at ${w.heard()}`); };
    w.part = () => { const p = w.__pulseforge.useStudio.getState().project.patterns[0]; return { notes: (p.notes.syn ?? []).map((n: any) => ({ ...n })).sort((a: any, b: any) => a.startTick - b.startTick || a.pitch - b.pitch), steps: p.steps }; };
  });
  await openStudio(page);
  await page.keyboard.press("Shift"); // wakes the audio engine, presses nothing
  await page.evaluate(async () => {
    const pf = (window as any).__pulseforge, st = pf.useStudio.getState(), p = st.project;
    await pf.engine.init();
    const kit = pf.DRUM_KITS[0];
    st.setProject({
      ...p, id: "live-test", bpm: 120, swing: 0, metronome: false, countInBars: 0, loop: { enabled: false, startTick: 0, endTick: 0 }, clips: [],
      patterns: [{ id: "pat", name: "Pat", color: "#fff", lengthSteps: 16, steps: {}, notes: {}, swing: 0 }],
      channels: [
        { id: "kick", name: "Kick", color: "#fff", instrument: { type: "drum-sound", kitId: kit.id, soundId: kit.sounds[0].id }, volumeDb: 0, pan: 0, muted: false, soloed: false, mixerChannelId: null },
        { id: "syn", name: "Syn", color: "#fff", instrument: { type: "synth", synthId: "subtractive", presetId: "x", params: { release: 0.1 } }, volumeDb: 0, pan: 0, muted: false, soloed: false, mixerChannelId: null },
      ],
    });
    pf.useStudio.getState().select({ patternId: "pat", channelId: "syn" });
  });
  await goTo(page, tab);
}

async function turnMidiOn(page: Page): Promise<void> {
  await page.click('button[aria-label="Settings"]');
  await page.click('.settings-tab:has-text("Keyboard & MIDI")');
  await page.click('button[role=switch][aria-label="MIDI controller"]');
  await expect(page.locator(".settings-body")).toContainText("Fake Keys 25");
  await page.locator('.settings-window button[aria-label="Close"]').click();
}

const typed = (page: Page) => page.locator('button[aria-label="Typing keyboard"]').first();
const rec = (page: Page) => page.locator(".live-rec .rec");

test("MIDI notes record into Melody at the pitch, length and loudness played, as one undo", async ({ page }) => {
  await setUp(page, "Melody");
  await turnMidiOn(page);
  await page.click('.live-rec button[aria-label="Recording options"]');
  await page.locator('.brain-pop select').first().selectOption("off");
  await page.keyboard.press("Escape");
  await rec(page).click();
  const sent = await page.evaluate(async () => {
    const w = window as any, bends: any[] = [], eng = w.__pulseforge.engine, bend = eng.bend.bind(eng);
    eng.bend = (...a: any[]) => { bends.push(a); bend(...a); };
    const a = await w.untilHeard(96); w.midi(0x90, 60, 127);
    const aOff = await w.untilHeard(144); w.midi(0x90, 60, 0); // velocity 0 is a release
    w.midi(0xe0, 127, 127); w.midi(0xe0, 0, 64);
    const b = await w.untilHeard(192); w.midi(0x90, 64, 64);
    w.midi(0xb0, 64, 127); // pedal down, finger up: rings until the pedal
    await w.untilHeard(210); w.midi(0x80, 64, 0);
    const bOff = await w.untilHeard(270); w.midi(0xb0, 64, 0);
    const c = await w.untilHeard(340); w.midi(0x90, 67, 100); // held over the loop point
    const cOff = await w.untilHeard(48); w.midi(0x80, 67, 0);
    return { a, aOff, b, bOff, c, cOff, bends };
  });
  await page.waitForTimeout(150);
  await rec(page).click();
  const notes = await page.evaluate(() => (window as any).part().notes);
  report("live.json", "midi-take", { sent, notes: notes.map((n: any) => [n.pitch, n.startTick, n.lengthTicks, n.velocity]) });
  expect(sent.bends).toEqual([["syn", 2], ["syn", 0]]);
  expect(notes.map((n: any) => n.pitch)).toEqual([67, 60, 64, 67]);
  const [tail, a, b, c] = notes;
  const near = (got: number, want: number) => expect(Math.abs(got - want), `${got} should be near ${want}`).toBeLessThanOrEqual(6); // ~30 ms
  near(a.startTick, sent.a); near(a.lengthTicks, sent.aOff - sent.a);
  near(b.startTick, sent.b); near(b.lengthTicks, sent.bOff - sent.b);
  near(c.startTick, sent.c); expect(c.startTick + c.lengthTicks).toBe(384);
  expect(tail.startTick).toBe(0); near(tail.lengthTicks, sent.cOff);
  expect(a.velocity).toBe(1);
  expect(b.velocity).toBeCloseTo(64 / 127, 2);
  expect(await page.evaluate(() => (window as any).__pulseforge.engine.playing)).toBe(true); // punching out doesn't stop the loop
  await page.click('button[aria-label="Stop"]');
  await page.keyboard.press("Control+z");
  expect(await page.evaluate(() => (window as any).part().notes.length)).toBe(0);
  await page.keyboard.press("Control+Shift+z");
  expect(await page.evaluate(() => (window as any).part().notes.length)).toBe(4);
});

test("count-in clicks first, quantize puts notes on the grid, and an unplugged controller lets go", async ({ page }) => {
  await setUp(page, "Melody");
  await turnMidiOn(page);
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().update((p: any) => ({ ...p, bpm: 200, countInBars: 1 })));
  await rec(page).click();
  await expect(rec(page)).toHaveText("Count-in…");
  const r = await page.evaluate(async () => {
    const w = window as any, eng = w.__pulseforge.engine;
    for (let i = 0; i < 200 && !eng.playing; i++) await new Promise((x) => setTimeout(x, 5));
    const t0 = eng.audioTime;
    w.midi(0x90, 50, 90); w.midi(0x80, 50, 0); // warming up
    const during = eng.positionTicks;
    const an = eng.masterTap.context.rawContext.createAnalyser(); eng.masterTap.output.connect(an);
    const buf = new Float32Array(an.fftSize); let peak = 0;
    while (eng.countingIn) { an.getFloatTimeDomainData(buf); for (const x of buf) peak = Math.max(peak, Math.abs(x)); await new Promise((x) => setTimeout(x, 15)); }
    const waited = eng.audioTime - t0;
    await w.untilHeard(100); w.midi(0x90, 72, 90);
    await w.untilHeard(150); w.unplug(); // never sends the key-up
    return { during, waited, peak, sounding: [...eng.live.held.values()].reduce((n: number, s: any) => n + s.size, 0) };
  });
  report("live.json", "count-in", r);
  expect(r.during).toBe(0);
  expect(r.waited).toBeGreaterThan(0.9); // one bar at 200 bpm = 1.2 s
  expect(r.waited).toBeLessThan(1.6);
  expect(r.peak).toBeGreaterThan(0.02);
  expect(r.sounding).toBe(0);
  await page.waitForTimeout(100);
  await page.click('button[aria-label="Stop"]'); // stopping ends the take
  await expect(rec(page)).toHaveText("Rec");
  const notes = await page.evaluate(() => (window as any).part().notes);
  expect(notes).toHaveLength(1);
  expect(notes[0]).toMatchObject({ pitch: 72, startTick: 96 });
  expect(Math.abs(notes[0].lengthTicks - 50)).toBeLessThan(16);
});

test("typing keyboard: letters play notes when on, are shortcuts when off, and nothing sticks", async ({ page }) => {
  await setUp(page, "Melody");
  const state = () => page.evaluate(() => { const pf = (window as any).__pulseforge, s = pf.useStudio.getState(); return { tab: s.tab, loop: s.project.loop.enabled, metro: s.project.metronome, playing: pf.engine.playing, held: [...pf.engine.live.held.values()].flatMap((x: any) => [...x]) }; });
  await page.keyboard.press("l");
  expect((await state()).loop).toBe(true);
  await page.keyboard.press("l");
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().setPlayMode("pattern"));

  await page.keyboard.press("n");
  await expect(page.locator(".live-hud")).toBeVisible();
  await expect(typed(page)).toHaveAttribute("aria-pressed", "true");
  const heard = page.evaluate(async () => {
    const eng = (window as any).__pulseforge.engine, an = eng.masterTap.context.rawContext.createAnalyser(); eng.masterTap.output.connect(an);
    const buf = new Float32Array(an.fftSize); let peak = 0, end = 0; const t = performance.now();
    while (performance.now() - t < 1800) { an.getFloatTimeDomainData(buf); const p = Math.max(...buf.map(Math.abs)); peak = Math.max(peak, p); if (performance.now() - t > 1600) end = Math.max(end, p); await new Promise((r) => setTimeout(r, 15)); }
    return { peak, end, holds: !!eng.graph.instruments.get("syn").attack };
  });
  for (const k of ["a", "d", "g"]) await page.keyboard.down(k);
  await expect(page.locator(".live-chord")).toHaveText("C");
  const chord = await heard;
  report("live.json", "held-chord", chord);
  expect(chord.peak).toBeGreaterThan(0.01);
  if (chord.holds) expect(chord.end).toBeGreaterThan(0.01); // still held, still sounding (instruments that can hold a note)
  for (const k of ["a", "d", "g"]) await page.keyboard.up(k);
  await expect(page.locator(".live-chord")).toHaveText("A S D F…");
  await page.keyboard.press("l");
  await page.keyboard.press("x");
  await expect(page.locator(".live-hud")).toContainText("C5");
  expect((await state()).loop).toBe(false); // L was a note
  await page.keyboard.press("m");
  expect((await state()).metro).toBe(true); // M still is not
  await page.keyboard.press("Space");
  await expect.poll(async () => (await state()).playing).toBe(true);
  await page.keyboard.press("Space");
  await page.keyboard.press("Control+k");
  await page.keyboard.type("dad");
  await expect(page.locator(".palette input")).toHaveValue("dad"); // typing in a field is typing
  await page.keyboard.press("Escape");

  await page.keyboard.down("a"); await page.keyboard.down("d");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(page.locator(".live-chord")).toHaveText("A S D F…");
  expect((await state()).held).toEqual([]);
  await page.keyboard.up("a"); await page.keyboard.up("d");
  await page.waitForTimeout(1500);
  const after = await page.evaluate(async () => { const eng = (window as any).__pulseforge.engine, an = eng.masterTap.context.rawContext.createAnalyser(); eng.masterTap.output.connect(an); await new Promise((r) => setTimeout(r, 200)); const b = new Float32Array(an.fftSize); an.getFloatTimeDomainData(b); return Math.max(...b.map(Math.abs)); });
  report("live.json", "after-blur-peak", after);
  expect(after).toBeLessThan(0.003);

  await page.keyboard.down("a");
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().select({ channelId: "kick" })); // another channel: its notes end too
  expect((await state()).held).toEqual([]);
  await page.keyboard.up("a");

  await page.keyboard.press("n");
  await expect(page.locator(".live-hud")).toHaveCount(0);
  await page.keyboard.press("r");
  expect((await state()).tab).toBe("recording");
});

test("Capture and step input write what was typed", async ({ page }) => {
  await setUp(page, "Melody");
  const notes = () => page.evaluate(() => (window as any).part().notes.map((n: any) => [n.pitch, n.startTick, n.lengthTicks]));
  await page.click('.live-rec button[aria-label="Typing keyboard"]');
  await expect(page.locator('.live-rec button:text-is("Capture")')).toBeDisabled();
  await page.keyboard.press("a", { delay: 120 });
  await page.waitForTimeout(380);
  await page.keyboard.press("d", { delay: 120 });
  await page.click('.live-rec button:text-is("Capture")');
  const got = await notes();
  report("live.json", "capture", got);
  expect(got.map((n: number[]) => n[0])).toEqual([60, 64]);
  expect(got[0]![1]).toBe(0);
  expect(got[1]![1]).toBeGreaterThanOrEqual(72); // about half a second later, on the grid
  expect(got[1]![1]).toBeLessThanOrEqual(144);
  expect(got[1]![1] % 24).toBe(0);
  await page.keyboard.press("Control+z");
  expect(await notes()).toEqual([]);

  await page.click('.live-rec button:text-is("Step")');
  await page.keyboard.press("a");
  await page.keyboard.down("s"); await page.keyboard.down("f"); await page.keyboard.up("s"); await page.keyboard.up("f"); // a chord
  await page.keyboard.press(".");
  await page.keyboard.press("g");
  await page.keyboard.press("h");
  await page.keyboard.press("Backspace");
  expect(await notes()).toEqual([[60, 0, 24], [62, 24, 24], [65, 24, 24], [67, 72, 24]]);
});

test("MIDI learn: right-click a fader, move a knob; it waits for the knob to pass, and undoes in one", async ({ page }) => {
  await setUp(page, "Mix");
  await page.locator('.strip.master .fader').click({ button: "right" });
  await page.click('[role=menuitem]:has-text("Link to a MIDI knob")');
  await expect(page.locator(".live-hud")).toContainText("move a knob");
  const vol = () => page.evaluate(() => (window as any).__pulseforge.useStudio.getState().project.mixer.channels.find((c: any) => c.id === "master").volumeDb);
  const cc = async (v: number) => { await page.evaluate((x) => (window as any).midi(0xb0, 21, x), v); await page.waitForTimeout(60); };
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().update((p: any) => ({ ...p, mixer: { channels: p.mixer.channels.map((c: any) => (c.id === "master" ? { ...c, volumeDb: 0 } : c)) } })));
  await cc(10);
  await expect(page.locator(".live-hud")).toHaveCount(0);
  await cc(20);
  expect(await vol()).toBe(0); // far below the fader: nothing jumps
  await cc(110);
  expect(await vol()).toBeCloseTo(-60 + (110 / 127) * 72, 1);
  await cc(118); await cc(127);
  expect(await vol()).toBe(12);
  await page.keyboard.press("Control+z");
  expect(await vol()).toBe(0);
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().select({ channelId: "syn" }));
  await goTo(page, "Instrument");
  await page.locator('.knob-row:has(label:text-is("Attack")) input[type=range]').first().click({ button: "right" });
  await expect(page.locator(".live-menu")).toContainText("Syn: Attack");
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("pf_midi_map")!))).toEqual([{ source: "cc:21:1", target: { kind: "volume", id: "master", name: "Master" } }]);
});

test("controller pads record steps where they were heard, and live notes skip the scheduling delay", async ({ page }) => {
  await setUp(page, "Beat");
  await turnMidiOn(page);
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().select({ channelId: "kick" }));
  await page.click(".pad-tools .rec");
  await page.locator(".pad-tools input[type=checkbox]").uncheck(); // keep the feel, so a late step would show
  await page.click('button[aria-label="Play or pause"]');
  const at = await page.evaluate(async () => { const w = window as any; await w.untilHeard(90); const h = await w.untilHeard(96); w.midi(0x99, 36, 100); return h; });
  const steps = await page.evaluate(() => (window as any).part().steps.kick);
  await page.click('button[aria-label="Stop"]');
  report("live.json", "pad", { at, steps });
  expect(steps).toHaveLength(1);
  expect(Math.abs(steps[0].index * 24 + steps[0].micro - at)).toBeLessThanOrEqual(6);

  const ms = await page.evaluate(async () => {
    const eng = (window as any).__pulseforge.engine, ctx = eng.masterTap.context.rawContext, an = ctx.createAnalyser();
    an.fftSize = 2048; eng.masterTap.output.connect(an);
    const buf = new Float32Array(2048);
    const onset = async (hit: () => void) => {
      await new Promise((r) => setTimeout(r, 1500)); // silence first
      const t0 = ctx.currentTime; hit();
      while (ctx.currentTime - t0 < 0.5) { const t = ctx.currentTime; an.getFloatTimeDomainData(buf); const i = buf.findIndex((x) => Math.abs(x) > 0.001); if (i >= 0) return Math.round((t - (2048 - i) / ctx.sampleRate - t0) * 1000); await new Promise((r) => setTimeout(r, 1)); }
      return -1;
    };
    const planned = Math.round((eng.noteOn("kick", 60, 1) - ctx.currentTime) * 1000);
    return { planned, live: await onset(() => eng.noteOn("kick", 60, 1)), before: await onset(() => void eng.auditionNote("kick", 60, 0.4, 1)) };
  });
  report("live.json", "note-on-latency-ms", ms);
  expect(ms.planned).toBeLessThanOrEqual(10);
  expect(ms.live).toBeGreaterThanOrEqual(-15);
  expect(ms.before - ms.live).toBeGreaterThan(30); // the way pads used to sound was about 65 ms later
});

for (const width of [390, 1024]) {
  test(`the read-out, recording options and MIDI settings fit at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await setUp(page, "Melody");
    await page.keyboard.press("n");
    await page.locator('.live-rec button[aria-label="Recording options"]').click();
    for (const what of [".live-hud", ".brain-pop"]) {
      const b = (await page.locator(what).boundingBox())!;
      expect(b.x, what).toBeGreaterThanOrEqual(0); expect(b.y, what).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width, what).toBeLessThanOrEqual(width); expect(b.y + b.height, what).toBeLessThanOrEqual(800);
    }
    await page.keyboard.press("Escape");
    await expect(page.locator(".brain-pop")).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("pf-settings", { detail: "midi" })));
    await page.click('button[role=switch][aria-label="MIDI controller"]');
    await expect(page.locator(".live-grid")).toBeVisible();
    expect(await page.locator(".settings-body").evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
  });
}
