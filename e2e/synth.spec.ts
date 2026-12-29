/** Instruments, measured: held notes, live knobs, bend, glides, wobble, the sampler, and the Instrument page. */
import { test, expect, type Page } from "@playwright/test";
import { goTo, openStudio } from "./helpers";

/** window.__syn: render an instrument on its own and measure it */
function installBench(): void {
  const pf = (window as any).__pulseforge, Tone = pf.Tone, RATE = 44100;
  type Script = [number, (inst: any, t: number) => void][];
  const render = async (make: () => any, script: Script, sec: number): Promise<Float32Array> => {
    const buf = await Tone.Offline(async () => {
      await pf.loadForge(); // as the app's own renderer does; without it Forge's stand-in would be measured
      const inst = make();
      inst.connect(Tone.getDestination());
      const tr = Tone.getTransport();
      for (const [t, fn] of script) if (t === 0) fn(inst, 0); else tr.schedule((at: number) => fn(inst, at), t);
      tr.start(0);
    }, sec, 1, RATE);
    return buf.getChannelData(0).slice();
  };
  const db = (x: Float32Array, a: number, b: number) => {
    let s = 0; const i0 = Math.floor(a * RATE), i1 = Math.floor(b * RATE);
    for (let i = i0; i < i1; i++) s += x[i]! ** 2;
    return +(10 * Math.log10(s / (i1 - i0) + 1e-18)).toFixed(1);
  };
  /** pitch at a moment, as a (fractional) MIDI note */
  const pitch = (x: Float32Array, at: number) => {
    const i0 = Math.floor(at * RATE), W = 2048, MAX = 1000, d = new Float64Array(MAX + 1);
    for (let lag = 1; lag <= MAX; lag++) { let s = 0; for (let i = 0; i < W; i++) { const e = x[i0 + i]! - x[i0 + i + lag]!; s += e * e; } d[lag] = s; }
    let run = 0;
    for (let lag = 1; lag <= MAX; lag++) { run += d[lag]!; d[lag] = run > 0 ? (d[lag]! * lag) / run : 1; }
    for (let lag = 20; lag < MAX; lag++) {
      if (d[lag]! > 0.15) continue;
      while (lag + 1 < MAX && d[lag + 1]! < d[lag]!) lag++;
      const a = d[lag - 1]!, b = d[lag]!, c = d[lag + 1]!;
      return +(69 + 12 * Math.log2(RATE / (lag + (a - c) / (2 * (a - 2 * b + c) || 1)) / 440)).toFixed(3);
    }
    return null;
  };
  /** how much of the sound is high: energy of the slope over energy */
  const bright = (x: Float32Array, a: number, b: number) => {
    let s = 0, e = 1e-12;
    for (let i = Math.floor(a * RATE) + 1; i < b * RATE; i++) { s += (x[i]! - x[i - 1]!) ** 2; e += x[i]! ** 2; }
    return Math.sqrt(s / e);
  };
  /** strongest repeating rate (Hz) in how the brightness moves */
  const wobbleHz = (x: Float32Array, a: number, b: number) => {
    const f: number[] = [];
    for (let t = a; t < b; t += 0.02) f.push(Math.log(bright(x, t, t + 0.03)));
    const mean = f.reduce((s, v) => s + v, 0) / f.length;
    let best = 0, top = 0;
    for (let hz = 1; hz <= 12; hz += 0.1) {
      let re = 0, im = 0;
      f.forEach((v, i) => { re += (v - mean) * Math.cos(2 * Math.PI * hz * i * 0.02); im += (v - mean) * Math.sin(2 * Math.PI * hz * i * 0.02); });
      if (Math.hypot(re, im) > top) { top = Math.hypot(re, im); best = hz; }
    }
    return { hz: +best.toFixed(1), depth: +((2 * top) / f.length).toFixed(3) };
  };
  const step = (x: Float32Array, a = 0, b = x.length / RATE) => { let m = 0; for (let i = Math.floor(a * RATE) + 1; i < b * RATE; i++) m = Math.max(m, Math.abs(x[i]! - x[i - 1]!)); return m; };
  const synth = (id: string, params: object = {}) => () => pf.createInstrument(id, params);
  const tone = (sec: number, shape: (t: number, i: number) => number) => { const b = new AudioBuffer({ length: Math.round(sec * RATE), numberOfChannels: 1, sampleRate: RATE }); const x = b.getChannelData(0); for (let i = 0; i < x.length; i++) x[i] = shape(i / RATE, i); return b; };
  const sampler = (buf: AudioBuffer, params: object = {}) => () => new pf.SamplerInstrument(buf, { ...pf.DEFAULT_SAMPLER_PARAMS, rootNote: 69, ...params });
  (window as any).__syn = { RATE, render, db, pitch, bright, wobbleHz, step, synth, tone, sampler, sine: tone(3, (t) => 0.5 * Math.sin(2 * Math.PI * 440 * t)) };
}

