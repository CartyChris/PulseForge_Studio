/** What the engine plays, measured: stereo, chokes, rolls, passes, slides, solo, tempo, reverb, and live playback against the clock. */
import { test, expect, type Page } from "@playwright/test";
import { openStudio, report } from "./helpers";

const FILE = "engine-metrics.json";

/** window.__eng: tiny songs of our own samples, and measurements. 120 BPM: 192 ticks = 1 s. Runs in the page. */
function installLab(): void {
  const pf = (window as any).__pulseforge, RATE = 44100;
  const db = (x: number) => +(x > 1e-9 ? 20 * Math.log10(x) : -180).toFixed(2);
  const rms = (x: Float32Array, a = 0, b = Infinity) => { let s = 0, n = 0; for (let i = Math.max(0, Math.floor(a * RATE)); i < Math.min(x.length, b * RATE); i++) { s += x[i]! ** 2; n++; } return db(Math.sqrt(s / Math.max(1, n))); };
  const make = (sec: number, f: (t: number, c: number) => number, channels = 1) => {
    const b = new AudioBuffer({ length: Math.round(sec * RATE), numberOfChannels: channels, sampleRate: RATE });
    for (let c = 0; c < channels; c++) { const x = b.getChannelData(c); for (let i = 0; i < x.length; i++) x[i] = f(i / RATE, c); }
    return b;
  };
  const sine = (hz: number, amp = 0.5) => (t: number) => amp * Math.sin(2 * Math.PI * hz * t);
  const buffers: Record<string, AudioBuffer> = {
    tone: make(4, sine(441)), side: make(4, (t, c) => (c ? -1 : 1) * sine(441)(t), 2),
    click: make(0.003, (t) => 0.8 * (1 - t / 0.003)), down: make(0.003, (t) => -0.8 * (1 - t / 0.003)),
    late: make(3, (t) => (t >= 1 && t < 1.003 ? 0.8 * (1 - (t - 1) / 0.003) : 0)), // a click exactly 1 s in
  };
  const resolve = (id: string) => buffers[id] ?? null;
  const base = { muted: false, soloed: false, color: "#888888" };
  const strip = (id: string, more: object = {}) => ({ ...base, id, name: id, kind: "track", volumeDb: 0, pan: 0, effects: [], sends: [], outputId: null, sidechainFromId: null, sidechainDepth: 0.85, sidechainRelease: 0.12, ...more });
  const sampler = (id: string, assetId: string, params: object = {}, more: object = {}) => ({ ...base, id, name: id, volumeDb: 0, pan: 0, mixerChannelId: null, instrument: { type: "sampler", assetId, params: { rootNote: 69, attack: 0.001, release: 0.01, ...params } }, ...more });
  const synth = (id: string, presetId: string, more: object = {}) => { const p = pf.INSTRUMENT_PRESETS.find((x: any) => x.id === presetId); return { ...base, id, name: id, volumeDb: 0, pan: 0, mixerChannelId: null, instrument: { type: "synth", synthId: p.engineId, presetId, params: p.params }, ...more }; };
  const step = (index: number, more: object = {}) => ({ index, velocity: 1, probability: 1, micro: 0, ...more });
  const note = (pitch: number, startTick: number, lengthTicks: number, more: object = {}) => ({ id: `n${pitch}-${startTick}`, pitch, startTick, lengthTicks, velocity: 1, pan: 0, probability: 1, ...more });
  const clip = (trackId: string, kind: string, startTick: number, lengthTicks: number, more: object) => ({ id: `${trackId}-${startTick}`, trackId, kind, startTick, lengthTicks, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [], ...more });
  const track = (id: string, kind: string, mixerChannelId: string | null = null) => ({ ...base, id, name: id, kind, height: 56, mixerChannelId, groupId: null, armed: false, inputDeviceId: null });
  /** one 16-step pattern played for `bars` */
  const song = ({ channels = [], strips = [], steps = {}, notes = {}, pattern = {}, bars = 1 }: any) => {
    const p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create();
    p.channels = channels;
    p.mixer.channels = [...p.mixer.channels.filter((c: any) => c.kind === "master").map((c: any) => ({ ...c, effects: [], volumeDb: 0 })), ...strips];
    p.patterns = [{ id: "pat", name: "x", color: "#888888", lengthSteps: 16, swing: 0, steps, notes, ...pattern }];
    p.tracks = [track("t", "pattern")];
    p.clips = [clip("t", "pattern", 0, bars * 384, { patternId: "pat" })];
    p.assets = Object.entries(buffers).map(([id, b]) => ({ id, name: id, durationSec: b.duration, sampleRate: RATE, channels: b.numberOfChannels, source: "import", blobKey: id, originalBlobKey: null, licenseNote: "", tags: [], favorite: false, bpmEstimate: null, keyEstimate: null, aiMeta: null }));
    return p;
  };
  const withAudio = (p: any, assetId: string, mixerChannelId: string | null, sec: number, more: object = {}) => { p.tracks.push(track("a", "audio", mixerChannelId)); p.clips = [...p.clips.filter((c: any) => c.kind !== "pattern" || Object.keys(p.patterns[0].steps).length), clip("a", "audio", 0, sec * 192, { assetId, ...more })]; return p; };
  const render = async (p: any, opts: object = {}) => {
    const r = await pf.renderProject(p, resolve, { sampleRate: RATE, tailSec: 0.5, ...opts }, "eng"), [l, q] = r.channelData as Float32Array[];
    return { l: l!, r: q!, mid: l!.map((v, i) => (v + q![i]!) / 2), side: l!.map((v, i) => (v - q![i]!) / 2), sec: r.durationSec as number };
  };
  /** seconds at which something louder than `level` starts after at least 4 ms of quiet */
  const onsets = (x: Float32Array, level = 0.05) => { const out: number[] = []; let quiet = 1e9; for (let i = 0; i < x.length; i++) { if (Math.abs(x[i]!) > level) { if (quiet > 0.004 * RATE) out.push(+(i / RATE).toFixed(4)); quiet = 0; } else quiet++; } return out; };
  const hz = (x: Float32Array, a: number, b: number) => { const at: number[] = []; for (let i = Math.floor(a * RATE); i < b * RATE; i++) if (x[i - 1]! < 0 && x[i]! >= 0) at.push(i - 1 + x[i - 1]! / (x[i - 1]! - x[i]!)); return at.length < 2 ? 0 : +(((at.length - 1) * RATE) / (at[at.length - 1]! - at[0]!)).toFixed(1); };
  /** the last 0.7 s of what came out of the speakers */
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let tap: AnalyserNode | null = null;
  const live = {
    open: async (p: any, mode: "song" | "pattern" = "song") => {
      const S = pf.useStudio.getState();
      await pf.engine.init();
      for (const [id, b] of Object.entries(buffers)) pf.engine.setAssetBuffer(id, b);
      S.setPlayMode(mode);
      S.update(() => p, { undoable: false });
      pf.engine.applyProject(p);
      if (!tap) { const out = pf.engine.destination(), ctx = out.context.rawContext; tap = ctx.createAnalyser() as AnalyserNode; tap.fftSize = 32768; pf.Tone.connect(out, tap); }
      await wait(200);
    },
    heard: () => { const x = new Float32Array(32768); tap!.getFloatTimeDomainData(x); return x; },
    rate: () => tap!.context.sampleRate,
    level: (sec = 0.1) => { const x = live.heard(), n = Math.round(sec * live.rate()); let s = 0; for (const v of x.slice(-n)) s += v * v; return db(Math.sqrt(s / n)); },
    /** the level between two moments of the audio clock, both within the last 0.7 s once it gets there: a page that was busy meanwhile reads the same stretch */
    between: async (from: number, to: number) => {
      while (pf.engine.audioTime < to + 0.02) await wait(4);
      const x = live.heard(), end = pf.engine.audioTime, at = (t: number) => Math.max(0, Math.round(x.length - (end - t) * live.rate()));
      let s = 0; const part = x.slice(at(from), at(to)); for (const v of part) s += v * v;
      return db(Math.sqrt(s / Math.max(1, part.length)));
    },
    /** wait until something is heard, two seconds at most */
    sounding: async () => { let l = -180; for (let i = 0; i < 200 && (l = live.level(0.05)) < -30; i++) await wait(10); return l; },
    /** wait until the transport passes a tick */
    until: async (tick: number) => { while (pf.engine.playing && pf.engine.positionTicks < tick) await wait(4); },
  };
  (window as any).__eng = { pf, RATE, db, rms, buffers, resolve, strip, sampler, synth, step, note, clip, track, song, withAudio, render, onsets, hz, wait, live };
}

