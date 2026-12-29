/**
 * Forge, the studio's own wavetable synth: this side only sends notes and numbers, all sound is made in
 * public/worklets/forge-synth.js. The same file drives live playback and offline export.
 */
import * as Tone from "tone";
import type { InstrumentInstance, SynthEngine } from "../instruments";
import { isOfflineContext } from "../sampler";
import { completeForgeParams, FORGE_PARAMS } from "./params";

export interface ForgeEvent { t: "on" | "off" | "glide" | "bend" | "wheel" | "press" | "set" | "tempo" | "panic"; frame?: number; id?: number; midi?: number; vel?: number; pan?: number; dur?: number; x?: number; p?: Record<string, number> }
/** what is moving inside the newest note, for the panel */
export interface ForgeNow { on: boolean; posA: number; posB: number; cut: number; env: number[]; lfo: number[]; lph: number[]; voices: number }

export interface ForgeInstance extends InstrumentInstance {
  attack(midi: number, time: number, velocity: number): void;
  release(midi: number, time: number): void;
  bend(semitones: number, time?: number): void;
  mod(amount: number, time?: number): void;
  pressure(amount: number, time?: number): void;
  /** newest reading, null until something plays; reading it keeps the feed on for a second */
  now(): ForgeNow | null;
}

const ready = new WeakSet<object>();

/** Load the worklet into the current context. Await before building a graph that has a Forge in it. */
export async function loadForge(): Promise<void> {
  const raw = Tone.getContext().rawContext as unknown as { audioWorklet?: { addModule(url: string): Promise<void> } };
  if (ready.has(raw)) return;
  try {
    await raw.audioWorklet!.addModule(`${import.meta.env.BASE_URL}worklets/forge-synth.js`);
    ready.add(raw);
  } catch (err) {
    console.warn("[pulseforge] Forge needs AudioWorklet, playing a simpler synth instead:", err);
  }
}
export const usesForge = (project: { channels: { instrument: { type: string } }[] }): boolean =>
  project.channels.some((c) => c.instrument.type === "synth" && (c.instrument as { synthId?: string }).synthId === FORGE_ID);
/** false once a live context has tried and failed: the panel says so in one line */
export const forgeAvailable = (): boolean => ready.has(Tone.getContext().rawContext);

export const FORGE_ID = "forge";

/** The engine a patch falls back to where worklets are missing. */
export function forgeStandIn(p: Record<string, number>): string {
  if (p.mode! > 0 && (p.subLevel! > 0.2 || p.f1Cut! < 1200)) return "bass-synth";
  if (p.e1A! > 0.25) return "pad-warm-analog";
  if (p.e1S! < 0.15) return "pluck";
  return "supersaw-chords";
}

/**
 * Offline rendering queues every note first and renders afterwards, all in one go. A message still on its way
 * when rendering starts would be a missing note, so the render is held until the synth says it has them.
 */
const waiting = new WeakMap<object, (() => Promise<void>)[]>();
function beforeOfflineRender(raw: object, job: () => Promise<void>): void {
  const jobs = waiting.get(raw);
  if (jobs) { jobs.push(job); return; }
  const list = [job];
  waiting.set(raw, list);
  const ctx = raw as { startRendering(): Promise<AudioBuffer> };
  const start = ctx.startRendering.bind(ctx);
  ctx.startRendering = async () => { await Promise.all(list.map((j) => j())); return start(); };
}

