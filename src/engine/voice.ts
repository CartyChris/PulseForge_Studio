/**
 * The voices behind every built-in instrument: a small pool of native Web Audio voices whose pitch,
 * envelopes and filter are all scheduled on AudioParams, so live playback and exports match.
 *
 *   Curve      an AudioParam that remembers what was scheduled on it, so a plan can be changed mid-note
 *   Env        attack / decay / sustain / release on a Curve
 *   VoiceBank  plays notes: fixed length or held, poly or mono (last note wins, legato), glides, bend, vibrato
 */
import * as Tone from "tone";
import { mulberry32 } from "./dsp";

/** True for Tone's offline (render/export) context. */
export function isOfflineContext(ctx: Tone.BaseContext): boolean {
  return ctx instanceof Tone.OfflineContext || (typeof OfflineAudioContext !== "undefined" && ctx.rawContext instanceof OfflineAudioContext);
}

export interface Glide { at: number; dur: number; midi: number }
export interface NoteOpts { pan?: number; glides?: Glide[] }
export interface Adsr { attack: number; decay: number; sustain: number; release: number }

interface Move { kind: "set" | "line" | "near"; t: number; v: number; tc?: number }

export class Curve {
  private moves: Move[] = [];
  /** `toParam` maps the remembered value to the parameter's own unit; `exp` = straight lines here are exponential there (cents -> speed) */
  constructor(private param: AudioParam, private start = 0, public toParam: (v: number) => number = (v) => v, private exp = false) {}

  at(t: number): number {
    let v = this.start, from = -Infinity, near: Move | null = null;
    const settle = (now: number) => (near ? near.v + (v - near.v) * Math.exp(-(now - from) / near.tc!) : v);
    for (const m of this.moves) {
      if (m.t > t) {
        if (m.kind === "line" && from > -Infinity) { v = settle(from); return v + ((m.v - v) * (t - from)) / (m.t - from); }
        break;
      }
      if (m.kind === "near") { v = settle(m.t); near = m; } else { v = m.v; near = null; }
      from = m.t;
    }
    return settle(t);
  }

  private add(m: Move): void {
    this.moves.push(m);
    this.emit(m);
  }
  private emit(m: Move): void {
    const v = this.toParam(m.v);
    if (m.kind === "set") this.param.setValueAtTime(v, m.t);
    else if (m.kind === "near") this.param.setTargetAtTime(v, m.t, m.tc!);
    else if (this.exp) this.param.exponentialRampToValueAtTime(v, m.t);
    else this.param.linearRampToValueAtTime(v, m.t);
  }

  /** drop everything planned from t on and hold the value reached there; `fresh` = nobody will ask about before t again */
  cut(t: number, fresh = false): number {
    const v = this.at(t);
    const next = this.moves.find((m) => m.t >= t);
    const midRamp = next?.kind === "line"; // on its way (or just arriving): keep the way there
    let kept = this.moves.filter((m) => m.t < t);
    let last = kept.length - 1;
    while (fresh && last > 0 && kept[last]!.kind === "near") last--;
    if (fresh && last > 0) kept = kept.slice(last);
    this.moves = kept;
    this.param.cancelScheduledValues(Math.max(0, t));
    this.add({ kind: midRamp && kept.length ? "line" : "set", t, v });
    return v;
  }
  set(v: number, t: number): void { this.add({ kind: "set", t, v }); }
  /** straight to v at time `end`; the previous move must be a set or a line */
  line(v: number, end: number): void { this.add({ kind: "line", t: end, v }); }
  /** the natural fall of an envelope: fast, then slower, and exactly there after `dur` */
  settle(v: number, t: number, dur: number): void {
    if (dur < 0.004) { this.line(v, t + Math.max(0.001, dur)); return; }
    this.add({ kind: "near", t, v, tc: Math.log(dur + 1) / Math.log(200) });
    const late = t + dur * 0.9;
    this.set(this.at(late), late);
    this.line(v, t + dur);
  }
  plan(): Move[] { return [...this.moves]; }
  /** go back to an earlier plan() from t on (nothing before t may have changed) */
  restore(plan: Move[], t: number): void {
    this.param.cancelScheduledValues(Math.max(0, t));
    this.moves = [...plan];
    for (const m of plan) if (m.t >= t) this.emit(m);
  }
}

