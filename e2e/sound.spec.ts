/**
 * Audio regression: every template, instrument preset and effect is rendered by the app's own offline
 * renderer in a real browser, and the samples are measured. Numbers land in e2e-results/sound-metrics.json.
 */
import { test, expect, type Page } from "@playwright/test";
import { planStems } from "../src/audio/stems";
import { openStudio, report, unknownOffenders } from "./helpers";

/** App bugs these tests found and that are still open, as "area/id" -> the bug. They are printed on every
 *  run; whoever fixes one removes its line, and from then on it is enforced. */
const NOISE = "the synth's noise source starts with the instrument and never stops, so it hisses even with no note playing (src/engine/instruments.ts, noise.start())";
const PLUCK = "soft picks excite the string for less than one 128-sample audio block on high notes, so it barely sounds or not at all (src/engine/instruments.ts, attackNoise)";
export const KNOWN_ISSUES: Record<string, string> = {
  // "subtractive" engine with noise > 0
  "tail/sfx": NOISE, "tail/sfx-riser-synth": NOISE, "tail/flute-air": NOISE,
  // "pad" engine with texture > 0 (cinematic and shimmer sit right at the limit, so they come and go)
  "tail/choir-ahh": NOISE, "tail/pad-ambient": NOISE, "tail/sfx-underwater": NOISE, "tail/pad-dark-drone": NOISE,
  "tail/pad-vapor": NOISE, "tail/pad-choir": NOISE, "tail/pad-cinematic": NOISE, "tail/pad-shimmer": NOISE,
  // "string" engine: the harp is fully silent from A4 up; the nylon guitar's level changes from note to note
  "plays/harp-plucked": PLUCK, "plays/nylon-guitar": PLUCK,
};

const FILE = "sound-metrics.json";
const note = (area: string, offenders: string[]) => unknownOffenders(area, offenders, KNOWN_ISSUES);
const dead = (r: { finite: boolean }) => (r.finite ? "" : "NaN/Infinity in the output");