async function lab(page: Page): Promise<void> {
  await openStudio(page);
  await page.evaluate(installLab);
}

test("stereo survives the mixer, and nothing in the middle changes level", async ({ page }) => {
  await lab(page);
  const r = await page.evaluate(async () => {
    const E = (window as any).__eng, { strip, song, withAudio, render, rms, sampler, synth, step, note } = E;
    // sound that is only different left and right, through a strip, a bus and the master
    const side = await render(withAudio(song({ strips: [strip("s", { outputId: "b" }), strip("b", { kind: "bus" })] }), "side", "s", 2));
    const middle = await render(withAudio(song({ strips: [strip("s", { outputId: "b" }), strip("b", { kind: "bus" })] }), "tone", "s", 2));
    const pans: number[][] = [];
    for (const pan of [-1, -0.5, 0, 0.3, 1]) { const x = await render(withAudio(song({ strips: [strip("s", { pan })] }), "tone", "s", 1)); pans.push([pan, rms(x.l, 0.1, 0.9), rms(x.r, 0.1, 0.9)]); }
    const width = async (p: any) => { const x = await render(p, { tailSec: 1 }); return +(rms(x.side) - rms(x.mid)).toFixed(1); };
    const through = (type: string, params: object) => song({ strips: [strip("s", { effects: [{ id: "f", type, enabled: true, params }] })], channels: [sampler("c", "click", {}, { mixerChannelId: "s" })], steps: { c: [step(0)] } });
    const forge = E.pf.INSTRUMENT_PRESETS.find((p: any) => p.engineId === "forge" && /pad/i.test(p.category + p.name));
    return {
      side: [rms(side.side, 0.1, 1.9), rms(side.mid, 0.1, 1.9)], middle: rms(middle.mid, 0.1, 1.9), pans,
      pingpong: await width(through("pingpong", { time: 0.2, feedback: 0.5, wet: 1 })), reverb: await width(through("reverb", { decay: 1, wet: 1 })),
      widener: await width(withAudio(song({ strips: [strip("s", { effects: [{ id: "f", type: "widener", enabled: true, params: { width: 0.9 } }] })] }), "side", "s", 1)),
      forge: await width(song({ channels: [synth("c", forge.id, { mixerChannelId: null })], notes: { c: [note(60, 0, 288)] } })),
      padPan: await (async () => { const x = await render(song({ channels: [sampler("c", "tone", {}, { pan: -1 })], notes: { c: [note(69, 0, 192)] } })); return [rms(x.l, 0.1, 0.9), rms(x.r, 0.1, 0.9)]; })(),
    };
  });
  report(FILE, "stereo", r);
  const src = 20 * Math.log10(0.5 * Math.SQRT1_2), stage = 20 * Math.log10(Math.SQRT1_2);
  expect(Math.abs(r.side[0]! - (src + 3 * stage))).toBeLessThan(0.1);
  expect(r.side[1]).toBeLessThan(-100);
  expect(Math.abs(r.middle - (src + 3 * stage))).toBeLessThan(0.1);
  for (const [pan, l, right] of r.pans) { // the level and place the old panner gave a mono sound
    const x = ((pan! + 1) / 2) * (Math.PI / 2), want = (g: number) => src + stage + 20 * Math.log10(Math.max(1e-9, g));
    if (Math.cos(x) > 0.01) expect(Math.abs(l! - want(Math.cos(x))), `left at ${pan}`).toBeLessThan(0.1); else expect(l).toBeLessThan(-80);
    if (Math.sin(x) > 0.01) expect(Math.abs(right! - want(Math.sin(x))), `right at ${pan}`).toBeLessThan(0.1); else expect(right).toBeLessThan(-80);
  }
  expect(r.pingpong).toBeGreaterThan(-6);
  expect(r.reverb).toBeGreaterThan(-6);
  expect(r.widener).toBeGreaterThan(20);
  expect(r.forge).toBeGreaterThan(-30);
  expect(r.padPan[0]! - r.padPan[1]!).toBeGreaterThan(60);
});