export class Env {
  private base: Move[] = [];
  private on = 0;
  private peak = 0;
  private shape: Adsr = { attack: 0, decay: 0, sustain: 1, release: 0 };
  off = -Infinity;
  constructor(readonly curve: Curve, private linear = false) {}

  strike(t: number, peak: number, s: Adsr): void {
    const from = this.curve.cut(t, true);
    const attack = Math.max(0.001, s.attack * (1 - Math.min(1, from / Math.max(0.001, peak))));
    this.curve.line(peak, t + attack);
    if (this.linear) this.curve.line(peak * s.sustain, t + attack + Math.max(0.001, s.decay));
    else this.curve.settle(peak * s.sustain, t + attack, s.decay);
    this.on = t; this.peak = peak; this.shape = { ...s }; this.off = Infinity;
    this.base = this.curve.plan();
  }
  /** (re)plan the release of a note that is still down at t; returns when it falls silent */
  schedule(t: number, off: number, release: number): number {
    if (this.off <= t) return this.off + this.shape.release;
    this.curve.restore(this.base, t);
    this.off = off;
    this.shape.release = release;
    if (off === Infinity) return Infinity;
    this.curve.cut(off);
    if (this.linear) this.curve.line(0, off + Math.max(0.003, release));
    else this.curve.settle(0, off, Math.max(0.003, release));
    return off + Math.max(0.003, release);
  }
  /** a sustain level changed while the note is held */
  sustain(t: number, level: number): boolean {
    if (level === this.shape.sustain || this.off <= t || t < this.on + this.shape.attack + this.shape.decay) return false;
    this.shape.sustain = level;
    this.curve.restore(this.base, t);
    this.curve.cut(t);
    this.curve.line(this.peak * level, t + 0.03);
    this.base = this.curve.plan();
    return true;
  }
  fade(t: number, dur: number): void {
    this.curve.cut(t);
    this.curve.line(0, t + dur);
    this.off = Math.min(this.off, t);
  }
}

// ---------------- sources ----------------

export type WaveName = "sine" | "triangle" | "sawtooth" | "square";
const waves = new WeakMap<object, Map<string, PeriodicWave>>();
/** a basic wave started part-way through its cycle (detuned stacks need that, or every note begins with a zap), or drawbar-style partials */
function periodicWave(ctx: Tone.BaseContext, wave: WaveName | number[], phase: number): PeriodicWave {
  let mine = waves.get(ctx);
  if (!mine) waves.set(ctx, (mine = new Map()));
  const key = `${wave}|${phase.toFixed(4)}`;
  let w = mine.get(key);
  if (!w) {
    const n = Array.isArray(wave) ? wave.length + 1 : wave === "sine" ? 2 : 2049;
    const real = new Float32Array(n), imag = new Float32Array(n);
    for (let k = 1; k < n; k++) {
      const b = Array.isArray(wave) ? wave[k - 1]!
        : wave === "sine" ? 1
          : wave === "sawtooth" ? ((k % 2 ? 2 : -2) / (k * Math.PI))
            : k % 2 === 0 ? 0 : wave === "square" ? 4 / (k * Math.PI) : (8 * (k % 4 === 1 ? 1 : -1)) / (Math.PI * k) ** 2;
      real[k] = b * Math.sin(k * phase);
      imag[k] = b * Math.cos(k * phase);
    }
    if (mine.size > 60) mine.clear();
    mine.set(key, (w = ctx.createPeriodicWave(real, imag)));
  }
  return w;
}

