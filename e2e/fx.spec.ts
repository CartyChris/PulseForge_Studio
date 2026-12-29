/** The new effects measured through the studio's own renderer, and their editors used like a person would. */
import { test, expect, type Page } from "@playwright/test";
import { goTo, openStudio, report } from "./helpers";
import { eqDb } from "../src/engine/fx/eq-math";

const FILE = "fx.json";

/** window.__fx.play({ signal, fx, bpm, sec, fromTick, automation }): one audio clip through one mixer channel, rendered. Plus the measurements. */
function install(): void {
  const pf = (window as any).__pulseforge, RATE = 44100;
  const play = async (job: any): Promise<Float32Array[]> => {
    const sec = job.sec ?? 2, bpm = job.bpm ?? 120;
    const buf = new AudioBuffer({ length: sec * RATE, numberOfChannels: 2, sampleRate: RATE });
    const s = job.signal;
    let seed = 1;
    const noise = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647) * 2 - 1; };
    for (let c = 0; c < 2; c++) {
      const x = buf.getChannelData(c);
      if (s === "impulse") { x[441] = 0.5; continue; }
      for (let i = 0; i < x.length; i++) {
        const t = i / RATE;
        x[i] = s === "steady" ? 0.25 : s === "loud" ? Math.max(-1, Math.min(1, 1.4 * Math.sin(2 * Math.PI * 97 * t) * (i % 11025 < 4000 ? 1 : 0.05) + 0.3 * noise()))
          : s === "wide" ? 0.2 * noise() + 0.2 * Math.sin(2 * Math.PI * (c ? 60 : 47) * t)
            : (s.amp ?? 0.25) * Math.sin(2 * Math.PI * s.tone * t) * (s.side && c ? -1 : 1);
      }
    }
    const p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create();
    p.bpm = bpm;
    const len = Math.round((sec * bpm * 96) / 60);
    p.mixer.channels.push({ id: "fx", name: "fx", color: "#888888", kind: "track", volumeDb: 0, pan: 0, muted: false, soloed: false, effects: (job.fx ?? []).map((f: any, i: number) => ({ id: `f${i}`, enabled: true, params: {}, ...f })), sends: [], outputId: null, sidechainFromId: null, sidechainDepth: 0.85, sidechainRelease: 0.12 });
    p.assets = [{ id: "sig", name: "sig", durationSec: sec, sampleRate: RATE, channels: 2, source: "import", blobKey: "sig", originalBlobKey: null, licenseNote: "", tags: [], favorite: false, bpmEstimate: null, keyEstimate: null, aiMeta: null }];
    const track = (id: string, kind: string) => ({ id, name: id, color: "#888888", kind, height: 56, muted: false, soloed: false, mixerChannelId: "fx", groupId: null, armed: false, inputDeviceId: null });
    const clip = (trackId: string, kind: string, extra: object) => ({ id: `c-${trackId}`, trackId, kind, startTick: 0, lengthTicks: len, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [], ...extra });
    p.tracks = [track("t", "audio")];
    p.clips = [clip("t", "audio", { assetId: "sig" })];
    if (job.automation) {
      p.tracks.push(track("auto", "automation"));
      p.clips.push(clip("auto", "automation", { automationTarget: { kind: "effect-param", mixerChannelId: "fx", effectId: job.automation.effectId, param: job.automation.param }, automationPoints: job.automation.points.map((q: any) => ({ curve: 0, ...q })) }));
    }
    const opts = job.fromTick ? { fromTick: job.fromTick, toTick: len } : {};
    return (await pf.renderProject(p, () => buf, { sampleRate: RATE, tailSec: 0.5, ...opts }, "fx")).channelData;
  };
  const db = (v: number) => (v > 1e-9 ? 20 * Math.log10(v) : -180);
  const rms = (x: ArrayLike<number>, a = 0.5, b = 1.5) => { let s = 0; const from = Math.floor(a * RATE), to = Math.floor(b * RATE); for (let i = from; i < to; i++) s += x[i]! ** 2; return db(Math.sqrt(s / (to - from))); };
  const peak = (chs: Float32Array[]) => Math.max(...chs.map((c) => c.reduce((m, v) => Math.max(m, Number.isFinite(v) ? Math.abs(v) : Infinity), 0)));
  (window as any).__fx = { play, rms, peak, db, RATE };
}
async function lab(page: Page): Promise<void> { await openStudio(page); await page.evaluate(install); }
/** level change in dB a tone sees through these effects */
const toneDb = (page: Page, hz: number, fx: object[]) => page.evaluate(async ({ hz, fx }) => {
  const F = (window as any).__fx;
  return F.rms((await F.play({ signal: { tone: hz }, fx }))[0]) - F.rms((await F.play({ signal: { tone: hz } }))[0]);
}, { hz, fx });