test("songs keep their level in the middle", async ({ page }) => {
  test.setTimeout(240_000);
  await lab(page);
  // the middle of two busy bars with the master's own effects off. The songs were remixed on purpose after the mixer
  // became stereo (it kept their old levels within 0.15 dB), so these are the new mixes: a later change to the engine must not move them
  const before: Record<string, number> = { "screwed-tape": -18.97, "sample-flip": -19.02, "lofi-tape": -17.41, "phonk-memphis": -17.95 };
  const rows = await page.evaluate(async (ids) => {
    const E = (window as any).__eng, out: any[] = [];
    for (const id of ids) {
      const p = E.pf.PROJECT_TEMPLATES.find((t: any) => t.id === id).create();
      for (const c of p.mixer.channels) if (c.kind === "master") c.effects = [];
      const busy = (tick: number) => p.clips.filter((c: any) => c.startTick <= tick && c.startTick + c.lengthTicks > tick).length;
      const from = [...p.sections].sort((a: any, b: any) => busy(b.startTick) - busy(a.startTick))[0].startTick;
      const opts = { fromTick: from, toTick: from + 768, tailSec: 1 };
      let ms = performance.now();
      const x = await E.render(p, opts);
      ms = performance.now() - ms;
      const y = await E.render(p, opts);
      let diff = 0;
      for (let i = 0; i < x.l.length; i++) diff = Math.max(diff, Math.abs(x.l[i] - y.l[i]), Math.abs(x.r[i] - y.r[i]));
      out.push({ id, mid: E.rms(x.mid), side: E.rms(x.side), msPerSec: Math.round(ms / x.sec), twice: E.db(diff) });
    }
    return out;
  }, Object.keys(before));
  report(FILE, "songs", rows);
  for (const r of rows) {
    expect.soft(Math.abs(r.mid - before[r.id]!), r.id).toBeLessThan(0.15);
    expect.soft(r.side, `${r.id} has sides (there were none at all)`).toBeGreaterThan(r.mid - 45);
    expect.soft(r.twice, `${r.id} renders the same twice`).toBeLessThan(-80);
  }
});