const noises = new Map<string, AudioBuffer>();
function noiseBuffer(color: "white" | "pink"): AudioBuffer {
  let buf = noises.get(color);
  if (!buf) {
    const rate = 44100, len = rate * 3, x = new Float32Array(len), rng = mulberry32(color === "pink" ? 77 : 33);
    const b = [0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < len; i++) {
      const w = rng() * 2 - 1;
      if (color === "white") { x[i] = w; continue; }
      b[0] = 0.99886 * b[0]! + w * 0.0555179; b[1] = 0.99332 * b[1]! + w * 0.0750759; b[2] = 0.969 * b[2]! + w * 0.153852;
      b[3] = 0.8665 * b[3]! + w * 0.3104856; b[4] = 0.55 * b[4]! + w * 0.5329522; b[5] = -0.7616 * b[5]! - w * 0.016898;
      x[i] = (b[0]! + b[1]! + b[2]! + b[3]! + b[4]! + b[5]! + b[6]! + w * 0.5362) * 0.11;
      b[6] = w * 0.115926;
    }
    buf = new AudioBuffer({ length: len, numberOfChannels: 1, sampleRate: rate });
    buf.copyToChannel(x, 0);
    noises.set(color, buf);
  }
  return buf;
}

// ---------------- voices ----------------

/** Every value is a function: read when a note starts, and again whenever a control moves. */
export interface Layer {
  wave?: () => WaveName | number[];
  /** detuned copies, spread this many cents apart in all */
  count?: () => number;
  spread?: () => number;
  noise?: "white" | "pink";
  /** times the note's frequency */
  ratio?: () => number;
  level: () => number;
  /** its own envelope: then it skips the voice's filter and loudness envelope */
  env?: () => Adsr;
  /** where a layer with its own envelope goes, instead of the instrument's output */
  to?: Tone.ToneAudioNode | AudioNode;
  mod?: { kind: "fm" | "am"; wave: () => WaveName; ratio: () => number; /** peak frequency change, times the note's frequency (fm) */ index: () => number; env: () => Adsr };
}
export interface SampleHit { buffer: AudioBuffer; /** MIDI note it was recorded at */ root: number; /** start here, seconds */ at?: number; loop?: [number, number] }
export interface VoiceSpec {
  voices: () => number;
  mono?: () => boolean;
  /** seconds from one note to the next in mono */
  glide?: () => number;
  /** glide from the last note even after it has gone silent */
  glideAlways?: boolean;
  env: () => Adsr;
  /** straight-line decay and release */
  linear?: boolean;
  filter?: { cutoff: () => number; q: () => number; octaves: () => number; env: () => Adsr; stages: 1 | 2; lfo?: () => { rate: number; cents: number }; /** voices are built without a filter while this says no */ needed?: () => boolean };
  /** semitones of steady vibrato, restarted with each note */
  vibrato?: () => { rate: number; semis: number };
  layers?: Layer[];
  sample?: (midi: number) => SampleHit | null;
  /** sample plays to its end whatever the note's length */
  oneShot?: () => boolean;
}

interface Held { midi: number; vel: number; on: number; off: number; pan: number; glides: Glide[] }
interface Source { node: OscillatorNode | AudioBufferSourceNode; free: () => void; refresh?: () => void }
interface Body {
  pitchNode: ConstantSourceNode;
  pitch: Curve;
  amp: Env;
  tail: GainNode;
  pan: StereoPannerNode | null;
  layers: { layer: Layer; level: GainNode; env: Env | null; modEnv: Env | null; modGain: GainNode | null; modDepth: GainNode | null; into: GainNode }[];
  input: AudioNode;
  filter: { nodes: BiquadFilterNode[]; env: Env; amount: GainNode; lfo: GainNode } | null;
  wobble: GainNode;
  bend: GainNode | null;
  sources: Source[];
  lfos: Set<GainNode>;
  notes: Held[];
  start: number;
  offAt: number;
  end: number;
  all: AudioNode[];
}

const REF = 6900; // pitch is kept in cents of MIDI note; oscillators run at A4 and are detuned from there
const FADE = 0.012;
const fatLevel = (count: number) => Math.pow(10, (-6 - count * 1.1) / 20);