test("EQs: flat is 0 dB, a boost is what it says, and the drawn curve is the real one", async ({ page }) => {
  await lab(page);
  for (const hz of [100, 400, 1000, 2500, 8000]) {
    for (const type of ["eq3", "eq8"]) expect(Math.abs(await toneDb(page, hz, [{ type }])), `${type} flat at ${hz} Hz`).toBeLessThan(0.05);
  }
  expect(await toneDb(page, 60, [{ type: "eq3", params: { low: -6 } }])).toBeCloseTo(-6, 0);
  expect(Math.abs(await toneDb(page, 1000, [{ type: "eq8", params: { b4gain: 6, b4freq: 1000 } }]) - 6)).toBeLessThan(0.5);
  const params = { b1on: 1, b1freq: 120, b1slope: 48, b2gain: 5, b2freq: 200, b4gain: -8, b4freq: 900, b4q: 3, b7gain: 4, b7freq: 6000, b8on: 1, b8freq: 12000, b8slope: 12, out: -2 };
  const rows: Record<string, [number, number]> = {};
  for (const hz of [70, 120, 300, 900, 1500, 5000, 11000]) {
    const heard = await toneDb(page, hz, [{ type: "eq8", params }]), drawn = eqDb(params, hz, 44100);
    rows[hz] = [+heard.toFixed(2), +drawn.toFixed(2)];
    expect(Math.abs(heard - drawn), `${hz} Hz heard ${heard} drawn ${drawn}`).toBeLessThan(0.3);
  }
  report(FILE, "eq heard/drawn", rows);
});

test("volume shaper: ducks on every beat, starts anywhere in the bar, and can leave the sub alone", async ({ page }) => {
  await lab(page);
  const r = await page.evaluate(async () => {
    const F = (window as any).__fx;
    const full = (await F.play({ signal: "steady" }))[0][F.RATE]!; // what the mixer's own pan stages leave of it
    const lows = (x: Float32Array, n = 12, from = 0) => Array.from({ length: n }, (_, k) => { // when each cycle is quietest first, in ms
      const a = Math.round((from + k * 0.5) * F.RATE), w = x.subarray(a, a + F.RATE * 0.5);
      return { start: +(w[60]! / full).toFixed(3), mid: +(w[Math.round(0.2 * F.RATE)]! / full).toFixed(3), end: +(w[Math.round(0.46 * F.RATE)]! / full).toFixed(3) };
    });
    const pump = { type: "shaper", params: { shape: 0, depth: 1 } };
    const whole = (await F.play({ signal: "steady", sec: 6.5, fx: [pump] }))[0];
    const later = (await F.play({ signal: "steady", sec: 6.5, fx: [pump], fromTick: 48 }))[0]; // from half a beat in
    let worst = 0;
    for (let i = 2000; i < 4 * F.RATE; i++) worst = Math.max(worst, Math.abs(later[i]! - whole[i + F.RATE / 4]!) / full);
    const gate = (await F.play({ signal: "steady", fx: [{ type: "shaper", params: { shape: 3, depth: 1, smooth: 1 } }] }))[0];
    const sixteenth = 0.125 * F.RATE;
    const open = Array.from({ length: 8 }, (_, k) => [gate[Math.round((k + 0.25) * sixteenth)]!, gate[Math.round((k + 0.75) * sixteenth)]!].map((v) => +(v / full).toFixed(2)));
    const split = [{ type: "shaper", params: { shape: 0, depth: 1, split: 150 } }];
    const loss = async (hz: number) => F.rms((await F.play({ signal: { tone: hz }, fx: split }))[0]) - F.rms((await F.play({ signal: { tone: hz } }))[0]);
    return { beats: lows(whole), worst, open, subLoss: await loss(40), midLoss: await loss(2000) };
  });
  report(FILE, "shaper", r);
  for (const b of r.beats) { expect(b.start).toBeLessThan(0.03); expect(b.end).toBeGreaterThan(0.95); expect(b.mid).toBeGreaterThan(0.3); }
  expect(r.worst).toBeLessThan(0.004);
  for (const [a, b] of r.open) { expect(a).toBeGreaterThan(0.98); expect(b).toBeLessThan(0.02); }
  expect(r.subLoss).toBeGreaterThan(-1.5);
  expect(r.midLoss).toBeLessThan(-2);
});