test("rolls, short rows, passes, pitch, pan and chokes land where they should", async ({ page }) => {
  await lab(page);
  const r = await page.evaluate(async () => {
    const { song, sampler, step, note, render, onsets, rms, hz } = (window as any).__eng;
    const click = (id: string, more: object = {}) => sampler(id, "click", {}, more);
    const roll = onsets((await render(song({ channels: [click("c")], steps: { c: [step(4, { ratchet: 5 })] } }))).mid);
    const short = onsets((await render(song({ channels: [click("c")], steps: { c: [step(0)] }, pattern: { channelLengths: { c: 6 } }, bars: 2 }))).mid);
    const passes = onsets((await render(song({ channels: [click("c")], steps: { c: [step(0, { every: [2, 3] })] }, bars: 6 }))).mid);
    const cut = async (group?: number) => { const x = await render(song({ channels: [sampler("open", "tone", {}, { chokeGroup: group }), sampler("shut", "click", {}, { chokeGroup: group })], steps: { open: [step(0)], shut: [step(8)] } })); return [rms(x.mid, 0.9, 0.99), rms(x.mid, 1.01, 1.5)]; };
    const tuned = await render(song({ channels: [sampler("c", "tone")], steps: { c: [step(0, { pitch: 12, pan: 1 })] } }));
    const slid = await render(song({ channels: [sampler("c", "tone", { loop: true })], notes: { c: [note(57, 0, 288), note(69, 96, 48, { slide: true }), note(69, 288, 96, { muted: true })] } }));
    const chance = async () => onsets((await render(song({ channels: [click("c")], steps: { c: Array.from({ length: 16 }, (_, i) => step(i, { probability: 0.5 })) }, bars: 2 }))).mid);
    return {
      roll, short, passes, choked: await cut(1), free: await cut(), tunedHz: hz(tuned.r, 0.1, 0.5), tunedPan: [rms(tuned.l, 0.1, 0.5), rms(tuned.r, 0.1, 0.5)],
      slide: [hz(slid.mid, 0.1, 0.45), hz(slid.mid, 0.85, 1.4)], muted: rms(slid.mid, 1.6, 1.9), chance: [await chance(), await chance()],
    };
  });
  report(FILE, "steps", r);
  const near = (got: number[], want: number[]) => { expect(got.length, `${got} for ${want}`).toBe(want.length); got.forEach((v, i) => expect(Math.abs(v - want[i]!), `${got} for ${want}`).toBeLessThan(0.001)); };
  near(r.roll, [0, 1, 2, 3, 4].map((k) => 0.5 + (k * 0.125) / 5));
  near(r.short, [0, 0.75, 1.5, 2, 2.75, 3.5]);
  near(r.passes, [2, 8]);
  expect(r.choked[0]).toBeGreaterThan(-30);
  expect(r.choked[1]).toBeLessThan(-80); // 10 ms after the hit there is nothing left
  expect(r.free[1]).toBeGreaterThan(-30);
  expect(Math.abs(r.tunedHz - 882)).toBeLessThan(2);
  expect(r.tunedPan[1]! - r.tunedPan[0]!).toBeGreaterThan(40);
  expect(Math.abs(r.slide[0]! - 220.5)).toBeLessThan(1);
  expect(Math.abs(r.slide[1]! - 441)).toBeLessThan(2);
  expect(r.muted).toBeLessThan(-80);
  expect(r.chance[0]).toEqual(r.chance[1]);
  expect(r.chance[0]!.length).toBeGreaterThan(6);
  expect(r.chance[0]!.length).toBeLessThan(26);
});