export class VoiceBank {
  readonly out: GainNode;
  private bodies: Body[] = [];
  private solo: Body | null = null;
  private bus: GainNode;
  private bendNode: ConstantSourceNode;
  private bendSemis = 0;
  private vib: { osc: OscillatorNode; cents: GainNode; speed: GainNode } | null = null;
  private last = new WeakMap<AudioParam, number>(); // what each parameter was last sent to
  private offline: boolean;
  private release: number;

  constructor(private ctx: Tone.BaseContext, private spec: VoiceSpec) {
    this.offline = isOfflineContext(ctx);
    this.release = spec.env().release;
    this.out = ctx.createGain();
    this.bus = ctx.createGain();
    this.bendNode = ctx.createConstantSource();
    this.bendNode.offset.value = 0;
    this.bendNode.connect(this.bus);
    this.bendNode.start(0);
  }

  private get filtered(): boolean { return !!this.spec.filter && (this.spec.filter.needed?.() ?? true); }
  private get now(): number { return this.ctx.currentTime; }

  /** first value of a parameter, or a short glide to a new one */
  private put(param: AudioParam, v: number, fresh = false): void {
    if (this.last.get(param) === v) return;
    this.last.set(param, v);
    if (fresh) { param.value = v; return; }
    const t = this.now;
    param.cancelScheduledValues(t);
    param.setTargetAtTime(v, t, 0.012);
  }

  private gain(v: number, all: AudioNode[]): GainNode {
    const g = this.ctx.createGain();
    g.gain.value = v;
    all.push(g);
    return g;
  }

  private build(): Body {
    const { ctx, spec } = this;
    const all: AudioNode[] = [];
    const constant = () => { const c = ctx.createConstantSource(); c.offset.value = 0; c.start(0); all.push(c); return c; };
    const pitchNode = constant();
    const ampNode = this.gain(0, all), tail = this.gain(1, all), wobble = this.gain(0, all);
    ampNode.connect(tail);
    tail.connect(this.out);
    let input: AudioNode = ampNode;
    let filter: Body["filter"] = null;
    if (this.filtered) {
      const shape = constant(), squared = this.gain(0, all), amount = this.gain(0, all), lfo = this.gain(0, all);
      shape.connect(squared);
      shape.connect(squared.gain);
      squared.connect(amount);
      const nodes: BiquadFilterNode[] = [];
      for (let i = spec.filter!.stages; i > 0; i--) {
        const f = ctx.createBiquadFilter();
        f.type = "lowpass";
        amount.connect(f.frequency);
        lfo.connect(f.detune);
        f.connect(input);
        input = f;
        nodes.push(f);
        all.push(f);
      }
      filter = { nodes, amount, lfo, env: new Env(new Curve(shape.offset)) };
    }
    const layers = (spec.layers ?? []).map((layer) => {
      const level = this.gain(0, all);
      let env: Env | null = null;
      if (layer.env) {
        const g = this.gain(0, all);
        env = new Env(new Curve(g.gain));
        level.connect(g);
        if (layer.to) Tone.connect(g, layer.to as Tone.ToneAudioNode); else g.connect(this.out);
      } else level.connect(input);
      let modEnv: Env | null = null, modGain: GainNode | null = null, modDepth: GainNode | null = null, into = level;
      if (layer.mod) {
        modGain = this.gain(0, all);
        modDepth = this.gain(0, all);
        modGain.connect(modDepth);
        modEnv = new Env(new Curve(modGain.gain));
        if (layer.mod.kind === "am") { into = this.gain(0.5, all); modDepth.connect(into.gain); into.connect(level); }
      }
      return { layer, level, env, modEnv, modGain, modDepth, into };
    });
    const body: Body = {
      pitchNode, tail, pan: null, layers, input, filter, wobble, bend: null, sources: [], lfos: new Set(), notes: [], start: -1, offAt: -1, end: -1, all,
      amp: new Env(new Curve(ampNode.gain), spec.linear), pitch: new Curve(pitchNode.offset, 0, (c) => c - REF, !!spec.sample),
    };
    if (spec.sample) {
      body.bend = this.gain(Math.pow(2, this.bendSemis / 12), all);
      pitchNode.connect(body.bend);
      wobble.connect(body.bend.gain);
      this.vib?.speed.connect(body.bend.gain);
    }
    this.tune(body, true);
    this.bodies.push(body);
    return body;
  }