test("volume shaper stays on the beat live: after play, a seek, a tempo change and loop wraps", async ({ page }) => {
  await lab(page);
  const r = await page.evaluate(async () => {
    const pf = (window as any).__pulseforge, st = () => pf.useStudio.getState(), wait = (ms: number) => new Promise((f) => setTimeout(f, ms));
    const p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create();
    const m = p.mixer.channels[0];
    m.effects = [{ id: "s", type: "shaper", enabled: true, params: { shape: 2, depth: 1, smooth: 1, rate: 7 } }]; // a square gate, one beat long: open, then shut
    p.patterns = [{ id: "pat", name: "x", color: "#888888", lengthSteps: 12, swing: 0, steps: {}, notes: {} }]; // three beats: every wrap lands on a beat of its own
    st().setProject(p);
    await pf.engine.init();
    const slot = () => pf.engine.effectSlot("master", "s");
    const raw = slot().input.context.rawContext;
    const dc = raw.createConstantSource();
    dc.offset.value = 0.25;
    let into: any = null;
    const feed = () => { const n = slot().input.input; if (into !== n) { dc.connect(n); into = n; } };
    feed();
    dc.start();
    const an = raw.createAnalyser();
    an.fftSize = 128;
    slot().output.output.connect(an);
    const buf = new Float32Array(128);
    // at least this long, and on a slow machine until there are enough readings to judge by
    const look = async (ms: number) => {
      let right = 0, wrong = 0;
      const from = performance.now(), more = () => { const t = performance.now() - from; return t < ms || (right + wrong < 20 && t < 15_000); };
      while (more()) {
        await wait(7);
        const before = raw.currentTime;
        an.getFloatTimeDomainData(buf);
        const lag = pf.engine.lookAhead + 64 / raw.sampleRate; // the transport reads ahead of what is sounding
        const tick = pf.engine.positionTicks - (lag * st().project.bpm * 96) / 60;
        if (raw.currentTime - before > 0.01) continue; // the page was held up between hearing and reading the position
        const beat = ((((tick % 288) + 288) % 288) % 96) / 96;
        if (beat < 0.08 || beat > 0.92 || Math.abs(beat - 0.5) < 0.08) continue; // too near an edge to call
        if (Math.abs(buf[64]! / 0.25 - (beat < 0.5 ? 1 : 0)) < 0.1) right++; else wrong++;
      }
      return { right, wrong };
    };
    const out: Record<string, { right: number; wrong: number }> = {};
    await pf.engine.play(0);
    await wait(150);
    out.play = await look(3000); // past the first wrap
    pf.engine.seek(130);
    await wait(150);
    out.seek = await look(3000);
    // the page hangs for a moment just as the shape is being started: it comes in late, but on the beat
    const make = raw.createBufferSource, hang = () => { const end = performance.now() + 200; while (performance.now() < end); raw.createBufferSource = make; return make.call(raw); };
    raw.createBufferSource = hang;
    pf.engine.seek(40);
    const hung = raw.createBufferSource !== hang;
    await wait(150);
    out.busy = await look(3000);
    st().update((q: any) => ({ ...q, bpm: 97 }));
    await wait(150);
    out.tempo = await look(3000);
    st().update((q: any) => ({ ...q, mixer: { channels: q.mixer.channels.map((c: any) => ({ ...c, effects: c.effects.map((f: any) => ({ ...f, enabled: false })) })) } }));
    await wait(400);
    an.getFloatTimeDomainData(buf);
    const off = buf[64]! / 0.25;
    st().update((q: any) => ({ ...q, mixer: { channels: q.mixer.channels.map((c: any) => ({ ...c, effects: c.effects.map((f: any) => ({ ...f, enabled: true })) })) } }));
    await wait(200);
    out.backOn = await look(3000);
    const rebuilds = pf.engine.rebuildCount;
    pf.engine.stop();
    await wait(200);
    an.getFloatTimeDomainData(buf);
    return { out, off, stopped: buf[64]! / 0.25, rebuilds, hung };
  });
  report(FILE, "shaper live", r);
  for (const [when, n] of Object.entries(r.out)) {
    expect(n.right, when).toBeGreaterThan(8);
    expect(n.wrong / (n.right + n.wrong), `off the beat after ${when}`).toBeLessThan(0.06);
  }
  expect(r.hung).toBe(true);
  expect(r.off).toBeCloseTo(1, 1);
  expect(r.stopped).toBeCloseTo(1, 1);
});

