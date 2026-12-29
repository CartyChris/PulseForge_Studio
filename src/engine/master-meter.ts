/**
 * What the master sounds like in numbers: BS.1770 loudness, true peak, correlation and audio-thread load,
 * measured in an AudioWorklet (public/worklets/loudness-processor.js) on the song's own output, before the
 * monitor checks. Pauses with the transport and starts over when the song plays from the top.
 */
import * as Tone from "tone";
import "../../public/worklets/loudness-processor.js"; // plain JS shared with the audio thread; leaves its classes in pfLoudness

export interface LoudnessReading {
  /** tenths of a second measured so far */
  blocks: number;
  /** LUFS over 0.4 s, 3 s, and the whole (gated) play-through; -Infinity until there is enough sound */
  momentary: number;
  shortTerm: number;
  integrated: number;
  maxShort: number;
  /** loudness range, LU */
  range: number;
  /** +1 both sides alike, 0 unrelated, -1 opposite */
  correlation: number;
  truePeakDb: number;
  samplePeakDb: number;
  crestDb: number;
}
interface Meter {
  process(left: Float32Array, right: Float32Array, from?: number, to?: number): void;
  read(): LoudnessReading;
  takeLevels(): { peak: number[]; rms: number[] };
  reset(): void;
}
export const { LoudnessMeter, TruePeak, LoadEstimator } = (globalThis as unknown as { pfLoudness: {
  LoudnessMeter: new (rate: number) => Meter;
  TruePeak: new () => { step(x: number): number };
  LoadEstimator: new (rate: number, hardware: number) => { tick(ms: number, frame: number): boolean; load: number | null; dropouts: number };
} }).pfLoudness;

/** Whole-file loudness, a second of audio at a time so the page stays responsive. */
export async function measureLoudness(channels: readonly Float32Array[], rate: number, onProgress?: (share: number) => void): Promise<LoudnessReading> {
  const meter = new LoudnessMeter(rate), left = channels[0]!, right = channels[1] ?? left;
  for (let at = 0; at < left.length; at += rate) {
    meter.process(left, right, at, Math.min(left.length, at + rate));
    onProgress?.(at / left.length);
    await new Promise((r) => setTimeout(r, 0));
  }
  return meter.read();
}

export interface LiveReading extends LoudnessReading { peak: number[]; rms: number[]; measuring: boolean }
export interface MasterTaps { fine: AnalyserNode; left: AnalyserNode; right: AnalyserNode; rate: number }
export const HISTORY_BLOCKS = 600; // 60 s

class MasterMeter {
  /** newest numbers, or null before the first play */
  now: LiveReading | null = null;
  /** short-term and momentary loudness for the last minute, newest last */
  history: { short: number; momentary: number }[] = [];
  /** 0–1, or null when this browser gives no way to tell */
  load: number | null = null;
  dropouts = 0;
  /** false when the browser has no AudioWorklet: live loudness can't be shown */
  available = true;
  /** called when the audio thread can't keep up */
  onStruggling: (() => void) | null = null;
  private node: AudioWorkletNode | null = null;
  private tap: AudioNode | null = null;
  private raw: AudioContext | null = null;
  private taps: MasterTaps | null = null;
  private listeners = new Set<(r: LiveReading) => void>();
  private hot = 0;
  private drops: number[] = [];
  private wired: object | null = null;

  async attach(master: Tone.Gain): Promise<void> {
    const ctx = Tone.getContext(), transport = Tone.getTransport();
    this.raw = ctx.rawContext as unknown as AudioContext;
    this.tap = master.output as unknown as AudioNode;
    try {
      await this.raw.audioWorklet.addModule(`${import.meta.env.BASE_URL}worklets/loudness-processor.js`);
      this.node = ctx.createAudioWorkletNode("pf-loudness", {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: "explicit",
        processorOptions: { hardware: Math.round((this.raw.baseLatency || 0) * this.raw.sampleRate) },
      });
      this.node.port.onmessage = (e) => this.take(e.data);
      master.connect(this.node as unknown as Tone.ToneAudioNode);
      const silent = new Tone.Gain(0); // a worklet that feeds nothing is never run
      Tone.connect(this.node as unknown as Tone.ToneAudioNode, silent);
      silent.connect(Tone.getDestination());
    } catch (err) {
      console.warn("[pulseforge] live loudness needs AudioWorklet:", err);
      this.available = false;
      return;
    }
    if (this.wired === transport) return;
    this.wired = transport;
    const run = (on: boolean, time: number, fresh = false) => this.node?.port.postMessage({ type: "run", on, time, fresh });
    transport.on("start", (time: number) => run(true, time, transport.getTicksAtTime(time) < 1));
    transport.on("stop", (time: number) => run(false, time));
    transport.on("pause", (time: number) => run(false, time));
    ctx.on("statechange", () => this.node?.port.postMessage({ type: "awake" }));
    this.watchCapacity();
  }

  /** Chrome can report the real load; it replaces the estimate. */
  private watchCapacity(): void {
    const raw = this.raw as unknown as { renderCapacity?: any; _nativeAudioContext?: any; _nativeContext?: any };
    const cap = raw.renderCapacity ?? raw._nativeAudioContext?.renderCapacity ?? raw._nativeContext?.renderCapacity;
    if (!cap?.start) return;
    try {
      cap.addEventListener("update", (e: { averageLoad: number; underrunRatio: number }) => { this.exact = true; this.busy(e.averageLoad, this.dropouts + (e.underrunRatio > 0 ? 1 : 0)); });
      cap.start({ updateInterval: 1 });
    } catch { /* keep the estimate */ }
  }
  private exact = false;

  private take(d: LiveReading | { load: number | null; dropouts: number }): void {
    if ("load" in d) { if (!this.exact) this.busy(d.load, d.dropouts); return; }
    if (!this.now || d.blocks < this.now.blocks) this.history = [];
    if (d.blocks !== (this.now?.blocks ?? 0) && d.blocks >= 4) {
      this.history.push({ short: d.shortTerm, momentary: d.momentary });
      if (this.history.length > HISTORY_BLOCKS) this.history.shift();
    }
    this.now = d;
    for (const fn of this.listeners) fn(d);
  }

  private busy(load: number | null, dropouts: number): void {
    this.load = load;
    const t = performance.now();
    for (let i = this.dropouts; i < dropouts; i++) this.drops.push(t);
    this.drops = this.drops.filter((x) => t - x < 10_000);
    this.dropouts = dropouts;
    this.hot = load !== null && load > 0.85 ? this.hot + 1 : 0;
    if ((this.hot >= 3 || this.drops.length >= 3) && Tone.getTransport().state === "started") this.onStruggling?.();
  }

  subscribe(fn: (r: LiveReading) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** measure from here on */
  reset(): void {
    this.history = [];
    this.now = null;
    this.node?.port.postMessage({ type: "reset" });
  }

  /** a fine spectrum of the master and both sides' waveforms; null until the engine runs */
  analysers(): MasterTaps | null {
    if (!this.raw || !this.tap) return null;
    if (!this.taps) {
      const [fine, left, right] = [8192, 2048, 2048].map((size) => { const a = this.raw!.createAnalyser(); a.fftSize = size; return a; }) as [AnalyserNode, AnalyserNode, AnalyserNode];
      fine.smoothingTimeConstant = 0.7;
      const split = this.raw.createChannelSplitter(2);
      this.tap.connect(fine);
      this.tap.connect(split);
      split.connect(left, 0);
      split.connect(right, 1);
      this.taps = { fine, left, right, rate: this.raw.sampleRate };
    }
    return this.taps;
  }
}

export const masterMeter = new MasterMeter();
