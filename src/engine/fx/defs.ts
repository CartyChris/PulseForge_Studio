/** Definitions of the newer effects: EQ 8, volume shaper, mid/side, OTT, clipper. */
import * as Tone from "tone";
import type { EffectDef, FxClock } from "../effects";
import type { ParamDesc } from "../instruments";
import { bandStages, EQ_DEFAULTS, eqBand, EQ_BANDS, isCut, type Stage } from "./eq-math";
import { clipCurve, CLIP_RANGE } from "./clip-math";
import { cycleTicks, shaperCurve, SHAPER_POINTS, SHAPER_RATES, SHAPES } from "./shaper-math";
import { createOtt } from "./ott";
import { glide } from "./glide";

const FADE = 0.012;
const db = Tone.dbToGain;
const offline = () => Tone.getContext().isOffline;
const drop = (...nodes: Array<{ dispose(): unknown } | undefined | null>) => nodes.forEach((n) => { try { n?.dispose(); } catch { /* already gone */ } });
/** Butterworth Q on a Web Audio cut is in dB; two of these in a row make a Linkwitz-Riley crossover, which adds back up flat. */
const LR_Q = 20 * Math.log10(Math.SQRT1_2);
const safeHz = (hz: number) => Math.min(hz, Tone.getContext().sampleRate * 0.49);
const biquad = (type: BiquadFilterType, hz: number, Q = LR_Q, gain = 0) => new Tone.BiquadFilter({ type, frequency: safeHz(hz), Q, gain });

/** An input that always has a left and a right, whatever arrives. */
const stereo = () => { const g = new Tone.Gain(1); g.channelCount = 2; g.channelCountMode = "explicit"; return g; };

const eq8: EffectDef = {
  type: "eq8", name: "EQ 8 (draw the curve)",
  params: [
    { key: "out", name: "Output (dB)", min: -24, max: 24, default: 0 },
    ...EQ_DEFAULTS.flatMap((d, i): ParamDesc[] => {
      const n = i + 1;
      return [
        { key: `b${n}on`, name: `Band ${n} on`, min: 0, max: 1, default: d.on ? 1 : 0, step: 1 },
        { key: `b${n}type`, name: `Band ${n} shape (0 bell / 1 low shelf / 2 high shelf / 3 low cut / 4 high cut / 5 notch)`, min: 0, max: 5, default: d.type, step: 1 },
        { key: `b${n}slope`, name: `Band ${n} cut slope (dB/oct)`, min: 12, max: 48, default: d.slope, step: 12 },
        { key: `b${n}freq`, name: `Band ${n} frequency`, min: 20, max: 20000, default: d.freq },
        { key: `b${n}gain`, name: `Band ${n} gain (dB)`, min: -24, max: 24, default: d.gain },
        { key: `b${n}q`, name: `Band ${n} Q`, min: 0.1, max: 18, default: d.q },
      ];
    }),
  ],
  create(p) {
    const params = { ...p };
    const input = new Tone.Gain(1), output = new Tone.Gain(db(p.out ?? 0));
    interface Chain { bands: Tone.BiquadFilter[][]; out: Tone.Gain; key: string }
    const used = new Set<number>(); // a bell at 0 dB does nothing, so a flat EQ is a plain wire; once a band has been moved it stays
    const stagesOf = (i: number): Stage[] => {
      const b = eqBand(params, i);
      if (b.on && (isCut(b.type) || b.type === 5 || b.gain !== 0)) used.add(i);
      return b.on && used.has(i) ? bandStages(b) : [];
    };
    const layout = () => Array.from({ length: EQ_BANDS }, (_, i) => stagesOf(i).map((s) => s.type).join()).join("|");
    const build = (level: number): Chain => {
      const key = layout(), out = new Tone.Gain(level);
      const bands = Array.from({ length: EQ_BANDS }, (_, i) => stagesOf(i).map((s) => biquad(s.type, s.freq, s.q, s.gain)));
      let head: Tone.ToneAudioNode = input;
      for (const f of bands.flat()) { head.connect(f); head = f; }
      head.connect(out);
      out.connect(output);
      return { bands, out, key };
    };
    let chain = build(1);
    const retired = new Set<Chain>();
    const free = (c: Chain) => { retired.delete(c); drop(...c.bands.flat(), c.out); };
    return {
      input, output,
      set(k, v, time, ramp) {
        params[k] = v;
        if (k === "out") return glide(output.gain, db(v), time, ramp);
        if (layout() !== chain.key) { // another filter type or a band switched on: fade from the old filters to new ones
          const old = chain;
          chain = build(0);
          glide(chain.out.gain, 1, time, FADE);
          glide(old.out.gain, 0, time, FADE);
          retired.add(old);
          if (!offline()) setTimeout(() => free(old), 400);
          return;
        }
        const i = Number(/^b(\d)/.exec(k)?.[1]) - 1;
        const stages = i >= 0 ? stagesOf(i) : [];
        stages.forEach((s, n) => {
          const f = chain.bands[i]![n]!;
          if (k.endsWith("freq")) glide(f.frequency, safeHz(s.freq), time, ramp);
          else if (k.endsWith("gain")) glide(f.gain, s.gain, time, ramp);
          else glide(f.Q, s.q, time, ramp);
        });
      },
      dispose() { free(chain); retired.forEach(free); drop(input, output); },
    };
  },
};