async function bench(page: Page): Promise<void> {
  await openStudio(page);
  await page.evaluate(installBench);
}

test("every engine: a held note sounds until let go, then stops; stop is quick and clean", async ({ page }) => {
  await bench(page);
  const rows = await page.evaluate(async () => {
    const S = (window as any).__syn, pf = (window as any).__pulseforge;
    const out: any[] = [];
    // delay and reverb ring on by design: off here
    for (const e of pf.SYNTH_ENGINES.filter((x: any) => !x.id.startsWith("sampled-"))) {
      const p = { release: 0.1, attack: 0.05, reverb: 0, delay: 0, sustain: 0.7, decay: 1 };
      const params = Object.fromEntries(Object.entries(p).filter(([k]) => e.params.some((d: any) => d.key === k)));
      const x = await S.render(S.synth(e.id, params), [[0, (i: any) => i.attack(60, 0, 0.8)], [1, (i: any, t: number) => i.release(60, t)]], 2.5);
      const y = await S.render(S.synth(e.id, params), [[0, (i: any) => { i.attack(60, 0, 0.8); i.triggerAttackRelease(64, 5, 0.1, 0.8); }], [0.5, (i: any, t: number) => i.releaseAll(t)]], 1.2);
      // a voice used a second and third time sounds like the first: nothing of the old note comes back
      const z = await S.render(S.synth(e.id, params), [0, 1, 2].map((s) => [s, (i: any, t: number) => i.triggerAttackRelease(60 - s * 12, 0.4, t, 0.8)] as const), 2.6);
      const one = await S.render(S.synth(e.id, params), [[0, () => {}], [2, (i: any, t: number) => i.triggerAttackRelease(36, 0.4, t, 0.8)]], 2.6);
      out.push({ reuse: +(S.db(z, 2.05, 2.4) - S.db(one, 2.05, 2.4)).toFixed(2), id: e.id, early: S.db(x, 0.1, 0.3), held: S.db(x, 0.8, 0.98), after: S.db(x, 2.3, 2.5), stopped: S.db(y, 0.7, 1), click: S.step(y, 0.49, 0.6) / S.step(y, 0.2, 0.49) });
    }
    return out;
  });
  console.log("held", JSON.stringify(rows));
  expect(rows.length).toBeGreaterThanOrEqual(14);
  for (const r of rows) {
    expect.soft(r.early, `${r.id} speaks`).toBeGreaterThan(-45);
    if (!["pluck", "string", "fm", "piano", "epiano"].includes(r.id)) expect.soft(r.held, `${r.id} still sounding at 1 s`).toBeGreaterThan(-45);
    expect.soft(Math.abs(r.reuse), `${r.id} third note as loud as a first`).toBeLessThan(2.5); // a stacked old note adds 6 dB; a chorus idling before its first note moves it by 1.5
    expect.soft(r.after, `${r.id} silent after release`).toBeLessThan(-70);
    expect.soft(r.stopped, `${r.id} silenced by releaseAll`).toBeLessThan(-60);
    expect.soft(r.click, `${r.id} stops without a click`).toBeLessThan(1.6);
  }
});