test("clipper and OTT: ceilings hold, quiet and loud move closer, idle mid/side changes nothing", async ({ page }) => {
  await lab(page);
  const r = await page.evaluate(async () => {
    const F = (window as any).__fx;
    const clip: Record<string, number> = {};
    const path = F.rms((await F.play({ signal: "steady" }))[0]) - F.db(0.25); // what the mixer's own pan stages take off
    for (const ceiling of [-1, -6]) for (const soft of [0, 1]) clip[`${ceiling}/${soft}`] = +(F.db(F.peak(await F.play({ signal: "loud", fx: [{ type: "clipper", params: { drive: 18, ceiling, soft } }] }))) - path).toFixed(3);
    const ott = await F.play({ signal: "loud", fx: [{ type: "ott", params: { depth: 1, out: 12 } }] });
    const gap = async (depth: number) => F.rms((await F.play({ signal: { tone: 700, amp: 0.5 }, fx: [{ type: "ott", params: { depth } }] }))[0]) - F.rms((await F.play({ signal: { tone: 700, amp: 0.005 }, fx: [{ type: "ott", params: { depth } }] }))[0]);
    const wide = await F.play({ signal: "wide", fx: [{ type: "midside" }] }), plain = await F.play({ signal: "wide" });
    let changed = 0;
    for (let c = 0; c < 2; c++) for (let i = 0; i < 60000; i++) changed = Math.max(changed, Math.abs(wide[c][i] - plain[c][i]));
    return {
      clip, ottPeak: F.peak(ott) / 10 ** (path / 20), gap0: await gap(0), gap1: await gap(1), changed,
    };
  });
  report(FILE, "dynamics", r);
  for (const [k, peak] of Object.entries(r.clip)) { const top = Number(k.split("/")[0]); expect(peak, k).toBeLessThanOrEqual(top + 0.01); expect(peak, k).toBeGreaterThan(top - 1); }
  expect(r.ottPeak).toBeLessThanOrEqual(1.001);
  expect(r.ottPeak).toBeGreaterThan(0.8);
  expect(r.gap0).toBeCloseTo(40, 0);
  expect(r.gap1).toBeLessThan(20); // the worklet is really there: the fallback doesn't lift quiet sounds
  expect(r.changed).toBeLessThan(1e-4);
});

test("mid/side: the bass is really mono below the line, the width control reaches both ends", async ({ page }) => {
  await openStudio(page);
  // measured at the effect itself, on both of its channels
  const r = await page.evaluate(async () => {
    const pf = (window as any).__pulseforge, wait = (ms: number) => new Promise((f) => setTimeout(f, ms));
    await pf.engine.init();
    const measure = async (hz: number, side: boolean, params: Record<string, number>) => {
      const node = pf.EFFECT_DEFS.midside.create({ mid: 0, side: 0, width: 1, mono: 0, ...params }), raw = node.input.context.rawContext;
      const osc = raw.createOscillator(), flip = raw.createGain(), both = raw.createChannelMerger(2), split = raw.createChannelSplitter(2);
      osc.frequency.value = hz; flip.gain.value = side ? -1 : 1;
      osc.connect(both, 0, 0); osc.connect(flip); flip.connect(both, 0, 1);
      both.connect(node.input.input); node.output.output.connect(split);
      const ears = [0, 1].map((c) => { const a = raw.createAnalyser(); a.fftSize = 8192; split.connect(a, c); return a; });
      osc.start();
      await wait(700);
      const [l, r] = ears.map((a) => { const x = new Float32Array(8192); a.getFloatTimeDomainData(x); return x; }) as [Float32Array, Float32Array];
      osc.stop(); node.dispose();
      let mid = 0, sides = 0;
      l.forEach((v, i) => { mid += ((v + r[i]!) / 2) ** 2; sides += ((v - r[i]!) / 2) ** 2; });
      const db = (v: number) => +(10 * Math.log10((2 * v) / 8192 + 1e-12)).toFixed(2); // 0 dB = the oscillator
      return { mid: db(mid), side: db(sides) };
    };
    return {
      side60: await measure(60, true, { mono: 150 }), side1k: await measure(1000, true, { mono: 150 }), mid60: await measure(60, false, { mono: 150 }),
      zero: await measure(1000, true, { width: 0 }), up: await measure(1000, true, { side: 6 }), as_is: await measure(60, true, {}),
    };
  });
  report(FILE, "mid/side", r);
  expect(r.side60.side).toBeLessThan(-24);
  expect(r.side1k.side).toBeCloseTo(0, 0);
  expect(r.mid60.mid).toBeCloseTo(0, 0);
  expect(r.zero.side).toBeLessThan(-80);
  expect(r.up.side).toBeCloseTo(6, 0);
  expect(r.as_is.side).toBeCloseTo(0, 0);
  expect(r.as_is.mid).toBeLessThan(-80);
});

