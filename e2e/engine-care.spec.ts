/** The engine looked after: it stops when told, keeps the page free, survives broken sound, and never leaves a note hanging. */
import { test, expect, type Page } from "@playwright/test";
import { goTo, openStudio, report } from "./helpers";

const FILE = "engine-care.json";

async function lab(page: Page): Promise<void> {
  await openStudio(page);
  await page.evaluate(async () => {
    const w = window as any, pf = w.__pulseforge;
    await pf.engine.init();
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const listen = (node: any) => {
      const ctx = pf.engine.destination().context.rawContext, tap = ctx.createAnalyser() as AnalyserNode;
      tap.fftSize = 32768;
      pf.Tone.connect(node, tap);
      /** peak of the last `sec` seconds; -1 when any of it is not a number */
      return (sec = 0.6) => { const x = new Float32Array(32768); tap.getFloatTimeDomainData(x); let top = 0; for (const v of x.slice(-Math.round(sec * ctx.sampleRate))) { if (!Number.isFinite(v)) return -1; top = Math.max(top, Math.abs(v)); } return top; };
    };
    const base = { muted: false, soloed: false, color: "#888888", volumeDb: 0, pan: 0 };
    /** a square lead and a snare on every beat of one bar, straight into the master */
    const song = (more: object = {}, steps = true) => {
      const p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create();
      p.mixer.channels = p.mixer.channels.map((c: any) => ({ ...c, effects: [] }));
      const kit = pf.DRUM_KITS[0];
      p.channels = [
        { ...base, id: "lead", name: "lead", mixerChannelId: null, instrument: { type: "synth", synthId: "subtractive", presetId: "lead-square", params: { osc: 1, unison: 1, cutoff: 6000, attack: 0.002, sustain: 0.9, release: 0.05 } } },
        { ...base, id: "drum", name: "drum", mixerChannelId: null, instrument: { type: "drum-sound", kitId: kit.id, soundId: kit.sounds.find((s: any) => /snare/.test(s.id)).id } },
      ];
      p.patterns = [{ id: "pat", name: "x", color: "#888888", lengthSteps: 16, swing: 0, notes: {}, steps: steps ? { drum: [0, 4, 8, 12].map((index) => ({ index, velocity: 1, probability: 1, micro: 0 })) } : {} }];
      return { ...p, ...more };
    };
    const open = async (p: any) => { const S = pf.useStudio.getState(); S.setPlayMode("pattern"); S.setProject(p); S.select({ channelId: "lead" }); await wait(150); };
    w.__care = { pf, wait, listen, song, open, master: listen(pf.engine.destination()), speakers: listen(pf.master.monitor.output) };
  });
}

test("stop and pause hold while the engine is still starting", async ({ page }) => {
  await openStudio(page);
  const r = await page.evaluate(async () => {
    const { engine: E } = (window as any).__pulseforge, asked = E.play();
    E.stop();
    await asked;
    await new Promise((res) => setTimeout(res, 300));
    const afterStop = E.playing;
    await E.play();
    const afterPlay = E.playing;
    E.stop();
    return { afterStop, afterPlay };
  });
  expect(r).toEqual({ afterStop: false, afterPlay: true });
});

test("a busy song leaves the page room, and adding an effect is instant", async ({ page }) => {
  await lab(page);
  const r = await page.evaluate(async () => {
    const { pf, wait } = (window as any).__care, S = () => pf.useStudio.getState();
    const p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "phonk-memphis").create();
    S().setProject(p);
    await wait(300);
    const drum = p.channels.find((c: any) => c.instrument.type === "drum-sound").id;
    let t = performance.now();
    for (let i = 0; i < 40; i++) pf.engine.hitPad(drum);
    const hitMs = (performance.now() - t) / 40;
    t = performance.now();
    S().update((q: any) => ({ ...q, mixer: { channels: q.mixer.channels.map((c: any, k: number) => (k === 1 ? { ...c, effects: [...c.effects, { id: "x", type: "chorus", enabled: true, params: {} }] } : c)) } }));
    return { hitMs: +hitMs.toFixed(2), rebuildMs: Math.round(performance.now() - t) };
  });
  report(FILE, "speed", r);
  // with the wrapped context these were about 10 ms and several seconds on this machine
  expect(r.hitMs).toBeLessThan(2);
  expect(r.rebuildMs).toBeLessThan(700);
});