/** what has to be on for the other controls to matter */
const HEARD: Record<"built-in" | "forge", Record<string, number>> = {
  "built-in": { perc: 0.6, lfoDepth: 0.5, vibratoDepth: 0.5, rotary: 0.5, drive: 0.3, buzz: 0.3, octave: 0.5, reverb: 0, texture: 0.3, release: 0.3, noise: 0.2, decay: 1.5, click: 0 },
  // Forge: both oscillators with unison and warp, sub and held noise, both filters, every effect, and every source linked to something
  forge: {
    bOn: 1, bTable: 3, aUni: 3, bUni: 3, aRand: 0.2, bRand: 0.2, aWarp: 3, aWarpAmt: 0.3, bWarp: 1, bWarpAmt: 0.3, subLevel: 0.5, noiseLevel: 0.3, noiseType: 3,
    f1Cut: 1500, f1Res: 0.4, f1Env: 2, f2Type: 2, f2Cut: 4000, f2Res: 0.3, f2Env: 1, e1D: 0.1, e1S: 0.6, e2D: 0.1, e2S: 0.3, e3D: 0.1, e3S: 0.6, l2Rate: 6, l3Rate: 8, velCurve: 0.3,
    fxDrive: 1, fxChorus: 1, fxDelay: 1, fxReverb: 1, mac1: 0.5, mac2: 0.5, mac3: 0.5, mac4: 0.5,
    ...Object.fromEntries([[4, 14, 0.3], [5, 1, 0.3], [6, 2, 0.3], [3, 14, 0.6], [12, 14, 0.3], [13, 3, 0.2], [14, 26, 0.3], [15, 23, 0.3], [11, 14, 0.2], [7, 14, 0.2], [8, 14, 0.2], [1, 19, 0.2]]
      .flatMap(([src, dst, amt], i) => [[`m${i + 1}Src`, src], [`m${i + 1}Dst`, dst], [`m${i + 1}Amt`, amt]])),
  },
};
for (const which of ["built-in", "forge"] as const) test(`no dead knobs, ${which}: every control changes the sound while it plays`, async ({ page }) => {
  test.setTimeout(150_000);
  await bench(page);
  const rows = await page.evaluate(async ({ which, on }) => {
    const S = (window as any).__syn, pf = (window as any).__pulseforge;
    const dead: string[] = [], loud: string[] = [];
    let n = 0, moved = 0;
    for (const e of pf.SYNTH_ENGINES.filter((x: any) => !x.id.startsWith("sampled-") && (x.id === "forge") === (which === "forge"))) {
      let was: any = null, wasFor = "";
      for (const d of e.params) {
        if (d.key === "voices") continue; // a limit, not a sound
        const base = Object.fromEntries(e.params.filter((q: any) => q.key in on).map((q: any) => [q.key, on[q.key]]));
        if (d.key === "glide") base.mono = 1;
        if (d.key === "osc") base.reese = 0;
        if (which === "forge" && d.key === "glide") base.mode = 1;
        const from = base[d.key] ?? d.default;
        const wide = d.min > 0 && d.max / d.min >= 40; // heard as ratios, like Hz
        const to = /^[ab]Phase$/.test(d.key) ? 0.5 /* a whole turn is no turn */ : wide ? (from * from > d.min * d.max ? d.min : d.max) : Math.abs(d.max - from) > Math.abs(from - d.min) ? d.max : d.min;
        const play = (set: object | null) => S.render(S.synth(e.id, base), [
          [0, (i: any) => { i.attack(48, 0, 0.8); }],
          [0.15, (i: any, t: number) => { if (set) i.set(set, t); if (d.key === "bendRange") i.bend(24, t); }],
          [0.25, (i: any, t: number) => i.attack(55, t, 0.8)],
          [0.35, (i: any, t: number) => { i.release(48, t); i.release(55, t); }],
          [0.65, (i: any, t: number) => i.triggerAttackRelease(52, 0.2, t, 0.8)],
        ], 0.95);
        const same = JSON.stringify(base) + (d.key === "bendRange"); // that one also bends
        if (same !== wasFor) { was = await play(null); wasFor = same; }
        const now = await play({ [d.key]: to });
        // the 20 ms where it matters most, against the level of the whole
        let part = 0, diff = 0, sum = 0, before = 0;
        for (let i = 0; i < was.length; i++) {
          const q = (was[i] - now[i]) ** 2;
          if (i < 0.14 * S.RATE) before += q;
          part += q; sum += (was[i] ** 2 * 882) / was.length;
          if (i % 882 === 881) { diff = Math.max(diff, part); part = 0; }
        }
        n++;
        if (diff / sum < 1e-3) dead.push(`${e.id}.${d.key} (${(10 * Math.log10(diff / sum + 1e-18)).toFixed(0)} dB)`);
        if (before / sum < 1e-9) moved++;
        if (!now.every((v: number) => Math.abs(v) < 4)) loud.push(`${e.id}.${d.key}`);
      }
    }
    return { n, dead, loud, moved };
  }, { which, on: HEARD[which] });
  console.log("knobs", JSON.stringify(rows));
  expect(rows.n).toBeGreaterThan(which === "forge" ? 145 : 90);
  expect(rows.dead).toEqual([]);
  expect(rows.loud).toEqual([]);
});