test("synced delay lands on the note at two tempos; dry/wet at 0 gives back the input, even around late effects", async ({ page }) => {
  await lab(page);
  const r = await page.evaluate(async () => {
    const F = (window as any).__fx, pf = (window as any).__pulseforge;
    const echo = async (bpm: number, note: string) => {
      const x = (await F.play({ signal: "impulse", bpm, fx: [{ type: "delay", params: { time: 0.1, feedback: 0, wet: 1 }, sync: { time: note } }] }))[0] as Float32Array;
      let best = 0;
      x.forEach((v, i) => { if (Math.abs(v) > Math.abs(x[best]!)) best = i; });
      return (best - 441) / F.RATE;
    };
    const dry = await F.play({ signal: "wide" });
    const off: Record<string, number> = {}, half: Record<string, number> = {};
    for (const type of Object.keys(pf.EFFECT_DEFS)) {
      const x = await F.play({ signal: "wide", fx: [{ type, mix: 0 }] });
      let worst = 0;
      const late = { compressor: 1, transient: 1, multiband: 1, saturation: 1, clipper: 1, limiter: 1, eq3: 1, ott: 1 }[type];
      if (late) worst = Math.abs(F.rms(x[0]) - F.rms(dry[0])) / 100; // these hold the dry side back to stay in step: same sound, a little later
      else for (let i = 2000; i < 60000; i++) worst = Math.max(worst, Math.abs(x[0][i] - dry[0][i]));
      off[type] = +worst.toFixed(5);
    }
    // half dry, half wet with settings that change nothing: a comb filter would show up as lost highs
    for (const [type, params] of Object.entries({ compressor: { threshold: 0, ratio: 1, knee: 0 }, clipper: { drive: 0, ceiling: 0, soft: 0 }, eq3: {}, ott: { depth: 0 }, eq8: {} }))
      for (const tone of [400, 3000, 9000]) half[`${type}@${tone}`] = +(F.rms((await F.play({ signal: { tone }, fx: [{ type, params, mix: 0.5 }] }))[0]) - F.rms((await F.play({ signal: { tone } }))[0])).toFixed(2);
    return { echo: [await echo(120, "1/8d"), await echo(90, "1/8d"), await echo(120, "1/4t")], off, half };
  });
  report(FILE, "sync and mix", r);
  expect(r.echo[0]).toBeCloseTo(0.375, 3);
  expect(r.echo[1]).toBeCloseTo(0.5, 3);
  expect(r.echo[2]).toBeCloseTo(1 / 3, 3);
  for (const [type, worst] of Object.entries(r.off)) expect(worst, `${type} at mix 0`).toBeLessThan(0.001);
  for (const [k, lost] of Object.entries(r.half)) expect(Math.abs(lost), `${k} at mix 50%`).toBeLessThan(0.6);
});

