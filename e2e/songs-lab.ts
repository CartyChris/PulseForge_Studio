/** window.__songs: renders a song's busiest bars and measures the mix and every part in it. Runs in the page, so it is self-contained. */
export interface SongReport {
  id: string; bars: number;
  /** full mix through the master */
  lufs: number; truePeak: number; finite: boolean; widthDb: number; lowSideDb: number; tailDb: number; limitDb: number;
  /** share of the energy, dB: under 60 Hz, 60-120, 120-500, 500-2k, 2k-6k, over 6k */
  bands: number[];
  /** short-term loudness of each part on its own, before the master */
  parts: Record<string, number>;
  /** bass against kick between 40 and 120 Hz in the 80 ms after each kick, dB */
  mask: number | null;
  ms: number;
}

export function installSongsLab(): void {
  const pf = (window as any).__pulseforge;
  const db = (x: number) => (x > 1e-12 ? 10 * Math.log10(x) : -120), r1 = (x: number) => Math.round(x * 10) / 10;
  const fft = (re: Float64Array, im: Float64Array) => {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; [im[i], im[j]] = [im[j]!, im[i]!]; } }
    for (let len = 2; len <= n; len <<= 1) for (let k = 0; k < len / 2; k++) {
      const c = Math.cos((-2 * Math.PI * k) / len), s = Math.sin((-2 * Math.PI * k) / len);
      for (let i = k; i < n; i += len) { const q = i + len / 2, tr = re[q]! * c - im[q]! * s, ti = re[q]! * s + im[q]! * c; re[q] = re[i]! - tr; im[q] = im[i]! - ti; re[i] = re[i]! + tr; im[i] = im[i]! + ti; }
    }
  };
  /** energy per band of the frames starting at `at` (mid in re, side in im: the two come apart by symmetry) */
  const spectrum = (l: Float32Array, r: Float32Array, rate: number, edges: number[], starts: number[], N = 4096) => {
    const mid = new Array(edges.length + 1).fill(0), side = new Array(edges.length + 1).fill(0);
    for (const at of starts) {
      const re = new Float64Array(N), im = new Float64Array(N);
      for (let i = 0; i < N; i++) { const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N), a = l[at + i] ?? 0, b = r[at + i] ?? 0; re[i] = ((a + b) / 2) * w; im[i] = ((a - b) / 2) * w; }
      fft(re, im);
      for (let k = 1; k < N / 2; k++) {
        const hz = (k * rate) / N, b = edges.findIndex((e) => hz < e), i = b < 0 ? edges.length : b;
        mid[i] += ((re[k]! + re[N - k]!) / 2) ** 2 + ((im[k]! - im[N - k]!) / 2) ** 2;
        side[i] += ((im[k]! + im[N - k]!) / 2) ** 2 + ((re[N - k]! - re[k]!) / 2) ** 2;
      }
    }
    return { mid, side };
  };
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const partOf = (p: any, c: any): string => (c.instrument.type === "drum-sound" ? c.instrument.soundId.split("/").pop() : (p.mixer.channels.find((m: any) => m.id === c.mixerChannelId)?.name ?? c.name).replace(/ \(.*/, "").toLowerCase());
  const busiest = (p: any, bars: number) => {
    const len = bars * 384, end = Math.max(...p.clips.map((c: any) => c.startTick + c.lengthTicks));
    const score = (t: number) => p.clips.filter((c: any) => c.kind !== "automation" && !/^FX/.test(c.name ?? "") && c.startTick <= t && c.startTick + c.lengthTicks >= t + len).length;
    let best = 0;
    for (const s of p.sections) if (s.lengthTicks >= len && s.startTick + len <= end && (score(s.startTick) > score(best) || (score(s.startTick) === score(best) && /drop|hook|chorus/i.test(s.name)))) best = s.startTick;
    return best;
  };
  const MIXED: Record<string, string> = { clap: "snare", rimshot: "snare", snap: "snare", "hat-open": "hats", "hat-closed": "hats", ride: "hats" };
  const measure = async (id: string, p: any, o: { bars?: number; rate?: number; parts?: boolean; limit?: boolean } = {}): Promise<SongReport> => {
    const t0 = performance.now(), rate = o.rate ?? 44100, bars = o.bars ?? 8, from = busiest(p, bars), span = { sampleRate: rate, fromTick: from, toTick: from + bars * 384 };
    const go = (q: any, more: object = {}) => pf.renderProject(q, () => null, { ...span, tailSec: 0, ...more }, "songs");
    const loud = (x: Float32Array[], tp = false) => { const m = new pf.FileMeter(rate, 2, tp); m.push(x); return m.result(); };
    const bare = structuredClone(p);
    for (const c of bare.mixer.channels) { if (c.kind === "master") c.effects = []; }
    const mix = await go(p, { tailSec: 3 }), [l, r] = mix.channelData as [Float32Array, Float32Array];
    const n = Math.floor((mix.durationSec - 3) * rate), full = loud([l, r], true), body = loud([l.subarray(0, n), r.subarray(0, n)]);
    let finite = true;
    for (const x of [l, r]) for (let i = 0; i < x.length; i++) if (!Number.isFinite(x[i]!)) finite = false;
    const frames = Array.from({ length: Math.floor(n / 8192) }, (_, i) => i * 8192);
    const all = spectrum(l, r, rate, [60, 120, 500, 2000, 6000], frames), tot = sum(all.mid) + sum(all.side);
    let tail = 0; for (let i = l.length - rate; i < l.length; i++) tail += l[i]! ** 2 / rate;
    // how hard the limiter works: the same mix without it, peaks against the ceiling
    const open = structuredClone(p), m = open.mixer.channels.find((c: any) => c.kind === "master");
    const limiter = m.effects.find((e: any) => e.type === "limiter"); m.effects = m.effects.filter((e: any) => e.type !== "limiter");
    const free = limiter && o.limit !== false ? loud((await go(open)).channelData) : body;
    const groups: Record<string, string[]> = {};
    const parts: Record<string, number> = {};
    let mask: number | null = null;
    if (o.parts !== false) {
      for (const c of bare.channels) { const name = partOf(bare, c), many = o.limit === false; (groups[(many && MIXED[name]) || name] ??= []).push(c.id); }
      const dry = structuredClone(bare);
      for (const c of dry.mixer.channels) if (c.kind !== "master" && !/^(reverb|delay)/i.test(c.name)) c.sends = [];
      const keep: Record<string, Float32Array[]> = {};
      for (const [name, ids] of Object.entries(groups)) {
        const out = (await go(dry, { onlySources: new Set(ids) })).channelData;
        const v = loud(out).shortTermMax;
        if (v > -90) parts[name] = r1(v);
        if (name === "kick" || name === "bass") keep[name] = out;
      }
      if (keep.kick && keep.bass) {
        const k = keep.kick[0]!, starts: number[] = [], hop = Math.round(rate * 0.01);
        let env = 0;
        for (let i = 0; i + hop < k.length; i += hop) { let e = 0; for (let j = 0; j < hop; j++) e = Math.max(e, Math.abs(k[i + j]!)); if (e > 0.05 && e > env * 2.5) { starts.push(i); env = e; i += Math.round(rate * 0.12 / hop) * hop; } else env = Math.max(e, env * 0.7); }
        const N = rate > 30000 ? 4096 : 2048, at = (x: Float32Array[]) => spectrum(x[0]!, x[1]!, rate, [40, 120], starts.slice(0, 40), N).mid[1];
        if (starts.length) mask = r1(db(at(keep.bass)) - db(at(keep.kick)));
      }
    }
    return {
      id, bars, lufs: r1(body.integrated), truePeak: r1(full.truePeak), finite, widthDb: r1(db(sum(all.side) / Math.max(1e-12, sum(all.mid)))),
      lowSideDb: r1(db((all.side[0] + all.side[1]) / Math.max(1e-12, all.mid[0] + all.mid[1]))), tailDb: r1(db(tail)), limitDb: r1(free.integrated - body.integrated),
      bands: all.mid.map((m: number, i: number) => r1(db((m + all.side[i]) / tot))), parts, mask, ms: Math.round(performance.now() - t0),
    };
  };
  /**
   * Loudness of an instrument, note by note: K-weighted energy (dB, 1 = one second of full scale) of a short,
   * a medium and a long note at two pitches. shared/part-levels.ts turns these into the loudness of a whole part.
   */
  const presetEnergy = async (preset: any): Promise<number[]> => {
    const rate = 32000, pitches = pf.levelPitches(preset.category), LEN = [0.1, 0.5, 2], AT = [0, 2, 4.5], SPAN = 8.5;
    const p = pf.PROJECT_TEMPLATES.find((t: any) => t.id === "blank").create(); // 120 BPM: 192 ticks a second
    const base = { muted: false, soloed: false, color: "#888888" };
    p.channels = [{ ...base, id: "ch", name: "x", instrument: { type: "synth", synthId: preset.engineId, presetId: preset.id, params: preset.params }, volumeDb: 0, pan: 0, mixerChannelId: null }];
    const notes = pitches.flatMap((pitch: number, k: number) => LEN.map((sec, i) => ({ id: `n${k}${i}`, pitch, startTick: (k * SPAN + AT[i]!) * 192, lengthTicks: Math.round(sec * 192), velocity: 0.8, pan: 0, probability: 1 })));
    p.patterns = [{ id: "pat", name: "x", color: "#888888", lengthSteps: 140, swing: 0, steps: {}, notes: { ch: notes } }];
    p.tracks = [{ ...base, id: "t", name: "t", kind: "pattern", height: 56, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null }];
    p.clips = [{ id: "c", trackId: "t", kind: "pattern", patternId: "pat", startTick: 0, lengthTicks: 2 * SPAN * 192, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [] }];
    const out = await pf.renderProject(p, () => null, { sampleRate: rate, tailSec: 0 }, "levels"), m = new pf.FileMeter(rate, 2, false);
    m.push(out.channelData);
    const steps: number[] = m.steps, ends = [2, 4.5, SPAN];
    return pitches.flatMap((_: number, k: number) => AT.map((at, i) => r1(db(sum(steps.slice(Math.round((k * SPAN + at) * 10), Math.round((k * SPAN + ends[i]!) * 10))) / 10))));
  };
  /** one hit of each sound of a kit, one channel */
  const kitEnergy = (id: string): Record<string, number> => Object.fromEntries(pf.DRUM_KITS.find((k: any) => k.id === id).sounds.map((s: any) => {
    const m = new pf.FileMeter(44100, 1, false);
    m.push([s.render()]); m.push([new Float32Array(4410)]);
    return [s.role, r1(db(sum(m.steps) / 10))];
  }));
  (window as any).__songs = { measure, presetEnergy, kitEnergy };
}