  /** bring everything that is not decided when a note starts to its current setting */
  private tune(b: Body, fresh = false): void {
    const f = this.spec.filter;
    if (f && b.filter) {
      const top = this.ctx.sampleRate * 0.45, base = Math.min(top, Math.max(20, f.cutoff()));
      for (const n of b.filter.nodes) { this.put(n.frequency, base, fresh); this.put(n.Q, f.q(), fresh); }
      this.put(b.filter.amount.gain, Math.min(top, base * Math.pow(2, f.octaves())) - base, fresh);
      if (f.lfo) this.put(b.filter.lfo.gain, f.lfo().cents, fresh);
    }
    if (this.spec.vibrato) {
      const semis = this.spec.vibrato().semis;
      this.put(b.wobble.gain, this.spec.sample ? Math.pow(2, semis / 12) - 1 : semis * 100, fresh);
    }
    for (const l of b.layers) {
      const count = l.layer.count?.() ?? 0;
      this.put(l.level.gain, l.layer.level() * (count ? fatLevel(count) : 1), fresh);
      const m = l.layer.mod;
      if (m && l.modDepth) this.put(l.modDepth.gain, m.kind === "fm" ? m.index() * 440 * (l.layer.ratio?.() ?? 1) : m.index() * 0.5, fresh);
    }
    if (!fresh) for (const s of b.sources) s.refresh?.();
  }

  private track(b: Body, node: OscillatorNode | AudioBufferSourceNode, feeds: [AudioNode, AudioParam][], t: number, offset?: number, refresh?: () => void): void {
    for (const [from, param] of feeds) from.connect(param);
    if (offset === undefined) node.start(t); else (node as AudioBufferSourceNode).start(t, offset);
    const src: Source = {
      node, refresh,
      free: () => {
        if (this.offline) return; // callbacks of a render run before its audio: never take a render apart
        for (const [from, param] of feeds) { try { from.disconnect(param); } catch {} }
        try { node.disconnect(); } catch {}
      },
    };
    b.sources.push(src);
    node.onended = () => {
      src.free();
      const i = b.sources.indexOf(src);
      if (i >= 0) b.sources.splice(i, 1);
    };
  }

  private oscillator(b: Body, wave: () => WaveName | number[], phase: number, ratio: () => number, cents: () => number, t: number): OscillatorNode {
    const osc = this.ctx.createOscillator();
    let shown: string | null = null;
    const shape = () => {
      const w = wave();
      if (String(w) === shown) return;
      shown = String(w);
      if (phase === 0 && !Array.isArray(w)) osc.type = w; else osc.setPeriodicWave(periodicWave(this.ctx, w, phase));
    };
    shape();
    this.put(osc.frequency, 440 * ratio(), true);
    this.put(osc.detune, cents(), true);
    this.track(b, osc, [[b.pitchNode, osc.detune], [this.bus, osc.detune], [b.wobble, osc.detune]], t, undefined, () => {
      shape();
      this.put(osc.frequency, 440 * ratio());
      this.put(osc.detune, cents());
    });
    return osc;
  }

  /** a slow wave restarted with the note, so a wobble lands the same way every time */
  private lfo(b: Body, rate: () => number, into: GainNode, t: number): void {
    const osc = this.ctx.createOscillator();
    this.put(osc.frequency, rate(), true);
    osc.connect(into);
    this.track(b, osc, [], t, undefined, () => this.put(osc.frequency, rate()));
    b.lfos.add(into);
  }
  private startLfos(b: Body, t: number): void {
    const f = this.spec.filter, v = this.spec.vibrato;
    if (f?.lfo && b.filter && f.lfo().cents && !b.lfos.has(b.filter.lfo)) this.lfo(b, () => f.lfo!().rate, b.filter.lfo, t);
    if (v && v().semis && !b.lfos.has(b.wobble)) this.lfo(b, () => v().rate, b.wobble, t);
  }