test("automation of an effect happens at the right moment in an export", async ({ page }) => {
  await lab(page);
  const r = await page.evaluate(async () => {
    const F = (window as any).__fx;
    // gain 0.75 of its range (6 dB) for the first second, then down to 0.5 (-12 dB)
    const x = (await F.play({ signal: "steady", fx: [{ type: "gain" }], automation: { effectId: "f0", param: "gain", points: [{ tick: 0, value: 0.75 }, { tick: 191, value: 0.75 }, { tick: 192, value: 0.5 }, { tick: 384, value: 0.5 }] } }))[0];
    const full = F.rms((await F.play({ signal: "steady" }))[0]);
    return { early: F.rms(x, 0.3, 0.9) - full, late: F.rms(x, 1.2, 1.8) - full };
  });
  report(FILE, "automation", r);
  expect(r.early).toBeCloseTo(6, 0);
  expect(r.late).toBeCloseTo(-12, 0);
});

test("bypass and mix fade without a click or a rebuild; undo brings a control back", async ({ page }) => {
  await lab(page);
  const r = await page.evaluate(async () => {
    const pf = (window as any).__pulseforge, st = () => pf.useStudio.getState(), wait = (ms: number) => new Promise((f) => setTimeout(f, ms));
    const p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create();
    p.mixer.channels[0].effects = [{ id: "g", type: "gain", enabled: true, params: { gain: -12 } }];
    st().setProject(p);
    await pf.engine.init();
    const slot = pf.engine.effectSlot("master", "g"), raw = slot.input.context.rawContext;
    const dc = raw.createConstantSource(); dc.offset.value = 0.5; dc.connect(slot.input.input); dc.start();
    const an = raw.createAnalyser(); an.fftSize = 32768; slot.output.output.connect(an); // the last 0.7 seconds
    const heard = new Float32Array(32768);
    let jump = 0;
    const listen = () => { an.getFloatTimeDomainData(heard); return heard[32767]!; };
    const step = async (patch: object) => {
      st().update((q: any) => ({ ...q, mixer: { channels: q.mixer.channels.map((c: any) => ({ ...c, effects: c.effects.map((f: any) => ({ ...f, ...patch })) })) } }));
      await wait(450);
      const now = listen();
      for (let i = 1; i < heard.length; i++) jump = Math.max(jump, Math.abs(heard[i]! - heard[i - 1]!));
      return now;
    };
    await wait(1200);
    const built = pf.engine.rebuildCount;
    const off = await step({ enabled: false }), on = await step({ enabled: true }), half = await step({ mix: 0.5 });
    st().dispatch({ type: "setEffectParameter", mixerChannelId: "master", effectId: "g", param: "gain", value: 0 }); await wait(200);
    st().undo(); st().undo(); await wait(200);
    return { off, on, half, jump, rebuilt: pf.engine.rebuildCount - built, undone: listen() };
  });
  report(FILE, "bypass", r);
  expect(r.off).toBeCloseTo(0.5, 2);
  expect(r.on).toBeCloseTo(0.1256, 2);
  expect(r.half).toBeCloseTo(0.3128, 2);
  expect(r.undone).toBeCloseTo(0.1256, 2);
  expect(r.jump).toBeLessThan(0.01); // 0.37 in one sample would be the click
  expect(r.rebuilt).toBe(0);
});

const overflow = (page: Page) => page.evaluate(() => {
  const m = document.querySelector<HTMLElement>(".modal")!, box = m.getBoundingClientRect();
  const out = [...m.querySelectorAll<HTMLElement>("button, input, select, svg, canvas")].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1); }).map((el) => `${el.tagName} ${el.getAttribute("aria-label") ?? el.className}`);
  if (box.left < 0 || box.right > innerWidth || m.scrollWidth > m.clientWidth + 1) out.push(`modal ${box.left}-${box.right} of ${innerWidth}, scrolls ${m.scrollWidth - m.clientWidth}`);
  return out;
});

test("editors fit laptop, tablet and phone; the mixer line does too", async ({ page }) => {
  await openStudio(page);
  for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => {
      const pf = (window as any).__pulseforge, p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create();
      p.mixer.channels[0].effects = ["eq8", "shaper", "ott", "clipper", "midside", "delay", "tremolo"].map((type, i) => ({ id: `e${i}`, type, enabled: true, params: type === "shaper" ? { shape: 6 } : {}, ...(type === "delay" ? { sync: { time: "1/8d" } } : {}) }));
      pf.useStudio.getState().setProject(p);
    });
    await goTo(page, "Mix");
    for (const name of ["EQ 8", "Volume Shaper", "OTT", "Clipper", "Mid/Side", "Delay", "Tremolo"]) {
      await page.locator(".fx-name", { hasText: name }).first().click();
      await expect(page.locator(".modal.fx-editor h2")).toContainText(name);
      await page.waitForTimeout(450); // the entrance animation scales the window
      expect(await overflow(page), `${name} at ${width}`).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(page.locator(".modal")).toHaveCount(0);
    }
  }
});