test("filter cutoff moves a sounding note; the wobble bass wobbles at its LFO rate, or in tempo", async ({ page }) => {
  await bench(page);
  const r = await page.evaluate(async () => {
    const S = (window as any).__syn, pf = (window as any).__pulseforge;
    const x = await S.render(S.synth("subtractive", { cutoff: 9000 }), [[0, (i: any) => i.attack(45, 0, 0.8)], [0.6, (i: any) => i.set({ cutoff: 200 })]], 1.2);
    const wob = pf.INSTRUMENT_PRESETS.find((p: any) => p.id === "bass-wobble").params;
    const play = async (extra: object) => S.wobbleHz(await S.render(S.synth("subtractive", { ...wob, ...extra }), [[0, (i: any) => i.triggerAttackRelease(33, 3, 0, 0.8)]], 3), 0.8, 2.9);
    return { open: S.bright(x, 0.4, 0.55), shut: S.bright(x, 0.8, 1.1), jump: S.step(x, 0.58, 0.7) / S.step(x, 0.3, 0.58), own: await play({}), fast: await play({ lfoRate: 6 }), sync: await play({ lfoSync: 3 }), none: await play({ lfoDepth: 0 }) };
  });
  console.log("wobble", JSON.stringify(r));
  expect(r.open / r.shut).toBeGreaterThan(3);
  expect(r.jump).toBeLessThan(1.2);
  expect(Math.abs(r.own.hz - 2.5)).toBeLessThanOrEqual(0.3);
  expect(Math.abs(r.fast.hz - 6)).toBeLessThanOrEqual(0.3);
  expect(Math.abs(r.sync.hz - 4)).toBeLessThanOrEqual(0.3); // eighths at 120 BPM
  expect(r.own.depth).toBeGreaterThan(0.3);
  expect(r.none.depth).toBeLessThan(r.own.depth / 5);
});