const shaper: EffectDef = {
  type: "shaper", name: "Volume Shaper (pump, gate)",
  params: [
    { key: "shape", name: `Shape (${SHAPES.map((s, i) => `${i} ${s.toLowerCase()}`).join(" / ")})`, min: 0, max: SHAPES.length - 1, default: 0, step: 1 },
    { key: "rate", name: `Length (${SHAPER_RATES.map((r, i) => `${i} ${r.label.toLowerCase()}`).join(" / ")})`, min: 0, max: SHAPER_RATES.length - 1, default: 0, step: 1 },
    { key: "depth", name: "Depth", min: 0, max: 1, default: 0.85 },
    { key: "smooth", name: "Smooth (ms)", min: 1, max: 100, default: 6 },
    { key: "split", name: "Leave alone below (Hz, 0 = off)", min: 0, max: 400, default: 0 },
    { key: "join", name: "Join drawn points", min: 0, max: 1, default: 0, step: 1 },
    ...Array.from({ length: SHAPER_POINTS }, (_, i): ParamDesc => ({ key: `p${i + 1}`, name: `Point ${i + 1}`, min: 0, max: 1, default: i % 4 === 0 ? 0 : 1 })),
  ],
  // out = in × shape + lows × (1 − shape): with the shape fully open, or the effect idle, that is exactly the input.
  // The shape is a looping control signal started on the audio clock at the song's own position, so playback,
  // seeking, loop wraps and exports all line up with the grid.
  create(p) {
    const params = { ...p };
    const input = new Tone.Gain(1), output = new Tone.Gain(1), main = new Tone.Gain(1);
    const low = biquad("lowpass", Math.max(20, p.split || 120)), lowOn = new Tone.Gain((p.split ?? 0) >= 20 ? 1 : 0), lowBack = new Tone.Gain(0);
    input.chain(main, output);
    input.chain(low, lowOn, lowBack, output);
    const invert = new Tone.Gain(-1);
    invert.connect(lowBack.gain);
    let clock: FxClock | null = null;
    let voice: { src: AudioBufferSourceNode; fade: Tone.Gain } | null = null;
    const tickAt = (c: FxClock, time: number) => c.tick + ((time - c.time) * c.bpm * 96) / 60;
    const end = (v: typeof voice, time: number, fade: boolean) => {
      if (!v) return;
      if (fade) { glide(v.fade.gain, 0, time, FADE); v.src.stop(time + FADE + 0.01); } else v.src.stop(time);
      v.src.onended = () => { if (!offline()) { try { v.src.disconnect(); } catch { /* gone */ } drop(v.fade); } };
    };
    const start = (time: number) => {
      const old = voice;
      voice = null;
      if (clock) {
        const ctx = Tone.getContext();
        const cycle = cycleTicks(params, clock.bar), sec = (cycle * 60) / 96 / clock.bpm;
        const n = Math.min(8192, Math.max(256, Math.round(sec * ctx.sampleRate)));
        const curve = shaperCurve(params, sec, n);
        const buffer = ctx.createBuffer(1, n, ctx.sampleRate);
        buffer.getChannelData(0).set(curve.map((v) => v - 1)); // added to the gain's own 1
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.loop = true;
        src.playbackRate.value = n / (sec * ctx.sampleRate);
        const fade = new Tone.Gain(old ? 0 : 1);
        Tone.connect(src, fade);
        fade.connect(main.gain);
        fade.connect(invert);
        if (old) glide(fade.gain, 1, time, FADE);
        // handed over too late by a busy page: start from where the bar is by then, or it stays behind the beat
        const from = offline() ? time : Math.max(time, ctx.currentTime + 0.005);
        const phase = (((tickAt(clock, from) % cycle) + cycle) % cycle) / cycle;
        src.start(from, (phase * n) / ctx.sampleRate);
        voice = { src, fade };
      }
      end(old, time, !!clock);
    };
    return {
      input, output,
      set(k, v, time, ramp) {
        params[k] = v;
        if (k === "split") {
          glide(lowOn.gain, v >= 20 ? 1 : 0, time, FADE);
          if (v >= 20) glide(low.frequency, v, time, ramp);
        } else if (clock) start(time ?? Tone.now());
      },
      sync(next) {
        const was = clock;
        clock = next.playing ? next : null;
        if (was && clock && was.bpm === clock.bpm && was.bar === clock.bar) {
          // looping back a whole number of cycles, or picking up where we are: nothing to restart
          const cycle = cycleTicks(params, clock.bar), off = Math.abs(tickAt(was, clock.time) - clock.tick) % cycle;
          if (voice && Math.min(off, cycle - off) < 0.2) return;
        }
        if (was || clock) start(next.time);
      },
      dispose() { if (voice) { try { voice.src.stop(); voice.src.disconnect(); } catch { /* not started */ } drop(voice.fade); } drop(input, output, main, low, lowOn, lowBack, invert); },
    };
  },
};