test("using them: draw an EQ, sync a delay, reorder, copy a chain, keep it, compare two mixes, type a level", async ({ page }) => {
  await openStudio(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    const pf = (window as any).__pulseforge, p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create();
    p.mixer.channels.push({ ...p.mixer.channels[0], id: "keys", name: "Keys", kind: "track", effects: [] });
    pf.useStudio.getState().setProject(p);
  });
  await goTo(page, "Mix");
  const chan = (id: string) => page.evaluate((k) => (window as any).__pulseforge.useStudio.getState().project.mixer.channels.find((c: any) => c.id === k), id);
  const undoDepth = () => page.evaluate(() => (window as any).__pulseforge.useStudio.getState().undoStack.length);
  const escape = async () => {
    const focus = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120));
    await page.keyboard.press("Escape");
    await expect(page.locator(".modal"), `Esc closes the editor (focus was on ${focus})`).toHaveCount(0);
  };
  const add = page.getByLabel("Add an effect to Keys");
  await add.selectOption("eq8");
  await add.selectOption("delay");
  expect((await chan("keys")).effects[1].sync).toEqual({ time: "1/8d" });

  // EQ: drag band 4 up and right, as one undo step; double-click flattens it; keys and typing work
  await page.locator(".fx-name", { hasText: "EQ 8" }).click();
  await page.waitForTimeout(450);
  const dot = (await page.locator('[data-band="3"] .dot').boundingBox())!;
  const x = dot.x + dot.width / 2, y = dot.y + dot.height / 2, before = await undoDepth();
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 20, y - 20, { steps: 4 }); await page.mouse.move(x + 40, y - 45, { steps: 4 }); await page.mouse.up();
  let p = (await chan("keys")).effects[0].params;
  expect(p.b4gain).toBeGreaterThan(5); expect(p.b4freq).toBeGreaterThan(900);
  expect(await undoDepth()).toBe(before + 1);
  await page.mouse.wheel(0, -300);
  await page.keyboard.press("ArrowUp");
  const q = (await chan("keys")).effects[0].params;
  expect(q.b4gain).toBeCloseTo(p.b4gain + 0.5, 3); expect(q.b4q).toBeGreaterThan(1.3);
  await page.getByLabel("Band frequency (Hz)").fill("1.2k"); await page.keyboard.press("Enter");
  p = (await chan("keys")).effects[0].params;
  expect(p.b4freq).toBe(1200);
  await expect(page.locator(".eq-num i")).toContainText("D6");
  await page.evaluate(() => (window as any).__pulseforge.useStudio.getState().dispatch({ type: "setEffectParameter", mixerChannelId: "keys", effectId: (window as any).__pulseforge.useStudio.getState().project.mixer.channels.find((c: any) => c.id === "keys").effects[0].id, param: "b4freq", value: 1234.5 }));
  await page.getByLabel("Band frequency (Hz)").click(); await page.getByLabel("Band Q").click(); // looking is not typing
  expect((await chan("keys")).effects[0].params.b4freq).toBe(1234.5);
  const moved = (await page.locator('[data-band="3"] .dot').boundingBox())!;
  await page.mouse.dblclick(moved.x + moved.width / 2, moved.y + moved.height / 2);
  expect((await chan("keys")).effects[0].params.b4gain).toBe(0);
  const graph = (await page.locator(".eq-graph").boundingBox())!;
  await page.mouse.dblclick(graph.x + graph.width * 0.62, graph.y + 30);
  expect(Object.entries((await chan("keys")).effects[0].params).some(([k, v]) => /gain$/.test(k) && (v as number) > 10)).toBe(true);
  await escape();

  // delay: free, then back on the beat
  await page.locator(".fx-name", { hasText: "Delay" }).click();
  await page.getByLabel("Time (s) note length").selectOption("1/4");
  expect((await chan("keys")).effects[1].sync).toEqual({ time: "1/4" });
  await page.getByRole("button", { name: "sec", exact: true }).click();
  expect((await chan("keys")).effects[1]).toMatchObject({ params: { time: 0.5 } });
  expect((await chan("keys")).effects[1].sync).toBeUndefined();
  await escape();

  // Esc with the cursor in a number box: drops what was typed first, then closes the window
  await page.locator(".fx-name", { hasText: "Delay" }).click();
  const box = page.getByLabel("Feedback value");
  await box.fill("0.9"); await page.keyboard.press("Escape");
  await expect(page.locator(".modal")).toHaveCount(1);
  expect((await chan("keys")).effects[1].params.feedback).toBeUndefined();
  await box.click();
  await escape();

  // order: drag the delay above the EQ, then back with the menu
  const chips = page.locator(".strip:not(.master) .fx-chip");
  const from = (await chips.nth(1).boundingBox())!, to = (await chips.nth(0).boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + 8); await page.mouse.down(); await page.mouse.move(to.x + 40, to.y + 10, { steps: 5 }); await page.mouse.move(to.x + 40, to.y + 2, { steps: 3 }); await page.mouse.up();
  expect((await chan("keys")).effects.map((f: any) => f.type)).toEqual(["delay", "eq8"]);
  await expect(page.locator(".modal")).toHaveCount(0);
  await page.getByLabel("Delay options").click();
  await page.getByRole("menuitem", { name: "Move down" }).click();
  expect((await chan("keys")).effects.map((f: any) => f.type)).toEqual(["eq8", "delay"]);

  // the whole chain onto the master, and kept for other songs
  await page.getByLabel("Effect chain options for Keys").click();
  await page.getByRole("menuitem", { name: "Copy the whole chain" }).click();
  await page.getByLabel("Effect chain options for Master").click();
  await page.getByRole("menuitem", { name: "Paste 2 effects" }).click();
  const [a, b] = [await chan("keys"), await chan("master")];
  expect(b.effects.map((f: any) => [f.type, f.params])).toEqual(a.effects.map((f: any) => [f.type, f.params]));
  expect(b.effects[0].id).not.toBe(a.effects[0].id);
  await page.getByLabel("Effect chain options for Keys").click();
  await page.getByRole("menuitem", { name: "Save as my chain…" }).click();
  await page.getByRole("dialog", { name: "Name this chain" }).getByRole("textbox").fill("My bus");
  await page.keyboard.press("Enter");
  await expect(add.locator('option:text-is("My bus")')).toHaveCount(1);
  await page.reload();
  await page.waitForFunction(() => (window as any).__pulseforge?.useStudio.getState().projectLoaded);
  await page.evaluate(() => { const pf = (window as any).__pulseforge; pf.useStudio.getState().setProject(pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create()); });
  await goTo(page, "Mix");
  await page.getByLabel("Add an effect to Master").selectOption({ label: "My bus" });
  expect((await chan("master")).effects.map((f: any) => f.type)).toEqual(["eq8", "delay"]);

  // levels: type one, fine drag, double-click; then A against B
  await page.getByLabel("Master volume in dB").fill("-7.5"); await page.keyboard.press("Enter");
  expect((await chan("master")).volumeDb).toBe(-7.5);
  await page.getByRole("button", { name: "Mix B", exact: true }).click();
  const fader = page.getByLabel("Master volume", { exact: true }), f = (await fader.boundingBox())!;
  const drag = async (dy: number) => { await page.mouse.move(f.x + f.width / 2, f.y + f.height / 2); await page.mouse.down(); await page.mouse.move(f.x + f.width / 2, f.y + f.height / 2 - dy, { steps: 4 }); await page.mouse.up(); return (await chan("master")).volumeDb; };
  await page.keyboard.down("Shift");
  const fine = await drag(20);
  await page.keyboard.up("Shift");
  expect(fine).toBeGreaterThan(-7.5); expect(fine).toBeLessThan(-4);
  await fader.dblclick();
  expect((await chan("master")).volumeDb).toBe(0);
  const steps = await undoDepth();
  await page.getByRole("button", { name: "Mix A", exact: true }).click();
  expect((await chan("master")).volumeDb).toBe(-7.5);
  expect(await undoDepth()).toBe(steps + 1);
  await page.getByRole("button", { name: "Mix B", exact: true }).click();
  expect((await chan("master")).volumeDb).toBe(0);
});