test("solo runs through buses and returns, a muted fader stays silent, the tempo moves, the reverb is always there", async ({ page }) => {
  await lab(page);
  const r = await page.evaluate(async () => {
    const { song, sampler, strip, track, clip, step, note, render, rms, onsets, hz, withAudio } = (window as any).__eng;
    const verb = [{ id: "v", type: "reverb", enabled: true, params: { decay: 2, wet: 1 } }], send = [{ toChannelId: "verb", levelDb: 0, preFader: false }];
    const mix = (soloed: string | null) => song({
      strips: [strip("low", { outputId: "bus", sends: send, soloed: soloed === "low" }), strip("high", { outputId: "bus" }), strip("bus", { kind: "bus", soloed: soloed === "bus" }), strip("verb", { kind: "bus", effects: verb, soloed: soloed === "verb" })],
      channels: [sampler("a", "tone", { loop: true }, { mixerChannelId: "low" }), sampler("b", "tone", { loop: true }, { mixerChannelId: "high" }), sampler("d", "tone", { loop: true })],
      notes: { a: [note(57, 0, 192)], b: [note(81, 0, 192)], d: [note(45, 0, 192)] },
    });
    const part = async (p: any, opts: object = {}) => { const x = await render(p, opts); return { hz: hz(x.mid, 0.3, 0.9), during: rms(x.mid, 0.3, 0.9), after: rms(x.mid, 1.1, 1.4) }; };
    const auto = (target: object, points: [number, number][], muted: boolean) => { const p = withAudio(song({ strips: [strip("s", { muted })] }), "tone", "s", 2); p.tracks.push(track("m", "automation")); p.clips.push(clip("m", "automation", 0, 384, { automationTarget: target, automationPoints: points.map(([tick, value]) => ({ tick, value, curve: 0 })) })); return p; };
    const slow = song({ channels: [sampler("c", "click")], steps: { c: [step(0)] }, bars: 3 });
    const norm = (bpm: number) => (bpm - 20) / 380;
    slow.tracks.push(track("m", "automation"));
    slow.clips.push(clip("m", "automation", 0, 1152, { automationTarget: { kind: "bpm" }, automationPoints: [[0, 120], [383, 120], [384, 60], [1152, 60]].map(([tick, bpm]) => ({ tick, value: norm(bpm!), curve: 0 })) }));
    const slowed = await render(slow, { tailSec: 1 }), region = await render(slow, { fromTick: 384, toTick: 1152, tailSec: 0.5 });
    const wet = song({ strips: [strip("s", { effects: verb })], channels: [sampler("c", "click", {}, { mixerChannelId: "s" })], steps: { c: [step(0)] } });
    const tails: number[] = [];
    let same = true, first: Float32Array | null = null;
    for (let i = 0; i < 5; i++) { const x = await render(wet); tails.push(rms(x.l, 0.2, 0.4)); if (first) same &&= x.l.every((v: number, k: number) => v === first![k]); first ??= x.l; }
    return {
      all: await part(mix(null)), low: await part(mix("low")), bus: await part(mix("bus")), verb: await part(mix("verb")), only: await part(mix(null), { onlyMixerChannelIds: ["low"] }),
      fader: rms((await render(auto({ kind: "mixer-volume", mixerChannelId: "s" }, [[0, 0.5], [384, 0.9]], true))).l),
      slowSec: slowed.sec, slowHits: onsets(slowed.mid), regionSec: region.sec, regionHits: onsets(region.mid), tails, same,
    };
  });
  report(FILE, "mix", r);
  expect(Math.abs(r.low.hz - 220.5)).toBeLessThan(3); // only the soloed part, without the others or the one wired straight to the master
  expect(r.low.during).toBeGreaterThan(-40);
  expect(r.low.after).toBeGreaterThan(-60); // with its reverb
  expect(r.bus.during).toBeGreaterThan(-40);
  expect(r.bus.after).toBeLessThan(-80); // the bus, not the reverb beside it
  expect(r.verb.after).toBeGreaterThan(-60);
  expect(Math.abs(r.only.during - r.low.during)).toBeLessThan(0.1);
  expect(r.fader).toBeLessThan(-150);
  expect(Math.abs(r.slowSec - (2 + 8 + 1))).toBeLessThan(0.02);
  [0, 2, 6].forEach((t, i) => expect(Math.abs(r.slowHits[i]! - t), `${r.slowHits}`).toBeLessThan(0.01));
  expect(Math.abs(r.regionSec - 8.5)).toBeLessThan(0.02);
  [0, 4].forEach((t, i) => expect(Math.abs(r.regionHits[i]! - t), `${r.regionHits}`).toBeLessThan(0.002));
  for (const t of r.tails) expect(t).toBeGreaterThan(-70);
  expect(r.same).toBe(true);
});