test("bend, glides, vibrato and mono legato land on pitch in every kind of voice", async ({ page }) => {
  await bench(page);
  const rows = await page.evaluate(async () => {
    const S = (window as any).__syn, pf = (window as any).__pulseforge;
    const makes: Record<string, () => any> = {
      subtractive: S.synth("subtractive", { unison: 1, sustain: 1 }), bass: S.synth("bass", { cutoff: 3000 }), bass808: S.synth("bass808", { drive: 0, decay: 4 }),
      fm: S.synth("fm", { ratio: 1, sustain: 1, modIndex: 4 }), am: S.synth("am", { harmonicity: 1, sustain: 1, chorus: 0 }), string: S.synth("string", { damping: 0 }), sampler: S.sampler(S.sine),
    };
    const out: any[] = [];
    for (const [id, make] of Object.entries(makes)) {
      const bent = await S.render(make, [[0, (i: any) => i.attack(57, 0, 0.8)], [0.4, (i: any, t: number) => i.bend(2, t)], [0.8, (i: any, t: number) => i.bend(0, t)]], 1.2);
      const slid = await S.render(make, [[0, (i: any) => i.triggerAttackRelease(57, 1.1, 0, 0.8, { glides: [{ at: 0.3, dur: 0.2, midi: 64 }, { at: 0.7, dur: 0.05, midi: 62 }] })]], 1.2);
      const vib = await S.render(make, [[0, (i: any) => { i.attack(57, 0, 0.8); i.mod(1, 0); }]], 1);
      const wave = Array.from({ length: 30 }, (_, k) => S.pitch(vib, 0.3 + k * 0.02)).filter((v: any) => v !== null) as number[];
      out.push({ id, plain: S.pitch(bent, 0.2), bent: S.pitch(bent, 0.6), back: S.pitch(bent, 1), before: S.pitch(slid, 0.2), after: S.pitch(slid, 0.55), second: S.pitch(slid, 0.9), sway: Math.max(...wave) - Math.min(...wave) });
    }
    // mono: a second key while the first is down slides over, and going back up returns to the first
    const legato = await S.render(S.synth("bass", { glide: 0.05, cutoff: 3000 }), [[0, (i: any) => i.attack(45, 0, 0.8)], [0.3, (i: any, t: number) => i.attack(57, t, 0.8)], [0.7, (i: any, t: number) => i.release(57, t)], [1.1, (i: any, t: number) => i.release(45, t)]], 1.8);
    const planned = await S.render(S.synth("bass", { glide: 0.05, cutoff: 3000 }), [[0, (i: any) => { i.triggerAttackRelease(45, 1.1, 0, 0.8); i.triggerAttackRelease(57, 0.4, 0.3, 0.8); }]], 1.8);
    const mono = [legato, planned].map((x) => ({ a: S.pitch(x, 0.2), b: S.pitch(x, 0.5), c: S.pitch(x, 0.9), end: S.db(x, 1.5, 1.8) }));
    // the same key struck again while held: two notes, one release, silence
    const again = await S.render(S.synth("subtractive"), [[0, (i: any) => i.attack(60, 0, 0.8)], [0.3, (i: any, t: number) => i.attack(60, t, 0.8)], [0.6, (i: any, t: number) => i.release(60, t)]], 1.6);
    // a stroke at one side
    const pan = await pf.Tone.Offline(() => { const i = pf.createInstrument("subtractive", {}); i.connect(pf.Tone.getDestination()); i.triggerAttackRelease(60, 0.5, 0, 0.8, { pan: 1 }); }, 0.6, 2, 44100);
    return { out, mono, again: S.db(again, 1.4, 1.6), left: S.db(pan.getChannelData(0), 0.1, 0.5), right: S.db(pan.getChannelData(1), 0.1, 0.5) };
  });
  console.log("pitch", JSON.stringify(rows));
  const near = (v: number | null, want: number, cents: number, what: string) => expect.soft(v === null ? 999 : Math.abs(v - want) * 100, `${what}: ${v}, wanted ${want}`).toBeLessThan(cents);
  for (const r of rows.out) {
    near(r.plain, 57, 8, `${r.id} plain`); near(r.bent, 59, 10, `${r.id} bent up 2`); near(r.back, 57, 10, `${r.id} back`);
    near(r.before, 57, 10, `${r.id} before the glide`); near(r.after, 64, 30, `${r.id} after the glide`); near(r.second, 62, 30, `${r.id} after the second glide`);
    expect.soft(r.sway, `${r.id} vibrato`).toBeGreaterThan(0.5);
  }
  for (const m of rows.mono) { near(m.a, 45, 15, "mono first"); near(m.b, 57, 15, "mono second"); near(m.c, 45, 15, "mono back to the held key"); expect.soft(m.end).toBeLessThan(-60); }
  expect(rows.again).toBeLessThan(-60);
  expect(rows.right - rows.left).toBeGreaterThan(40);
});