  private startSources(b: Body, midi: number, t: number, hit: SampleHit | null): void {
    b.sources = []; // the last note's are already due to stop: leave them to it
    b.lfos.clear();
    this.startLfos(b, t);
    if (hit) {
      const src = this.ctx.createBufferSource();
      src.buffer = hit.buffer;
      if (hit.loop) { src.loop = true; src.loopStart = hit.loop[0]; src.loopEnd = hit.loop[1]; }
      src.playbackRate.value = 0; // the pitch signal is added to this
      src.connect(b.input);
      this.track(b, src, [[b.bend!, src.playbackRate]], t, hit.at ?? 0);
    }
    for (const l of b.layers) {
      const { layer } = l;
      if (layer.noise) {
        const src = this.ctx.createBufferSource();
        src.buffer = noiseBuffer(layer.noise);
        src.loop = true;
        src.connect(l.into);
        this.track(b, src, [], t, (midi * 0.37 + t * 0.73) % 2.9);
        continue;
      }
      const wave = layer.wave!, ratio = layer.ratio ?? (() => 1);
      const count = Math.max(1, layer.count?.() ?? 1);
      for (let i = 0; i < count; i++) {
        const osc = this.oscillator(b, wave, (i / count) * 2 * Math.PI, ratio, () => (count > 1 ? (layer.spread?.() ?? 0) * (i / (count - 1) - 0.5) : 0), t);
        osc.connect(l.into);
        if (layer.mod?.kind === "fm") l.modDepth!.connect(osc.frequency);
      }
      const m = layer.mod;
      if (m) this.oscillator(b, m.wave, 0, () => ratio() * m.ratio(), () => 0, t).connect(l.modGain!);
    }
  }

  private place(b: Body, pan: number, t: number, stereo: boolean): void {
    if (!b.pan) {
      if (!pan) return;
      b.pan = this.ctx.createStereoPanner();
      b.all.push(b.pan);
      const makeUp = this.gain(1, b.all);
      b.tail.disconnect();
      b.tail.connect(b.pan);
      b.pan.connect(makeUp);
      makeUp.connect(this.out);
      if (!stereo) makeUp.gain.value = Math.SQRT2; // centre stays as loud as without a panner
    }
    b.pan.pan.setValueAtTime(pan, t);
  }

  private kill(b: Body, t: number, fade = FADE): void {
    if (b.end <= t) return;
    b.amp.fade(t, fade);
    for (const l of b.layers) l.env?.fade(t, fade);
    b.notes = [];
    b.offAt = t;
    b.end = t + fade + 0.002;
    this.stopSources(b);
  }
  private stopSources(b: Body): void {
    for (const s of b.sources) { try { s.node.stop(b.end); } catch {} }
  }

  // ---- notes ----

  play(midi: number, dur: number, time: number, vel: number, opts?: NoteOpts): void {
    this.begin({ midi, vel, on: time, off: time + Math.max(0.02, dur), pan: opts?.pan ?? 0, glides: opts?.glides ?? [] });
  }
  hold(midi: number, time: number, vel: number, opts?: NoteOpts): void {
    this.lift(midi, time); // the same key twice: the first one lets go
    this.begin({ midi, vel, on: time, off: Infinity, pan: opts?.pan ?? 0, glides: opts?.glides ?? [] });
  }
  lift(midi: number, time: number): void {
    for (const b of this.bodies) {
      let mine = false;
      for (const n of b.notes) if (n.midi === midi && n.off === Infinity) { n.off = Math.max(time, n.on + 0.02); mine = true; }
      if (mine) this.replan(b, Math.max(time, b.start + 0.001));
    }
  }
  allOff(time?: number, fade = 0.015): void {
    for (const b of this.bodies) this.kill(b, time ?? this.now, fade);
  }