const midside: EffectDef = {
  type: "midside", name: "Mid/Side (width, mono bass)",
  params: [
    { key: "mid", name: "Middle (dB)", min: -24, max: 12, default: 0 },
    { key: "side", name: "Sides (dB)", min: -24, max: 12, default: 0 },
    { key: "width", name: "Width (0 mono, 1 as is)", min: 0, max: 2, default: 1 },
    { key: "mono", name: "Mono bass below (Hz, 0 = off)", min: 0, max: 400, default: 0 },
  ],
  create(p) {
    const params = { ...p };
    const input = stereo();
    const split = new Tone.Split(2), merge = new Tone.Merge(2), output = new Tone.Gain(1);
    const half = (g: number) => new Tone.Gain(g);
    const midIn = half(0.5), sideL = half(0.5), sideR = half(-0.5);
    const sideIn = half(1);
    const mid = half(db(p.mid ?? 0));
    const cut = [biquad("highpass", Math.max(20, p.mono || 120)), biquad("highpass", Math.max(20, p.mono || 120))] as const;
    const on = (p.mono ?? 0) >= 20;
    const direct = half(on ? 0 : 1), filtered = half(on ? 1 : 0);
    const sideLevel = () => db(params.side ?? 0) * (params.width ?? 1);
    const side = half(sideLevel()), minus = half(-1);
    input.connect(split);
    split.connect(midIn, 0); split.connect(midIn, 1);
    split.connect(sideL, 0); split.connect(sideR, 1);
    sideL.connect(sideIn); sideR.connect(sideIn);
    midIn.connect(mid);
    sideIn.chain(direct, side);
    sideIn.chain(cut[0], cut[1], filtered, side);
    side.connect(minus);
    mid.connect(merge, 0, 0); mid.connect(merge, 0, 1);
    side.connect(merge, 0, 0); minus.connect(merge, 0, 1);
    merge.connect(output);
    return {
      input, output,
      set(k, v, time, ramp) {
        params[k] = v;
        if (k === "mid") glide(mid.gain, db(v), time, ramp);
        else if (k === "side" || k === "width") glide(side.gain, sideLevel(), time, ramp);
        else if (k === "mono") {
          glide(direct.gain, v >= 20 ? 0 : 1, time, ramp);
          glide(filtered.gain, v >= 20 ? 1 : 0, time, ramp);
          if (v >= 20) cut.forEach((f) => glide(f.frequency, v, time, ramp));
        }
      },
      dispose: () => drop(input, split, merge, output, midIn, sideL, sideR, sideIn, mid, ...cut, direct, filtered, side, minus),
    };
  },
};

