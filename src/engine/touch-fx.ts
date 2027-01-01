/**
 * Touch effects on the whole mix, played with a finger (public/worklets/touch-fx.js). They sit beside the master, not in
 * it: the worklet hears the mix and adds only what it changes, so an untouched pad leaves the song as it is. Live only,
 * like the speaker checks: an export never has them, unless you record what you play into a sample of its own.
 */
import * as Tone from "tone";

export type TouchMode = "filter" | "repeat" | "echo" | "space" | "gate" | "crush" | "jet" | "stop";

export interface TouchInfo { id: TouchMode; name: string; hint: string; /** what left-right and up-down do */ across: string; up: string; /** names of the columns, where the pad snaps to musical steps */ steps?: string[] }
export const TOUCH_MODES: TouchInfo[] = [
  { id: "filter", name: "Filter", hint: "Left: muffled. Right: thin. Up: it whistles", across: "low · open · high", up: "resonance" },
  { id: "repeat", name: "Repeat", hint: "Catches the last beat and stutters it. Up or down bends the pitch", across: "how short", up: "pitch", steps: ["1/4", "1/8", "1/16", "1/32", "1/64"] },
  { id: "echo", name: "Echo", hint: "Throw a word or a snare into it and let go: it rings on, in time", across: "how far apart", up: "how long", steps: ["1/16", "1/8", "3/16", "1/4", "3/8"] },
  { id: "space", name: "Space", hint: "Everything drifts off into a huge room, then clears when you let go", across: "dark · bright", up: "how big" },
  { id: "gate", name: "Chop", hint: "Cuts the whole beat into steps", across: "how fast", up: "how deep", steps: ["1/8", "1/16", "1/32", "1/64"] },
  { id: "crush", name: "Crush", hint: "Old sampler to broken toy", across: "sample rate", up: "bits" },
  { id: "jet", name: "Jet", hint: "A plane passing overhead: sweep it by hand", across: "sweep", up: "how sharp" },
  { id: "stop", name: "Tape stop", hint: "Hold and the record grinds to a halt. Let go and it is back on the beat", across: "slow · sudden", up: "how dull" },
];

type FromWorklet = { idle?: boolean; l?: Float32Array; r?: Float32Array; done?: boolean };
type ToWorklet = { mode?: TouchMode; on?: boolean; x?: number; y?: number; bpm?: number; beat?: number; frame?: number; take?: boolean };
/** where the music is right now */
export interface BeatClock { bpm: number; beat: number }

/** ten minutes of stereo is some 200 MB: enough for any song */
export const MAX_TAKE_SEC = 600;

export class TouchFxPath {
  private node: AudioWorkletNode | null = null;
  private loading: Promise<boolean> | null = null;
  private clock: ReturnType<typeof setInterval> | null = null;
  private held = false;
  private take: { l: Float32Array[]; r: Float32Array[]; n: number; done?: (v: Float32Array[]) => void } | null = null;
  constructor(private from: () => Tone.Gain | null, private to: () => Tone.Gain | null, private where: () => BeatClock) {}

  /** Fetched with the pad, not with the studio. false: this browser has no audio worklets. */
  load(): Promise<boolean> {
    return (this.loading ??= (async () => {
      const from = this.from(), to = this.to(), ctx = Tone.getContext();
      if (!from || !to) { this.loading = null; return false; }
      try {
        await (ctx.rawContext as unknown as { audioWorklet: { addModule(url: string): Promise<void> } }).audioWorklet.addModule(`${import.meta.env.BASE_URL}worklets/touch-fx.js`);
        const node = ctx.createAudioWorkletNode("pf-touch-fx", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: "explicit" });
        node.port.onmessage = (e: MessageEvent<FromWorklet>) => this.heard(e.data);
        Tone.connect(from, node as unknown as Tone.ToneAudioNode);
        Tone.connect(node as unknown as Tone.ToneAudioNode, to);
        this.node = node;
        return true;
      } catch (err) {
        console.warn("[pulseforge] touch effects need AudioWorklet:", err);
        this.loading = null;
        return false;
      }
    })());
  }

  private send(m: ToWorklet): void { this.node?.port.postMessage(m); }
  private sync(): void { this.send({ ...this.where(), frame: Math.round(Tone.getContext().rawContext.currentTime * Tone.getContext().sampleRate) }); }

  press(mode: TouchMode, x: number, y: number): void {
    this.sync();
    this.send({ mode, x, y, on: true });
    this.held = true;
    // the tempo may move, and a loop jumps back: keep the steps on the beat for as long as the finger is down
    this.clock ??= setInterval(() => this.sync(), 200);
  }
  move(x: number, y: number): void { this.send({ x, y }); }
  release(): void {
    if (!this.held) return;
    this.held = false;
    this.send({ on: false });
    if (this.clock) { clearInterval(this.clock); this.clock = null; }
  }

  // ── recording what comes out ──
  get recording(): boolean { return !!this.take; }
  get recordedSec(): number { return (this.take?.n ?? 0) / Tone.getContext().sampleRate; }
  startTake(): void { if (!this.node || this.take) return; this.take = { l: [], r: [], n: 0 }; this.send({ take: true }); }
  /** the sound as it left the master, left and right; empty when nothing was recorded */
  stopTake(): Promise<Float32Array[]> {
    const t = this.take;
    if (!t) return Promise.resolve([]);
    return new Promise((done) => { t.done = done; this.send({ take: false }); });
  }
  private heard(m: FromWorklet): void {
    const t = this.take;
    if (!t) return;
    if (m.l && m.r && t.n < MAX_TAKE_SEC * Tone.getContext().sampleRate) { t.l.push(m.l); t.r.push(m.r); t.n += m.l.length; }
    if (!m.done) return;
    this.take = null;
    const join = (parts: Float32Array[]) => { const a = new Float32Array(t.n); let at = 0; for (const p of parts) { a.set(p, at); at += p.length; } return a; };
    t.done?.(t.n ? [join(t.l), join(t.r)] : []);
  }
}