test("a sound that breaks up is thrown out, and the song goes on", async ({ page }) => {
  await lab(page);
  const r = await page.evaluate(async () => {
    const { pf, wait, song, open, master } = (window as any).__care, E = pf.engine, builds = () => E.rebuildCount;
    const p = song();
    p.mixer.channels[0].effects = [{ id: "e", type: "eq8", enabled: true, params: { b3gain: 3 } }, { id: "d", type: "delay", enabled: true, params: {} }, { id: "l", type: "limiter", enabled: true, params: {} }];
    // a damaged file: what is not a number is taken out when it is loaded
    const bad = new AudioBuffer({ length: 4410, numberOfChannels: 1, sampleRate: 44100 });
    bad.getChannelData(0).fill(0.1); bad.getChannelData(0)[2000] = NaN; bad.getChannelData(0)[2001] = Infinity;
    E.setAssetBuffer("bad", bad);
    const mended = Array.from(bad.getChannelData(0).slice(1999, 2003) as Float32Array).map((v) => +v.toFixed(2));
    await open(p);
    await E.play(0);
    await wait(900);
    const before = master(), was = builds();
    // and one that gets in anyway, straight into the master's filters and echo
    const ctx = E.destination().context.rawContext, src = ctx.createBufferSource(), b = ctx.createBuffer(1, 64, ctx.sampleRate);
    b.getChannelData(0).fill(NaN);
    src.buffer = b;
    pf.Tone.connect(src, E.graph.mixer.get("master").input);
    src.start();
    await wait(1800);
    const after = master(0.6), rebuilt = builds() - was;
    await wait(700);
    const meter = pf.master.masterMeter.now.momentary, later = builds() - was - rebuilt;
    E.stop();
    return { mended, before, after, rebuilt, later, meter };
  });
  report(FILE, "broken", r);
  expect(r.mended).toEqual([0.1, 0, 0, 0.1]);
  expect(r.before).toBeGreaterThan(0.05);
  expect(r.after).toBeGreaterThan(r.before / 2);
  expect(r.rebuilt).toBe(1);
  expect(r.later).toBe(0);
  expect(r.meter).toBeGreaterThan(-60);
});

test("the metronome keeps clicking after eight bars, and lights the clip meter when it goes over the top", async ({ page }) => {
  await lab(page);
  const r = await page.evaluate(async () => {
    const { pf, wait, song, open, speakers } = (window as any).__care, E = pf.engine, seen: number[] = [];
    pf.useStudio.getState().setPlayMode("song");
    pf.useStudio.getState().setProject(song({ bpm: 400, metronome: true, timeSignature: { num: 7, den: 8 }, clips: [] }, false)); // a bar is 0.525 s
    await wait(100);
    await E.play(0);
    for (let i = 0; i < 6; i++) { await wait(1000); seen.push(speakers(0.6)); }
    E.stop();
    await open(song({ metronome: true }, false));
    const osc = new pf.Tone.Oscillator(50, "sine"), g = new pf.Tone.Gain(0.95);
    osc.chain(g, E.destination());
    osc.start();
    await wait(400);
    E.resetClip();
    await wait(300);
    const alone = E.status().clipped;
    await E.play(0);
    await wait(1200);
    const over = E.status().clipped;
    E.stop();
    osc.dispose(); g.dispose();
    return { seen, alone, over };
  });
  report(FILE, "metronome", r);
  for (const v of r.seen) expect(v).toBeGreaterThan(0.05);
  expect(r.alone).toBe(false);
  expect(r.over).toBe(true);
});