  private begin(n: Held): void {
    const { spec } = this, t = n.on;
    let hit: SampleHit | null = null;
    if (spec.sample && !(hit = spec.sample(n.midi))) return;
    if (hit && spec.oneShot?.()) n.off = t + (hit.buffer.duration / Math.pow(2, (n.midi - hit.root) / 12)) * (n.glides.length ? 4 : 1);
    const mono = !!spec.mono?.();
    let old: Body | null = null, waiting: Held[] = [], from: number | null = null;
    if (mono && !(this.solo && this.solo.end > t)) {
      // just switched from chords: carry on from the newest note, let the others go
      const busy = this.bodies.filter((b) => b.end > t).sort((a, b) => b.start - a.start);
      if (busy[0]) this.solo = busy[0];
      for (const b of busy.slice(1)) this.kill(b, t);
    }
    if (mono && this.solo) {
      old = this.solo;
      waiting = old.notes.filter((x) => x.off > t + 0.001);
      const glides = (spec.glide?.() ?? 0) > 0;
      const sounding = old.end > t && old.amp.curve.at(t) > 0.03;
      // a second key while one is down moves the voice; one that has all but died away is struck again
      if (waiting.length && sounding && spec.env().sustain >= 0.35 && (!hit || hit.loop)) {
        old.notes = [...waiting, n];
        this.replan(old, t);
        return;
      }
      if (glides && (sounding || spec.glideAlways)) from = old.pitch.at(t);
    } else if (!mono) {
      const busy = this.bodies.filter((b) => b.end > t);
      if (busy.length >= Math.max(1, Math.round(spec.voices()))) {
        this.kill(busy.reduce((a, b) => ((b.offAt <= t) !== (a.offAt <= t) ? (b.offAt <= t ? b : a) : b.start < a.start ? b : a)), t);
      }
    }
    let b: Body;
    if (old && !hit) b = old;
    else {
      if (old) this.kill(old, t);
      b = this.bodies.find((x) => x.end <= t && !!x.filter === this.filtered) ?? this.build();
    }
    if (mono) this.solo = b;
    const running = b.end > t;
    b.start = t;
    b.notes = [...waiting, n];
    if (hit) {
      const root = hit.root * 100;
      b.pitch.toParam = (c) => Math.pow(2, (c - root) / 1200);
    }
    // a silent voice takes its new pitch a moment early: a sample's speed is only read every 128 samples, and the first of a hit must have it
    const early = running || from !== null ? t : Math.max(0, b.end, t - 0.01);
    b.pitch.cut(early, true);
    b.pitch.set(from ?? n.midi * 100, early);
    this.place(b, n.pan, t, (hit?.buffer.numberOfChannels ?? 1) > 1);
    if (!running) this.startSources(b, n.midi, t, hit);
    b.amp.strike(t, n.vel, spec.env());
    b.filter?.env.strike(t, 1, spec.filter!.env());
    for (const l of b.layers) {
      l.env?.strike(t, n.vel, l.layer.env!());
      l.modEnv?.strike(t, n.vel, l.layer.mod!.env());
    }
    this.replan(b, t);
  }

  /** from t on: where the pitch goes and when the voice lets go, given the notes now down */
  private replan(b: Body, t: number): void {
    const glide = this.spec.mono?.() ? this.spec.glide?.() ?? 0 : 0;
    let down = b.notes.filter((n) => n.off > t).sort((x, y) => x.on - y.on);
    b.notes = down;
    let at = t;
    let cur = down[down.length - 1];
    b.pitch.cut(t);
    while (cur) {
      if (at > t) b.pitch.cut(at);
      this.move(b.pitch, cur, at, glide);
      at = cur.off;
      if (at === Infinity) break;
      const until = at;
      down = down.filter((n) => n.off > until + 0.001);
      cur = down[down.length - 1];
    }
    b.offAt = at;
    this.letGo(b, t);
  }