const ott: EffectDef = {
  type: "ott", name: "OTT (up + down multiband)",
  params: [
    { key: "depth", name: "Depth", min: 0, max: 1, default: 0.35 },
    { key: "time", name: "Time (× attack and release)", min: 0.1, max: 10, default: 1 },
    { key: "up", name: "Upward (lifts quiet detail)", min: 0, max: 1, default: 1 },
    { key: "down", name: "Downward (tames loud parts)", min: 0, max: 1, default: 1 },
    { key: "in", name: "In (dB)", min: -24, max: 24, default: 0 },
    { key: "out", name: "Out (dB)", min: -24, max: 24, default: 0 },
  ],
  create(p) {
    const input = stereo(), output = new Tone.Gain(1);
    const node = createOtt(p);
    if (!node) { // no worklets here: an ordinary multiband compressor, mixed in by depth
      const comp = new Tone.MultibandCompressor({ low: { threshold: -30 }, mid: { threshold: -30 }, high: { threshold: -30 } });
      const level = new Tone.Gain(db(p.out ?? 0));
      input.chain(comp, level, output);
      return { input, output, set: (k, v, time, ramp) => { if (k === "out") glide(level.gain, db(v), time, ramp); }, dispose: () => drop(input, comp, level, output) };
    }
    const dry = new Tone.Gain(1);
    Tone.connect(input, node);
    Tone.connect(node, output, 0);
    Tone.connect(node, dry, 1);
    return {
      input, output, dry,
      set(k, v, time, ramp = 0.02) {
        const param = node.parameters.get(k);
        if (!param) return;
        if (time === undefined) param.value = v;
        else { param.setTargetAtTime(v, time, Math.max(0.005, ramp) / 3); }
      },
      dispose() { node.port.postMessage("stop"); try { node.disconnect(); } catch { /* gone */ } drop(input, output, dry); },
    };
  },
};

const clipper: EffectDef = {
  type: "clipper", name: "Clipper (hard to soft)",
  params: [
    { key: "drive", name: "Drive (dB)", min: 0, max: 24, default: 3 },
    { key: "ceiling", name: "Ceiling (dB)", min: -24, max: 0, default: -0.5 },
    { key: "soft", name: "Softness", min: 0, max: 1, default: 0.3 },
  ],
  create(p) {
    const params = { ...p };
    const input = new Tone.Gain(db(p.drive ?? 0) / CLIP_RANGE), scale = new Tone.Gain(1 / CLIP_RANGE);
    const clip = new Tone.WaveShaper(clipCurve(p.ceiling ?? 0, p.soft ?? 0));
    clip.oversample = "4x";
    const guard = new Tone.WaveShaper(clipCurve(p.ceiling ?? 0, 0)); // oversampling rings a little past the ceiling: this holds the line
    input.chain(clip, scale, guard);
    return {
      input, output: guard,
      set(k, v, time, ramp) {
        params[k] = v;
        if (k === "drive") glide(input.gain, db(v) / CLIP_RANGE, time, ramp);
        else { clip.curve = clipCurve(params.ceiling ?? 0, params.soft ?? 0); if (k === "ceiling") guard.curve = clipCurve(v, 0); }
      },
      dispose: () => drop(input, clip, scale, guard),
    };
  },
};

export const FX_DEFS = { eq8, shaper, midside, ott, clipper };