test("no note hangs: two controllers on one key, the pedal and stop, another song, another sound", async ({ page, context }) => {
  await context.grantPermissions(["midi"]);
  await page.addInitScript(() => {
    const inputs = new Map(["a", "b"].map((id) => [id, { id, name: id, state: "connected", onmidimessage: null as any }]));
    Object.defineProperty(navigator, "requestMIDIAccess", { configurable: true, value: async () => ({ inputs, onstatechange: null }) });
    (window as any).midi = (id: string, ...data: number[]) => inputs.get(id)!.onmidimessage?.({ data: new Uint8Array(data), timeStamp: performance.now() });
    localStorage.setItem("pf_live", JSON.stringify({ midi: true }));
  });
  await lab(page);
  await goTo(page, "Melody");
  const r = await page.evaluate(async () => {
    const { pf, wait, song, open, master } = (window as any).__care, midi = (window as any).midi, S = () => pf.useStudio.getState();
    const out: Record<string, [number, number]> = {};
    const after = async (name: string, press: () => unknown, lift: () => unknown) => {
      await open(song({}, false));
      await press();
      await wait(250);
      const held = master(0.1);
      await lift();
      await wait(500);
      out[name] = [held, master(0.1)];
      pf.engine.stop();
    };
    const on = (id: string, note = 60, ch = 0) => midi(id, 0x90 + ch, note, 100), off = (id: string, note = 60, ch = 0) => midi(id, 0x80 + ch, note, 0);
    await after("two controllers", () => { on("a"); on("b"); on("a", 60, 1); }, () => { off("a"); off("b"); off("a", 60, 1); });
    await after("pedal, then stop", async () => { await pf.engine.play(0); midi("a", 0xb0, 64, 127); on("a"); off("a"); }, () => pf.engine.stop());
    midi("a", 0xb0, 64, 0);
    await after("another song", () => on("a"), () => S().setProject(song({}, false)));
    off("a");
    await after("another sound", () => on("a"), () => S().update((p: any) => ({ ...p, channels: p.channels.map((c: any) => (c.id === "lead" ? { ...c, instrument: { type: "synth", synthId: "pad", presetId: "pad-strings", params: { release: 0.1 } } } : c)) })));
    off("a");
    return out;
  });
  report(FILE, "held", r);
  for (const [name, [held, left]] of Object.entries(r)) {
    expect(held, name).toBeGreaterThan(0.05);
    expect(left, name).toBeLessThan(0.001);
  }
});

test("the gate lets sound on one side through at full level, and shuts on quiet", async ({ page }) => {
  await openStudio(page);
  const r = await page.evaluate(async () => {
    const { Tone, EFFECT_DEFS } = (window as any).__pulseforge;
    const through = async (amp: number, side: number) => {
      const out = await Tone.Offline(() => {
        const gate = EFFECT_DEFS.gate.create({ threshold: -40, smoothing: 0.05 }), osc = new Tone.Oscillator(440, "sine"), level = new Tone.Gain(amp), sides = new Tone.Merge(2);
        osc.connect(level); level.connect(sides, 0, side); sides.connect(gate.input); gate.output.toDestination(); osc.start(0);
      }, 1, 2, 44100);
      return Math.max(...out.getChannelData(side).slice(22050).map(Math.abs)) / amp;
    };
    return { left: await through(0.4, 0), right: await through(0.4, 1), quiet: await through(0.002, 0) };
  });
  report(FILE, "gate", r);
  expect(r.left).toBeCloseTo(1, 1);
  expect(r.right).toBeCloseTo(1, 1);
  expect(r.quiet).toBeLessThan(0.01);
});

/** live audio nodes, after the garbage is gone */
async function nodes(page: Page): Promise<number> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  for (let i = 0; i < 3; i++) { await cdp.send("HeapProfiler.collectGarbage"); await page.waitForTimeout(200); }
  const { metrics } = await cdp.send("Performance.getMetrics");
  await cdp.detach();
  return metrics.find((m) => m.name === "AudioHandlers")!.value;
}
const openSong = (page: Page, id: string) => page.evaluate(async (id) => { const { pf, wait } = (window as any).__care; pf.useStudio.getState().setProject(pf.PROJECT_TEMPLATES.find((t: any) => t.id === id).create()); await wait(200); }, id);

