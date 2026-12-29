/**
 * One place in a mixer channel's effect chain. It holds the effect and everything around it: bypass and dry/wet as
 * short crossfades (no graph rebuild, so nothing clicks or drops out), parameters that follow the tempo, and the
 * song position for effects that move with the bar. An effect that can't be built just lets the sound through.
 */
import * as Tone from "tone";
import type { EffectInstance, Project } from "../../../shared/project";
import { secondsToTicks, ticksPerBar } from "../../../shared/time";
import { EFFECT_DEFS, type EffectNode, type FxClock } from "../effects";
import { effectiveParams, SYNC_PARAM } from "./notes";
import { latencyOf } from "./latency";
import { ECHO_GLIDE, glide } from "./glide";

const FADE = 0.02;

export interface EffectSlot {
  input: Tone.Gain;
  output: Tone.Gain;
  /** apply whatever changed between two versions of the effect (and the tempo) */
  update(was: EffectInstance, now: EffectInstance, wasBpm: number, bpm: number): void;
  set(key: string, value: number, time?: number, ramp?: number): void;
  sync(clock: FxClock): void;
  /** spectrum taps before and after, made on first use */
  taps(): { pre: AnalyserNode; post: AnalyserNode; sampleRate: number };
  dispose(): void;
}

const defaultsOf = (fx: EffectInstance) => Object.fromEntries(EFFECT_DEFS[fx.type].params.map((p) => [p.key, p.default]));

export function createSlot(first: EffectInstance, firstBpm: number): EffectSlot {
  const ctx = Tone.getContext();
  /** an export may have made its own context current: whatever we create belongs to ours */
  const here = <T>(fn: () => T): T => {
    const current = Tone.getContext();
    if (current === ctx) return fn();
    Tone.setContext(ctx);
    try { return fn(); } finally { Tone.setContext(current); }
  };
  const defaults = defaultsOf(first);
  /** `bpm`: the tempo a synced time or speed is set to, which an automated tempo moves away from the song's own */
  let fx = first, bpm = firstBpm;
  let clock: FxClock | null = null;
  let node: EffectNode | null = null;
  let retire: ReturnType<typeof setTimeout> | null = null;
  const input = new Tone.Gain(1), output = new Tone.Gain(1), wet = new Tone.Gain(0), dry = new Tone.Gain(1), late = new Tone.Delay(0, 0.1);
  late.connect(dry);
  dry.connect(output);
  wet.connect(output);
  input.connect(late);
  let ownDry: Tone.ToneAudioNode | null = null;

  const amount = () => (fx.enabled && node ? Math.min(1, Math.max(0, fx.mix ?? 1)) : 0);
  const level = (time?: number, ramp = FADE) => { glide(wet.gain, amount(), time, ramp); glide(dry.gain, 1 - amount(), time, ramp); };
  const build = () => {
    if (retire) { clearTimeout(retire); retire = null; }
    if (node) return;
    try { node = EFFECT_DEFS[fx.type].create(effectiveParams(fx, defaults, bpm)); } catch (err) {
      console.warn(`[pulseforge] effect ${fx.type} could not start, passing the sound through:`, err);
      return;
    }
    input.connect(node.input);
    node.output.connect(wet);
    // an effect that shifts phase hands over its own untouched copy; one that is late has the dry side wait for it
    if (node.dry) { ownDry = node.dry; input.disconnect(late); ownDry.connect(late); }
    late.delayTime.value = latencyOf(fx.type, ctx.sampleRate);
    if (clock) { // switched on part-way through: where the song is now, not where it was when we last heard
      const time = Math.max(clock.time, Tone.now());
      node.sync?.({ ...clock, time, tick: clock.tick + secondsToTicks(time - clock.time, clock.bpm) });
    }
  };
  const unbuild = () => {
    retire = null;
    if (!node || fx.enabled) return;
    try { input.disconnect(node.input); } catch { /* not connected */ }
    if (ownDry) { ownDry.disconnect(late); input.connect(late); ownDry = null; }
    late.delayTime.value = 0;
    node.dispose();
    node = null;
  };
  if (fx.enabled) { build(); wet.gain.value = amount(); dry.gain.value = 1 - amount(); }

  let analysers: ReturnType<EffectSlot["taps"]> | null = null;
  const set = (key: string, value: number, time?: number, ramp?: number) => {
    if (key === "mix") { fx = { ...fx, mix: value }; level(time, ramp); return; }
    try { node?.set(key, value, time, ramp); } catch { /* this one can't change while running */ }
  };
  return {
    input, output,
    set: (key, value, time, ramp) => here(() => set(key, value, time, ramp)),
    update: (was, now, wasBpm, nextBpm) => here(() => {
      const before = effectiveParams(was, defaults, bpm);
      fx = now;
      if (bpm === wasBpm) bpm = nextBpm;
      if (now.enabled && !node) build();
      else if (now.enabled) {
        if (retire) { clearTimeout(retire); retire = null; }
        // keys gone from the song (undo back to "never touched") return to their default
        for (const [k, v] of Object.entries(effectiveParams(now, defaults, bpm))) if (before[k] !== v) set(k, v);
      }
      if (was.enabled !== now.enabled || was.mix !== now.mix) level();
      if (was.enabled && !now.enabled && !retire) retire = setTimeout(() => here(unbuild), 250); // after the fade, stop paying for it
    }),
    sync: (next) => here(() => {
      clock = next;
      node?.sync?.(next);
      if (next.bpm === bpm) return;
      const before = effectiveParams(fx, defaults, bpm), key = SYNC_PARAM[fx.type];
      bpm = next.bpm;
      const now = effectiveParams(fx, defaults, bpm);
      if (key && now[key] !== before[key]) set(key, now[key]!, next.time, key === "time" ? ECHO_GLIDE : FADE);
    }),
    taps: () => {
      if (!analysers) {
        const raw = ctx.rawContext as unknown as AudioContext;
        const tap = (from: Tone.Gain) => {
          const a = raw.createAnalyser();
          a.fftSize = 4096;
          a.smoothingTimeConstant = 0.8;
          a.minDecibels = -96;
          a.maxDecibels = -6;
          Tone.connect(from, a);
          return a;
        };
        analysers = { pre: tap(input), post: tap(output), sampleRate: raw.sampleRate };
      }
      return analysers;
    },
    dispose: () => {
      if (retire) clearTimeout(retire);
      if (analysers) { analysers.pre.disconnect(); analysers.post.disconnect(); }
      node?.dispose();
      for (const n of [input, output, wet, dry, late]) { try { n.dispose(); } catch { /* already gone */ } }
    },
  };
}

type Strips = Map<string, { effects: EffectSlot[] }>;

/** Tell every bar-locked effect where the song is at `time` (`tick` null = the transport stopped). */
export function syncEffects(mixer: Strips, project: Pick<Project, "bpm" | "timeSignature">, tick: number | null, time: number): void {
  const clock: FxClock = { playing: tick !== null, tick: tick ?? 0, time, bpm: project.bpm, bar: ticksPerBar(project.timeSignature) };
  for (const strip of mixer.values()) for (const slot of strip.effects) slot.sync(clock);
}

/** The same, read off the running transport. A seek only lands on the next whole tick, so read a little ahead and count back. */
export function syncToTransport(mixer: Strips, project: Pick<Project, "bpm" | "timeSignature">): void {
  const now = Tone.now(), ahead = 0.05;
  syncEffects(mixer, project, Tone.getTransport().getTicksAtTime(now + ahead) - secondsToTicks(ahead, project.bpm), now);
}