test("the sampler: clean slice ends, filter envelope, LFO, one-shot, key zones", async ({ page }) => {
  await bench(page);
  const r = await page.evaluate(async () => {
    const S = (window as any).__syn;
    const cut = async (midi: number) => { const x = await S.render(S.sampler(S.sine, { startNorm: 0.1, endNorm: 0.2004 }), [[0, (i: any) => i.triggerAttackRelease(midi, 2, 0, 1)]], 1); return { jump: S.step(x) / S.step(x, 0.02, 0.06), after: S.db(x, 0.7, 1) }; };
    const noise = S.tone(2, (_t: number, i: number) => (((i * 7919) % 2003) / 1001 - 1) * 0.5);
    const env = await S.render(S.sampler(noise, { filterHz: 200, filterEnv: 6, filterAttack: 0.001, filterDecay: 0.4 }), [[0, (i: any) => i.triggerAttackRelease(69, 1.5, 0, 1)]], 1.6);
    const wob = S.wobbleHz(await S.render(S.sampler(S.tone(3, (_t: number, i: number) => ((i % 400) / 200 - 1) * 0.5), { filterHz: 800, lfoRate: 5, lfoFilter: 0.8 }), [[0, (i: any) => i.triggerAttackRelease(69, 2.9, 0, 1)]], 3), 0.4, 2.8);
    const vib = await S.render(S.sampler(S.sine, { lfoRate: 3, lfoPitch: 1 }), [[0, (i: any) => i.attack(69, 0, 1)]], 1);
    const sway = Array.from({ length: 40 }, (_, k) => S.pitch(vib, 0.1 + k * 0.02)).filter((v: any) => v !== null) as number[];
    const shot = async (oneShot: boolean) => S.db(await S.render(S.sampler(S.sine, { oneShot }), [[0, (i: any) => i.triggerAttackRelease(69, 0.2, 0, 1)]], 3.3), 1, 2);
    const looped = await S.render(S.sampler(S.tone(0.5, (t: number) => 0.5 * Math.sin(2 * Math.PI * 440 * t)), { loop: true, release: 0.05 }), [[0, (i: any) => i.attack(69, 0, 1)], [2, (i: any, t: number) => i.release(69, t)]], 2.5);
    return { cuts: [await cut(69), await cut(81), await cut(57)], env: [S.bright(env, 0.01, 0.06), S.bright(env, 1, 1.4)], wob, sway: [Math.min(...sway), Math.max(...sway)], hold: await shot(false), shot: await shot(true), loop: S.db(looped, 1.5, 1.95), loopEnd: S.db(looped, 2.2, 2.5) };
  });
  console.log("sampler", JSON.stringify(r));
  for (const c of r.cuts) { expect(c.jump).toBeLessThan(1.15); expect(c.after).toBeLessThan(-90); }
  expect(r.env[0]! / r.env[1]!).toBeGreaterThan(3);
  expect(Math.abs(r.wob.hz - 5)).toBeLessThanOrEqual(0.3);
  expect(r.sway[1]! - r.sway[0]!).toBeGreaterThan(1.4);
  expect(r.hold).toBeLessThan(-90);
  expect(r.shot).toBeGreaterThan(-20);
  expect(r.loop).toBeGreaterThan(-20);
  expect(r.loopEnd).toBeLessThan(-80);

  // two recordings in one instrument, through the app's own renderer
  const zones = await page.evaluate(async () => {
    const S = (window as any).__syn, pf = (window as any).__pulseforge;
    const p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create();
    const bufs: Record<string, AudioBuffer> = { lo: S.sine, hi: S.tone(2, (t: number) => 0.4 * Math.sign(Math.sin(2 * Math.PI * 880 * t))) };
    const params = { ...pf.DEFAULT_SAMPLER_PARAMS, rootNote: 69, zones: [{ assetId: "hi", root: 81, lo: 76, hi: 127 }] };
    p.channels = [{ id: "ch", name: "x", color: "#888888", instrument: { type: "sampler", assetId: "lo", params }, volumeDb: 0, pan: 0, muted: false, soloed: false, mixerChannelId: null }];
    p.patterns = [{ id: "pat", name: "x", color: "#888888", lengthSteps: 16, swing: 0, steps: {}, notes: { ch: [{ id: "a", pitch: 69, startTick: 0, lengthTicks: 96, velocity: 0.8, pan: 0, probability: 1 }, { id: "b", pitch: 81, startTick: 192, lengthTicks: 96, velocity: 0.8, pan: 0, probability: 1 }] } }];
    p.tracks = [{ id: "t", name: "t", color: "#888888", kind: "pattern", height: 56, muted: false, soloed: false, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null }];
    p.clips = [{ id: "c", trackId: "t", kind: "pattern", patternId: "pat", startTick: 0, lengthTicks: 384, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [] }];
    const out = await pf.renderProject(p, (id: string) => bufs[id] ?? null, { sampleRate: 44100 }, "zones");
    const x = out.channelData[0];
    return { a: S.pitch(x, 0.2), b: S.pitch(x, 1.2), brightA: S.bright(x, 0.1, 0.4), brightB: S.bright(x, 1.1, 1.4) };
  });
  console.log("zones", JSON.stringify(zones));
  expect(Math.abs(zones.a! - 69)).toBeLessThan(0.1);
  expect(Math.abs(zones.b! - 81)).toBeLessThan(0.1);
  expect(zones.brightB).toBeGreaterThan(zones.brightA * 3); // a square wave, so the second recording and not the first sped up
});