test("live: loops count their passes, clips pick up in time, and stop means stop", async ({ page }) => {
  await lab(page);
  const r = await page.evaluate(async () => {
    const E = (window as any).__eng, { pf, song, sampler, step, note, strip, clip, track, live, wait, withAudio } = E, eng = pf.engine;
    const update = (fn: (p: any) => any) => pf.useStudio.getState().update(fn, { undoable: false });
    const out: any = {};
    const starting = [eng.init(), eng.init(), eng.init()];
    out.oneInit = starting[0] === starting[1] && starting[1] === starting[2]; // three calls, one engine
    await starting[0];
    pf.Tone.getContext().lookAhead = 0.25; // the "Safest" setting: a slow test machine must not be what is measured
    // pattern mode: a tone only every second time round (bars of 1 s), cut by the closed hat halfway
    const p1 = song({ channels: [sampler("open", "tone", {}, { chokeGroup: 1 }), sampler("shut", "click", {}, { chokeGroup: 1 })], steps: { open: [step(0, { every: [2, 2] })], shut: [step(8)] } });
    p1.bpm = 240;
    await live.open(p1, "pattern");
    await eng.play(0);
    // listen all the time and go by the audio clock, so a stalled test machine can't put a reading in the wrong place
    out.loud = { right: 0, wrong: 0 }; out.quiet = { right: 0, wrong: 0 }; out.maxTick = 0; out.wrongAt = [];
    for (let sec = 0; sec < 8; ) {
      await wait(15);
      sec = eng.audioTime - eng.startedAt.time;
      out.maxTick = Math.max(out.maxTick, eng.positionTicks);
      const level = live.level(0.01), at = sec - 0.005, half = (at % 1) * 2;
      if (at < 0.1 || half % 1 < 0.12 || half % 1 > 0.9) continue; // too near a change
      const due = Math.floor(at) % 2 === 1 && half < 1, ok = due ? level > -30 : level < -60;
      out[due ? "loud" : "quiet"][ok ? "right" : "wrong"]++;
      if (!ok) out.wrongAt.push(+at.toFixed(2));
    }
    out.passes = eng.loopPass;
    eng.stop();
    // song mode, from the middle of a clip: its click at 1 s must come one step before the drum hit written there
    const p2 = withAudio(song({ channels: [sampler("c", "down", {}, { volumeDb: -3 })], steps: { c: [step(9)] } }), "late", null, 3);
    await live.open(p2);
    await eng.play(96);
    await live.until(96 * 2 + 110);
    { const x = live.heard(); let up = 0, down = 0; x.forEach((v: number, i: number) => { if (v > x[up]!) up = i; if (v < x[down]!) down = i; }); out.gapMs = +(((down - up) / live.rate()) * 1000).toFixed(2); out.peaks = [x[up], x[down]]; }
    eng.stop();
    // a held note: past the loop's end, a seek and a stop
    const p3 = song({ strips: [strip("s")], channels: [sampler("c", "tone", { loop: true }, { mixerChannelId: "s" })], notes: { c: [note(69, 288, 384)] }, pattern: { lengthSteps: 32 }, bars: 2 });
    p3.loop = { enabled: true, startTick: 0, endTick: 384 };
    await live.open(p3);
    await eng.play(192);
    const began = eng.startedAt.time; // the note sounds from half a second in, the loop ends at one second
    out.held = await live.between(began + 0.7, began + 0.85);
    out.pastLoop = await live.between(began + 1.1, began + 1.3);
    eng.seek(280); out.again = await live.sounding(); eng.seek(0); await wait(250); out.afterSeek = live.level();
    eng.seek(280); await live.sounding(); eng.stop(); await wait(250); out.afterStop = live.level();
    // muted: the fader moves, the silence stays
    update((p) => ({ ...p, loop: { ...p.loop, enabled: false }, mixer: { channels: p.mixer.channels.map((c: any) => (c.id === "s" ? { ...c, muted: true } : c)) } }));
    await eng.play(280);
    update((p) => ({ ...p, mixer: { channels: p.mixer.channels.map((c: any) => (c.id === "s" ? { ...c, volumeDb: 3 } : c)) } }));
    await live.until(400); out.mutedFader = live.level(); out.rebuilds = eng.rebuildCount;
    eng.stop();
    // automation: an edit keeps the tempo that is playing; stop puts controls where the mixer has them now
    const p4 = withAudio(song({ strips: [strip("s", { volumeDb: -6 })] }), "tone", "s", 4);
    p4.tracks.push(track("m", "automation"), track("v", "automation"));
    p4.clips.push(clip("m", "automation", 0, 768, { automationTarget: { kind: "bpm" }, automationPoints: [{ tick: 0, value: (90 - 20) / 380, curve: 0 }] }), clip("v", "automation", 0, 768, { automationTarget: { kind: "mixer-volume", mixerChannelId: "s" }, automationPoints: [{ tick: 0, value: 0.2, curve: 0 }] }));
    await live.open(p4);
    await eng.play(0);
    await wait(200);
    update((p) => ({ ...p, mixer: { channels: p.mixer.channels.map((c: any) => (c.id === "s" ? { ...c, volumeDb: -10 } : c)) } }));
    await wait(200); out.tempoWhilePlaying = pf.Tone.getTransport().bpm.value;
    eng.stop(); await wait(200);
    out.tempoStopped = pf.Tone.getTransport().bpm.value;
    out.volumeStopped = +eng.graph.mixer.get("s").volume.volume.value.toFixed(1);
    return out;
  });
  report(FILE, "live", r);
  expect(r.oneInit).toBe(true);
  for (const part of [r.loud, r.quiet]) { expect(part.right, JSON.stringify(r)).toBeGreaterThan(4); expect(part.wrong, JSON.stringify(r)).toBeLessThan(part.right * 0.15); }
  expect(r.passes).toBeGreaterThanOrEqual(7);
  expect(r.maxTick).toBeLessThan(384);
  expect(Math.abs(r.gapMs - 126), JSON.stringify(r.peaks)).toBeLessThan(1); // a step is 125 ms, and the sampler takes 1 ms to open
  expect(r.held).toBeGreaterThan(-30);
  expect(r.pastLoop).toBeLessThan(-70);
  expect(r.again).toBeGreaterThan(-30);
  expect(r.afterSeek).toBeLessThan(-70);
  expect(r.afterStop).toBeLessThan(-70);
  expect(r.mutedFader).toBeLessThan(-100);
  expect(Math.abs(r.tempoWhilePlaying - 90)).toBeLessThan(0.1);
  expect(r.tempoStopped).toBe(120);
  expect(r.volumeStopped).toBe(-10);
});