/** window.__snd: project builders and measurements. Runs in the page, so it must be self-contained. */
function installLab(): void {
  const pf = (window as any).__pulseforge;
  const RATE = 44100;
  const db = (x: number) => (x > 1e-9 ? 20 * Math.log10(x) : -180);
  const blank = () => pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create(); // 120 BPM: 192 ticks = 1 s
  const track = (id: string, kind: string, mixerChannelId: string | null = null) => ({ id, name: id, color: "#888888", kind, height: 56, muted: false, soloed: false, mixerChannelId, groupId: null, armed: false, inputDeviceId: null });
  const clip = (trackId: string, kind: string, startTick: number, lengthTicks: number, extra: object) => ({ id: `c-${trackId}-${startTick}`, trackId, kind, startTick, lengthTicks, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [], ...extra });
  const mix = (id: string, extra: object = {}) => ({ id, name: id, color: "#888888", kind: "track", volumeDb: 0, pan: 0, muted: false, soloed: false, effects: [], sends: [], outputId: null, sidechainFromId: null, sidechainDepth: 0.85, sidechainRelease: 0.12, ...extra });

  const rms = (chs: Float32Array[], fromSec: number, toSec: number) => {
    let sum = 0, n = 0;
    for (const c of chs) for (let i = Math.max(0, Math.floor(fromSec * RATE)); i < Math.min(c.length, toSec * RATE); i++) { sum += c[i]! ** 2; n++; }
    return db(Math.sqrt(sum / Math.max(1, n)));
  };
  const basics = (chs: Float32Array[]) => {
    let peak = 0, finite = true;
    for (const c of chs) for (let i = 0; i < c.length; i++) { const a = Math.abs(c[i]!); if (!Number.isFinite(a)) finite = false; else if (a > peak) peak = a; }
    return { finite, peak, peakDb: db(peak) };
  };
  /** YIN on one 2048-sample frame: frequency, and how periodic it is (0 = perfectly) */
  const yin = (x: Float32Array, at: number) => {
    const W = 2048, MAX = 1000, d = new Float64Array(MAX + 1);
    for (let lag = 1; lag <= MAX; lag++) { let s = 0; for (let i = 0; i < W; i++) { const e = x[at + i]! - x[at + i + lag]!; s += e * e; } d[lag] = s; }
    let run = 0;
    for (let lag = 1; lag <= MAX; lag++) { run += d[lag]!; d[lag] = run > 0 ? (d[lag]! * lag) / run : 1; }
    for (let lag = 20; lag < MAX; lag++) {
      if (d[lag]! > 0.1) continue;
      while (lag + 1 < MAX && d[lag + 1]! < d[lag]!) lag++;
      const a = d[lag - 1]!, b = d[lag]!, c = d[lag + 1]!;
      return { hz: RATE / (lag + (a - c) / (2 * (a - 2 * b + c) || 1)), dirt: b };
    }
    return null;
  };
  const centroid = (x: Float32Array, at: number) => {
    const N = 4096, re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0, j = 0; i < N; i++) {
      re[j] = (x[at + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
      let m = N >> 1; while (m >= 1 && j & m) { j ^= m; m >>= 1; } j |= m;
    }
    for (let len = 2; len <= N; len <<= 1) for (let i = 0; i < N; i += len) for (let k = 0; k < len / 2; k++) {
      const w = (-2 * Math.PI * k) / len, c = Math.cos(w), s = Math.sin(w), p = i + k, q = p + len / 2;
      const tr = re[q]! * c - im[q]! * s, ti = re[q]! * s + im[q]! * c;
      re[q] = re[p]! - tr; im[q] = im[p]! - ti; re[p] = re[p]! + tr; im[p] = im[p]! + ti;
    }
    let top = 0, sum = 0;
    for (let k = 1; k < N / 2; k++) { const m = Math.hypot(re[k]!, im[k]!); top += m * ((k * RATE) / N); sum += m; }
    return sum ? Math.round(top / sum) : 0;
  };
  const render = (project: any, opts: object = {}, resolve: (id: string) => AudioBuffer | null = () => null) => pf.renderProject(project, resolve, { sampleRate: RATE, ...opts }, "lab");

  const NOTE_SEC = 1.5;
  /** one A4 for 1.5 s, then a tail long enough for the preset's own release and any echo */
  const playPreset = async (preset: any) => {
    const p = blank();
    p.channels = [{ id: "ch", name: "x", color: "#888888", instrument: { type: "synth", synthId: preset.engineId, presetId: preset.id, params: preset.params }, volumeDb: 0, pan: 0, muted: false, soloed: false, mixerChannelId: null }];
    p.patterns = [{ id: "pat", name: "x", color: "#888888", lengthSteps: 16, swing: 0, steps: {}, notes: { ch: [{ id: "n", pitch: 69, startTick: 0, lengthTicks: NOTE_SEC * 192, velocity: 0.8, pan: 0, probability: 1 }] } }];
    p.tracks = [track("t", "pattern")];
    p.clips = [clip("t", "pattern", 0, 384, { patternId: "pat" })];
    const started = performance.now();
    const out = await render(p, { tailSec: 5 + 2 * (preset.params.release ?? 1) });
    const [l, r] = out.channelData as [Float32Array, Float32Array];
    const mono = l.map((v, i) => (v + r[i]!) / 2);
    const heard: number[] = [];
    for (let t = 0.1; t < NOTE_SEC - 0.1; t += 0.1) {
      if (rms([mono], t, t + 0.05) < -55) continue;
      const f = yin(mono, Math.floor(t * RATE));
      if (f) heard.push(1200 * Math.log2(f.hz / 440));
    }
    heard.sort((a, b) => a - b);
    const cents = heard.length >= 3 ? heard[heard.length >> 1]! : null;
    const octaves = cents === null ? 0 : Math.round(cents / 1200);
    const b = basics(out.channelData);
    return {
      id: preset.id, category: preset.category, engine: preset.engineId, finite: b.finite, peakDb: +b.peakDb.toFixed(1),
      rmsDb: +rms(out.channelData, 0, NOTE_SEC).toFixed(1), tailDb: +rms(out.channelData, out.durationSec - 0.5, out.durationSec).toFixed(1),
      centroid: centroid(mono, Math.floor(0.3 * RATE)), cents: cents === null ? null : Math.round(cents - octaves * 1200), octaves,
      tookMs: Math.round(performance.now() - started),
    };
  };

  /** 1 s of loud chord + clicks through one effect at its default settings (null = dry), 3 s in all */
  const playEffect = async (type: string | null) => {
    const signal = new AudioBuffer({ length: RATE, numberOfChannels: 2, sampleRate: RATE });
    for (let c = 0; c < 2; c++) {
      const x = signal.getChannelData(c);
      for (let i = 0; i < RATE; i++) {
        const t = i / RATE, hit = (i % 11025) / 11025;
        for (const hz of [110, 277.2, 659.3, 2637]) x[i]! += 0.09 * Math.sin(2 * Math.PI * hz * t + c);
        x[i]! += 0.3 * Math.sin(i * i * 12.9898 + c) * Math.exp(-hit * 40); // noisy click four times a second
      }
    }
    const p = blank();
    const params = type ? Object.fromEntries(pf.EFFECT_DEFS[type].params.map((d: any) => [d.key, d.default])) : {};
    p.mixer.channels.push(mix("fx", { effects: type ? [{ id: "fx1", type, enabled: true, params }] : [] }));
    p.assets = [{ id: "sig", name: "sig", durationSec: 1, sampleRate: RATE, channels: 2, source: "import", blobKey: "sig", originalBlobKey: null, licenseNote: "", tags: [], favorite: false, bpmEstimate: null, keyEstimate: null, aiMeta: null }];
    p.tracks = [track("t", "audio", "fx")];
    p.clips = [clip("t", "audio", 0, 192, { assetId: "sig" })];
    const out = await render(p, { tailSec: 2 }, () => signal);
    return { chs: out.channelData as Float32Array[], ...basics(out.channelData), rmsDb: +rms(out.channelData, 0, 1).toFixed(1), afterDb: +rms(out.channelData, 1.1, 1.4).toFixed(1) };
  };
  (window as any).__snd = { RATE, db, rms, basics, centroid, render, playPreset, playEffect, blank, track, clip };
}

async function lab(page: Page): Promise<string[]> {
  const warnings: string[] = [];
  page.on("console", (m) => { if (m.type() === "warning" || m.type() === "error") warnings.push(m.text().slice(0, 200)); });
  await openStudio(page);
  await page.evaluate(installLab);
  return warnings;
}

test("templates: every one makes sound, cleanly and without clipping", async ({ page }) => {
  await lab(page);
  const rows = await page.evaluate(async () => {
    const pf = (window as any).__pulseforge, S = (window as any).__snd;
    const out: any[] = [];
    for (const t of pf.PROJECT_TEMPLATES) {
      const p = t.create();
      const started = performance.now();
      const starter = p.clips.length === 0; // an empty rack by design: play a one-bar beat on its channels
      if (starter && p.channels.length) {
        const pat = p.patterns[0];
        p.channels.forEach((c: any, i: number) => {
          if (c.instrument.type === "synth") pat.notes[c.id] = [{ id: `n${i}`, pitch: 45, startTick: 0, lengthTicks: 288, velocity: 0.8, pan: 0, probability: 1 }];
          else pat.steps[c.id] = [{ index: (i * 4) % 16, velocity: 0.8, probability: 1, micro: 0 }];
        });
        p.clips = [S.clip(p.tracks[0].id, "pattern", 0, 384, { patternId: pat.id })];
      }
      // songs: the two busiest bars (most parts playing at once)
      const busy = (tick: number) => p.clips.filter((c: any) => c.startTick <= tick && c.startTick + c.lengthTicks > tick).length;
      const from = starter ? 0 : [...p.sections].sort((a: any, b: any) => busy(b.startTick) - busy(a.startTick))[0].startTick;
      const r = await S.render(p, starter ? { tailSec: 1 } : { fromTick: from, toTick: from + 2 * 384, tailSec: 1 });
      const b = S.basics(r.channelData);
      out.push({ id: t.id, starter, channels: p.channels.length, fromTick: from, finite: b.finite, peak: +b.peak.toFixed(4), rmsDb: +S.rms(r.channelData, 0, r.durationSec - 1).toFixed(1), tookMs: Math.round(performance.now() - started) });
    }
    return out;
  });
  report(FILE, "templates", rows);
  expect(rows.length).toBeGreaterThan(0);
  const bad = rows.flatMap((r) => {
    if (r.channels === 0) return r.id === "blank" && r.finite && r.peak === 0 ? [] : [`template/${r.id}: has no channels, peak ${r.peak}`]; // "Blank" is the one empty project
    const why = [dead(r), r.rmsDb > -45 ? "" : `silent (${r.rmsDb} dB)`, r.peak <= 1 ? "" : `clips (peak ${r.peak})`].filter(Boolean);
    return why.length ? [`template/${r.id}: ${why.join(", ")}`] : [];
  });
  expect(note("template", bad)).toEqual([]);
});

test("instrument presets: each plays A4 in tune, then falls silent", async ({ page }) => {
  test.setTimeout(480_000);
  const warnings = await lab(page);
  const n = await page.evaluate(() => (window as any).__pulseforge.INSTRUMENT_PRESETS.length);
  const rows: any[] = [];
  for (let i = 0; i < n; i++) rows.push(await page.evaluate((k) => (window as any).__snd.playPreset((window as any).__pulseforge.INSTRUMENT_PRESETS[k]), i));
  report(FILE, "presets", rows);
  console.log(`${n} presets, ${Math.round(rows.reduce((s, r) => s + r.tookMs, 0) / 1000)} s; pitch checked on ${rows.filter((r) => r.cents !== null).length}; other octave: ${rows.filter((r) => r.octaves).map((r) => `${r.id} ${r.octaves}`).join(", ") || "none"}`);
  expect(n).toBeGreaterThan(100);
  expect.soft(note("plays", rows.flatMap((r) => (r.finite && r.rmsDb > -50 ? [] : [`plays/${r.id}: ${dead(r) || `too quiet (${r.rmsDb} dB)`}`])))).toEqual([]);
  expect.soft(note("tail", rows.flatMap((r) => (r.tailDb < -60 ? [] : [`tail/${r.id}: still sounding at ${r.tailDb} dB long after the note (${r.engine})`])))).toEqual([]);
  // sound effects have no pitch to be right about; everything else that reads as a clear pitch must be an A
  expect.soft(note("pitch", rows.flatMap((r) => (r.category === "FX" || r.cents === null || Math.abs(r.cents) <= 30 ? [] : [`pitch/${r.id}: ${r.cents} cents off`])))).toEqual([]);
  // a sampled instrument that failed to load would play a synth stand-in
  expect.soft(warnings.filter((w) => /sampled instrument|sampler/.test(w))).toEqual([]);
});

test("effects: each passes sound at its default settings, and the echoing ones ring on", async ({ page }) => {
  await lab(page);
  const rows = await page.evaluate(async () => {
    const S = (window as any).__snd;
    const dry = await S.playEffect(null);
    const out: any[] = [{ type: "(dry)", finite: dry.finite, peakDb: +dry.peakDb.toFixed(1), rmsDb: dry.rmsDb, afterDb: dry.afterDb, bypassed: true }];
    for (const type of Object.keys((window as any).__pulseforge.EFFECT_DEFS)) {
      const r = await S.playEffect(type);
      const bypassed = r.chs.every((c: Float32Array, k: number) => c.every((v, i) => Math.abs(v - dry.chs[k][i]) < 1e-5));
      out.push({ type, finite: r.finite, peakDb: +r.peakDb.toFixed(1), rmsDb: r.rmsDb, afterDb: r.afterDb, bypassed });
    }
    return out;
  });
  report(FILE, "effects", rows);
  console.log("no change to the sound at defaults:", rows.filter((r) => r.bypassed).map((r) => r.type).join(", "));
  const dry = rows[0]!;
  expect(dry.rmsDb).toBeGreaterThan(-30);
  expect(rows.length).toBeGreaterThan(20);
  const bad = rows.slice(1).flatMap((r) => {
    const why = [dead(r), r.rmsDb > dry.rmsDb - 20 ? "" : `loses the signal (${r.rmsDb} dB from ${dry.rmsDb})`,
      ["reverb", "delay", "pingpong"].includes(r.type) && !(r.afterDb > -60) ? `no tail (${r.afterDb} dB just after the sound)` : ""].filter(Boolean);
    return why.length ? [`effect/${r.type}: ${why.join(", ")}`] : [];
  });
  expect(note("effect", bad)).toEqual([]);
});

for (const id of ["lofi-tape", "phonk-memphis"]) {
  test(`stems of ${id} add up to the mix`, async ({ page }) => {
    await lab(page);
    // the master's limiter reacts to the whole mix, so stems can only add up before it
    const song = await page.evaluate((tpl) => {
      const p = (window as any).__pulseforge.PROJECT_TEMPLATES.find((t: any) => t.id === tpl).create();
      for (const c of p.mixer.channels) if (c.kind === "master") c.effects = [];
      return p;
    }, id);
    const stems = planStems(song).map((s) => ({ name: s.name, project: s.project, sources: [...s.sources] }));
    expect(stems.length).toBeGreaterThan(3);
    const r = await page.evaluate(async ({ song, stems }) => {
      const S = (window as any).__snd;
      const busy = (tick: number) => song.clips.filter((c: any) => c.startTick <= tick && c.startTick + c.lengthTicks > tick).length;
      const from = [...song.sections].sort((a: any, b: any) => busy(b.startTick) - busy(a.startTick))[0]!.startTick;
      const opts = { fromTick: from, toTick: from + 384, tailSec: 0.5 };
      // Reverb impulses and noise start at random places. One render fills Tone's noise buffers with real
      // noise, then the dice are held still so that the mix and every stem get the same reverb.
      await S.render(song, opts);
      const random = Math.random;
      Math.random = () => 0.37;
      try {
        const mix = await S.render(song, opts);
        const rest = mix.channelData.map((c: Float32Array) => c.slice());
        const levels: Record<string, number> = {};
        for (const s of stems) {
          const out = await S.render(s.project, { ...opts, onlySources: new Set(s.sources) });
          levels[s.name] = +S.rms(out.channelData, 0, 9).toFixed(1);
          out.channelData.forEach((c: Float32Array, k: number) => c.forEach((v, i) => { rest[k][i] -= v; }));
        }
        return { mixDb: +S.rms(mix.channelData, 0, 9).toFixed(1), leftoverDb: +S.rms(rest, 0, 9).toFixed(1), levels, finite: S.basics(rest).finite };
      } finally { Math.random = random; }
    }, { song, stems });
    report(FILE, `stems ${id}`, r);
    expect(r.finite).toBe(true);
    expect(r.mixDb).toBeGreaterThan(-45);
    // Lo-Fi cancels to -130 dB. Phonk's 808 and choir are not sample-exact even between two renders of the same
    // song, which leaves about -40: far below hearing under the mix.
    const gap = r.leftoverDb - r.mixDb;
    expect(note("stems", gap < -35 ? [] : [`stems/${id}: mix minus stems is only ${gap.toFixed(1)} dB below the mix`])).toEqual([]);
  });
}