  private move(pitch: Curve, n: Held, at: number, glide: number): void {
    const slides = [...n.glides].sort((x, y) => x.at - y.at).map((g) => ({ from: n.on + g.at, to: n.on + g.at + Math.max(0.003, g.dur), midi: g.midi }));
    const pos = (t: number) => {
      let v = n.midi * 100;
      for (const s of slides) { if (t <= s.from) break; v += (s.midi * 100 - v) * Math.min(1, (t - s.from) / (s.to - s.from)); }
      return v;
    };
    const from = pitch.at(at);
    let t = at;
    if (glide > 0 && Math.abs(from - pos(at)) > 0.5) { t = at + glide; pitch.line(pos(t), t); } // cut() left a point here to leave from
    else pitch.set(pos(at), at);
    slides.forEach((s, i) => {
      const to = Math.min(s.to, slides[i + 1]?.from ?? Infinity);
      if (to <= t) return;
      const start = Math.max(t, s.from);
      if (start > t) pitch.set(pos(start), start);
      pitch.line(pos(to), to);
      t = to;
    });
  }

  private letGo(b: Body, t: number): void {
    const { spec } = this;
    let end = b.amp.schedule(t, b.offAt, spec.env().release);
    if (b.filter) b.filter.env.schedule(t, b.offAt, spec.filter!.env().release);
    for (const l of b.layers) {
      if (l.env) end = Math.max(end, l.env.schedule(t, b.offAt, l.layer.env!().release));
      l.modEnv?.schedule(t, b.offAt, l.layer.mod!.env().release);
    }
    const was = b.end;
    b.end = end + 0.005;
    if (b.end !== Infinity) this.stopSources(b);
    else if (was > t && was !== Infinity) for (const s of b.sources) { try { s.node.stop(t + 86400); } catch {} } // it was about to end: keep it
  }

  // ---- controls ----

  /** the instrument's settings changed: move what is sounding to them */
  refresh(): void {
    const t = this.now, env = this.spec.env();
    const longer = env.release !== this.release;
    this.release = env.release;
    for (const b of this.bodies) {
      this.tune(b);
      if (b.end <= t || !b.notes.length || b.offAt <= t) continue;
      this.startLfos(b, Math.max(t, b.start));
      if (b.amp.sustain(t, env.sustain) || longer) this.letGo(b, t);
      else if (b.end !== Infinity) this.stopSources(b);
    }
  }
  bend(semis: number, time?: number): void {
    const t = time ?? this.now;
    this.bendSemis = semis;
    const go = (p: AudioParam, v: number) => { p.cancelScheduledValues(t); p.setTargetAtTime(v, t, 0.008); };
    go(this.bendNode.offset, semis * 100);
    for (const b of this.bodies) if (b.bend) go(b.bend.gain, Math.pow(2, semis / 12));
  }
  /** mod wheel: vibrato, up to half a semitone each way */
  mod(amount: number, time?: number): void {
    const t = time ?? this.now, a = Math.min(1, Math.max(0, amount));
    if (!this.vib) {
      if (!a) return;
      const osc = this.ctx.createOscillator(), cents = this.gain(0, []), speed = this.gain(0, []);
      osc.frequency.value = 5.5;
      osc.connect(cents);
      osc.connect(speed);
      cents.connect(this.bus);
      for (const b of this.bodies) if (b.bend) speed.connect(b.bend.gain);
      osc.start(t);
      this.vib = { osc, cents, speed };
    }
    this.vib.cents.gain.setTargetAtTime(a * 50, t, 0.02);
    this.vib.speed.gain.setTargetAtTime(a * 0.029, t, 0.02);
  }

  dispose(): void {
    for (const b of this.bodies) {
      for (const s of [...b.sources]) { try { s.node.onended = null; s.node.stop(); } catch {} s.free(); }
      for (const n of b.all) { try { (n as ConstantSourceNode).stop?.(); } catch {} try { n.disconnect(); } catch {} }
    }
    this.bodies = [];
    this.solo = null;
    for (const n of [this.bendNode, this.vib?.osc]) { try { n?.stop(); n?.disconnect(); } catch {} }
    for (const n of [this.vib?.cents, this.vib?.speed, this.bus, this.out]) { try { n?.disconnect(); } catch {} }
  }
}