test("a pattern started on a track comes in on the next bar, another takes its place, and it stops on the bar", async ({ page }) => {
  await lab(page);
  const r = await page.evaluate(async () => {
    const { pf, song, sampler, note, track, live, wait } = (window as any).__eng, eng = pf.engine;
    const p = song({ channels: [sampler("low", "tone", { loop: true }), sampler("high", "tone", { loop: true })] });
    p.bpm = 240; // a bar is a second
    p.patterns = [{ ...p.patterns[0], id: "a", notes: { low: [note(57, 0, 384)] } }, { ...p.patterns[0], id: "b", notes: { high: [note(81, 0, 384)] } }];
    p.tracks = [track("t", "pattern")];
    p.clips = [];
    await live.open(p, "song");
    pf.Tone.getContext().lookAhead = 0.25;
    // what is heard, placed by the audio clock (384 ticks a second here), so a stalled test machine can't blur it
    const hz = () => { const x = live.heard().slice(-2048); let n = 0; for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) n++; return Math.round((n * live.rate()) / 2048); };
    const heard: [number, number][] = [], listen = async (until: number) => {
      for (;;) { const at = (eng.audioTime - eng.startedAt.time) * 384; if (at > until) return; heard.push([Math.round(at), hz()]); await wait(15); }
    };
    const out: any = { first: await eng.launchPattern("t", "a"), heard };
    await listen(300);
    out.second = await eng.launchPattern("t", "b");
    await listen(384 * 6 + 200); // well past the stretch planned at the start
    out.stopAt = eng.haltTrack("t");
    await listen(out.stopAt + 600);
    out.playing = eng.playing;
    eng.stop(); await wait(50);
    out.launched = eng.launched.length;
    return out;
  });
  const during = (from: number, to: number) => r.heard.filter(([at]: [number, number]) => at > from + 24 && at < to - 4).map((x: [number, number]) => x[1]);
  const parts = { a: during(0, r.second), b: during(r.second, r.stopAt), after: during(r.stopAt, Infinity) };
  report(FILE, "set", { ...r, heard: undefined, ...parts });
  expect(r).toMatchObject({ first: 0, playing: true, launched: 0 });
  expect([r.second % 384, r.stopAt % 384]).toEqual([0, 0]);
  for (const [got, want] of [[parts.a, 220], [parts.b, 882], [parts.after, 0]] as [number[], number][]) {
    expect(got.length).toBeGreaterThan(1);
    expect(got.every((v) => Math.abs(v - want) < 30), `${want}: ${got}`).toBe(true);
  }
});

test("a render has the finished copy of every stretched clip, however many versions of one sample the song uses", async ({ page }) => {
  await lab(page);
  const worst = await page.evaluate(async () => {
    const { song, track, clip, render, db } = (window as any).__eng;
    const at = (list: number[]) => { const p = song({}); p.tracks = [track("a", "audio")]; p.clips = list.map((i) => clip("a", "audio", i * 192, 192, { assetId: "tone", pitchSemitones: i + 1, keepLength: true })); return p; };
    const all = await render(at([0, 1, 2, 3, 4, 5]), { toTick: 1152 });
    let worst = 0;
    for (const i of [0, 1, 5]) { const one = await render(at([i]), { toTick: 1152 }); for (let k = (i + 0.02) * 44100; k < (i + 0.98) * 44100; k++) worst = Math.max(worst, Math.abs(all.l[Math.floor(k)] - one.l[Math.floor(k)])); }
    return db(worst);
  });
  report(FILE, "stretched", worst);
  expect(worst).toBeLessThan(-60);
});