test("Instrument page: knobs act on the playing sound with no rebuild, the envelope drags, keys hold and slide", async ({ page }) => {
  await openStudio(page);
  await page.evaluate(() => {
    const s = (window as any).__pulseforge.useStudio.getState();
    s.dispatch({ type: "createChannel", name: "Wob", instrument: { type: "synth", synthId: "subtractive", presetId: "bass-wobble", params: { attack: 0.1 } } });
    const id = (window as any).__pulseforge.useStudio.getState().project.channels.at(-1).id;
    s.select({ channelId: id });
  });
  await goTo(page, "Instrument");
  const state = () => page.evaluate(() => {
    const pf = (window as any).__pulseforge, st = pf.useStudio.getState();
    return { params: st.project.channels.at(-1).instrument.params, rebuilds: pf.engine.rebuildCount };
  });
  for (const g of ["Oscillator", "Filter", "Envelope", "LFO", "Voice"]) await expect(page.locator(`.snd-group[aria-label="${g}"]`)).toBeVisible();
  await page.evaluate(() => (window as any).__pulseforge.engine.play());
  await page.waitForFunction(() => (window as any).__pulseforge.engine.playing);
  const before = await state();
  await page.getByRole("slider", { name: "Filter Cutoff", exact: true }).press("Home");
  await page.waitForTimeout(150);
  const after = await state();
  expect(after.params.cutoff).toBe(80);
  expect(after.rebuilds).toBe(before.rebuilds);
  await page.locator(".snd-group .knob-row", { hasText: "Filter Cutoff" }).locator("label").dblclick();
  expect((await state()).params.cutoff).toBe(4000);
  await page.evaluate(() => (window as any).__pulseforge.engine.stop());

  // held by hand on the real output, not in a render
  const byHand = (what: "attack" | "release") => page.evaluate((w) => {
    const pf = (window as any).__pulseforge, id = pf.useStudio.getState().selection.channelId;
    pf.engine.graph.instruments.get(id)[w](45, pf.Tone.now(), 0.8);
  }, what);
  const level = () => page.evaluate(() => (window as any).__pulseforge.engine.status().masterRmsDb);
  for (let again = 0; again < 2; again++) {
    await byHand("attack");
    await page.waitForTimeout(500);
    expect(await level()).toBeGreaterThan(-40);
    await byHand("release");
    await expect.poll(level, { timeout: 5000 }).toBeLessThan(-70);
  }

  const box = (await page.locator('.env-dot[data-dot="decay"]').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 5, box.y + box.height / 2 + 400, { steps: 3 });
  await page.mouse.up();
  expect((await state()).params.sustain).toBe(0);

  await page.evaluate(() => {
    const e = (window as any).__pulseforge.engine, log: string[] = ((window as any).__log = []);
    e.noteOn = (_c: string, m: number) => { log.push(`on ${m}`); return 0; };
    e.noteOff = (_c: string, m: number) => { log.push(`off ${m}`); };
  });
  const at = async (m: number) => { const b = (await page.locator(`.hold-keys [data-midi="${m}"]`).boundingBox())!; return [b.x + b.width / 2, b.y + b.height * 0.85] as const; };
  await page.locator(".hold-keys").scrollIntoViewIfNeeded();
  await page.mouse.move(...(await at(48)));
  await page.mouse.down();
  await page.mouse.move(...(await at(50)), { steps: 4 });
  await page.mouse.up();
  await page.locator('.hold-keys [data-midi="49"]').press("Enter");
  expect(await page.evaluate(() => (window as any).__log)).toEqual(["on 48", "off 48", "on 50", "off 50", "on 49", "off 49"]);

  for (const width of [1024, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const poke = await page.evaluate(() => [...document.querySelectorAll(".snd-group, .hold-keys")].flatMap((c) => {
      const box = c.getBoundingClientRect();
      return [...c.querySelectorAll(":not(option)")].filter((e) => { const r = e.getBoundingClientRect(); return r.right > box.right + 1 || r.left < box.left - 1; }).map((e) => `${e.tagName}.${e.getAttribute("class")}`);
    }));
    expect(poke, `${width}px`).toEqual([]);
  }
});