function createForge(given: Record<string, number>, standIn: (presetId: string) => InstrumentInstance): InstrumentInstance {
  const params = completeForgeParams(given);
  const ctx = Tone.getContext(), raw = ctx.rawContext as unknown as object;
  if (!ready.has(raw)) return standIn(forgeStandIn(params));
  const offline = isOfflineContext(ctx), transport = Tone.getTransport();
  let bpm = transport.bpm.value;
  let node: AudioWorkletNode;
  try {
    node = ctx.createAudioWorkletNode("pf-forge", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { params, bpm, offline } });
  } catch (err) {
    console.warn("[pulseforge] Forge could not start, playing a simpler synth instead:", err);
    return standIn(forgeStandIn(params));
  }
  const output = new Tone.Gain(1);
  Tone.connect(node as unknown as Tone.ToneAudioNode, output);

  let latest: ForgeNow | null = null, watchedUntil = 0, nextId = 1, bendRange = params.bendRange!;
  const queued: ForgeEvent[] = [];
  let arrived: (() => void) | null = null;
  node.port.onmessage = ({ data }) => {
    if (data.ack) arrived?.();
    if (data.now) { latest = data.now; if (performance.now() > watchedUntil && watchedUntil) { watchedUntil = 0; node.port.postMessage({ watch: false }); } }
  };
  if (offline) beforeOfflineRender(raw, () => new Promise<void>((done) => {
    const late = setTimeout(done, 3000); // a browser that only answers while rendering still gets them in order
    arrived = () => { clearTimeout(late); done(); };
    node.port.postMessage({ events: queued, ack: 1 });
  }));

  const frame = (time?: number) => (time === undefined ? undefined : Math.max(0, Math.round(time * ctx.sampleRate)));
  const send = (...events: ForgeEvent[]) => {
    if (offline) { queued.push(...events); return; }
    if (transport.bpm.value !== bpm) { bpm = transport.bpm.value; node.port.postMessage({ bpm }); }
    node.port.postMessage({ events });
  };
  const inst: ForgeInstance = {
    triggerAttackRelease(midi: number, durSec: number, time: number, velocity: number, opts?: { pan?: number; glides?: { at: number; dur: number; midi: number }[] }) {
      const id = nextId++;
      send(
        { t: "on", frame: frame(time), id, midi, vel: velocity, pan: opts?.pan ?? 0 },
        ...(opts?.glides ?? []).map((g): ForgeEvent => ({ t: "glide", frame: frame(time + g.at), id, midi: g.midi, dur: g.dur })),
        { t: "off", frame: frame(time + Math.max(0.005, durSec)), id },
      );
    },
    attack: (midi, time, vel) => send({ t: "on", frame: frame(time), id: nextId++, midi, vel, pan: 0 }),
    release: (midi, time) => send({ t: "off", frame: frame(time), midi }),
    releaseAll: (time, fade) => { if ((offline || fade !== undefined) && time !== undefined) { send({ t: "panic", frame: frame(time) }); return; } if (offline) return; if (time === undefined || time <= ctx.currentTime + 0.06) node.port.postMessage({ releaseAll: 1 }); else setTimeout(() => node.port.postMessage({ releaseAll: 1 }), (time - ctx.currentTime) * 1000); },
    bend: (semitones, time) => send({ t: "bend", frame: frame(time), x: Math.max(-bendRange, Math.min(bendRange, semitones)) }),
    mod: (x, time) => send({ t: "wheel", frame: frame(time), x }),
    tempo: (x, time) => send({ t: "tempo", frame: frame(time), x }),
    pressure: (x, time) => send({ t: "press", frame: frame(time), x }),
    set(p: Record<string, number>, time?: number) {
      const known = Object.fromEntries(Object.entries(p).filter(([k, v]) => k in params && Number.isFinite(v)));
      Object.assign(params, known);
      bendRange = params.bendRange!;
      const clean = completeForgeParams(params);
      const changed = Object.fromEntries(Object.keys(known).map((k) => [k, clean[k]!]));
      if (offline || time !== undefined) send({ t: "set", frame: frame(time) ?? 0, p: changed });
      else node.port.postMessage({ set: changed });
    },
    now() {
      if (offline) return null;
      if (!watchedUntil) node.port.postMessage({ watch: true });
      watchedUntil = performance.now() + 1000;
      return latest;
    },
    connect: (dest) => { output.connect(dest as Tone.ToneAudioNode); },
    dispose() {
      node.port.postMessage({ dispose: 1 });
      node.port.onmessage = null;
      try { node.disconnect(); } catch {}
      output.dispose();
    },
    output,
  };
  return inst;
}

export const forgeEngine = (standIn: (presetId: string) => InstrumentInstance): SynthEngine => ({
  id: FORGE_ID, name: "Forge", params: FORGE_PARAMS, create: (p) => createForge(p, standIn),
});