test("changing effects and songs leaves no audio nodes behind", async ({ page }) => {
  await lab(page);
  await openSong(page, "phonk-memphis");
  const before = await nodes(page);
  for (let i = 0; i < 12; i++) await openSong(page, "phonk-memphis");
  const after = await nodes(page);
  report(FILE, "nodes", { before, after });
  expect((after - before) / 12).toBeLessThan(15); // it was 70 for every rebuild; the ten or so left are Tone's dry/wet mixers
});

/** Minutes of playing with a hand on everything: `PF_SOAK=1 npx playwright test engine-care`. */
test("long session: nothing grows, and stop is silence", async ({ page }) => {
  test.skip(!process.env.PF_SOAK, "takes three minutes: set PF_SOAK=1");
  test.setTimeout(400_000);
  await lab(page);
  await openSong(page, "phonk-memphis");
  await page.evaluate(async () => { const { pf } = (window as any).__care; pf.useStudio.getState().setPlayMode("pattern"); await pf.engine.play(0); });
  const seen: Array<{ nodes: number; events: number }> = [];
  for (let round = 0; round < 6; round++) {
    await page.evaluate(async () => {
      const { pf, wait } = (window as any).__care, E = pf.engine, S = () => pf.useStudio.getState(), types = Object.keys(pf.EFFECT_DEFS);
      const mixer = (fn: (c: any, k: number) => any) => S().update((p: any) => ({ ...p, mixer: { channels: p.mixer.channels.map(fn) } }));
      for (let i = 0; i < 160; i++) {
        const p = S().project, pat = p.patterns[i % p.patterns.length], ch = p.channels[i % p.channels.length].id;
        if (i % 8 === 0) mixer((c, k) => (k === 1 ? { ...c, effects: i % 16 ? c.effects.filter((f: any) => f.id !== "soak") : [...c.effects, { id: "soak", type: types[(i / 16) % types.length], enabled: true, params: {} }] } : c));
        else if (i % 8 === 1) mixer((c, k) => (k === 2 ? { ...c, soloed: !c.soloed } : c));
        else if (i % 8 === 2) S().select({ patternId: pat.id });
        else if (i % 8 === 3) await E.launchPattern(`col${i % 3}`, pat.id, 96);
        else if (i % 8 === 4) mixer((c) => ({ ...c, effects: c.effects.map((f: any, k: number) => (k ? f : { ...f, enabled: !f.enabled })) }));
        else if (i % 8 === 5) { if (i % 40 === 5) E.stop(); E.seek((i * 97) % 1500); if (!E.playing) await E.play(); }
        else S().update((q: any) => ({ ...q, patterns: q.patterns.map((x: any) => (x.id !== pat.id ? x : { ...x, steps: { ...x.steps, [ch]: (x.steps[ch] ?? []).some((s: any) => s.index === i % 16) ? x.steps[ch].filter((s: any) => s.index !== i % 16) : [...(x.steps[ch] ?? []), { index: i % 16, velocity: 0.8, probability: 1, micro: 0 }] } })) }));
        await wait(180);
      }
    });
    seen.push({ nodes: await nodes(page), events: await page.evaluate(() => Object.keys((window as any).__care.pf.Tone.getTransport()._scheduledEvents).length) });
    console.log(`soak round ${round + 1}: ${JSON.stringify(seen[round])}`);
  }
  report(FILE, "soak", seen);
  const [first, last] = [seen[0]!, seen[seen.length - 1]!];
  expect((last.nodes - first.nodes) / 5 / 20, "nodes kept for each effect added or removed").toBeLessThan(15);
  expect(last.events).toBeLessThan(1000);
  expect(await page.evaluate(async () => { const { pf, wait, master } = (window as any).__care; pf.engine.stop(); await wait(9000); return [pf.engine.playing, master()]; })).toEqual([false, 0]);
});
