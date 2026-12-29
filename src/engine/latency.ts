/** How much time the audio gets to prepare: less is snappier, more survives a busy or slow machine. */
import * as Tone from "tone";
import { withListener } from "./listener";

export type Latency = "fast" | "safe" | "safest";
export const LATENCIES: Record<Latency, { name: string; hint: string; lookAhead: number; latencyHint: AudioContextLatencyCategory }> = {
  fast: { name: "Quick", hint: "Pads and keys answer at once. Best on most computers.", lookAhead: 0.05, latencyHint: "interactive" },
  safe: { name: "Steady", hint: "A little more delay, fewer crackles.", lookAhead: 0.12, latencyHint: "balanced" },
  safest: { name: "Safest", hint: "For big songs or older machines. Playing live feels late.", lookAhead: 0.25, latencyHint: "playback" },
};
const KEY = "pf_latency";

export function readLatency(): Latency {
  try { const v = localStorage.getItem(KEY); if (v && Object.hasOwn(LATENCIES, v)) return v as Latency; } catch { /* private mode */ }
  return "fast";
}

/** The scheduling part applies right away; the sound card part the next time the studio opens. */
export function setLatency(v: Latency): void {
  try { localStorage.setItem(KEY, v); } catch { /* private mode */ }
  if (Tone.getContext().state === "running") Tone.getContext().lookAhead = LATENCIES[v].lookAhead;
}

/**
 * Before the first sound: open the audio output with the chosen setting. It is the browser's own context, as exports
 * use: the wrapper Tone makes looks for loops along every path behind a node each time something is connected, so
 * each note of a song with a few effects took milliseconds of the page's time, and adding an effect took seconds.
 */
export function applyLatency(): void {
  const { lookAhead, latencyHint } = LATENCIES[readLatency()];
  if (typeof AudioContext !== "undefined") {
    const first = Tone.getContext(); // made when the page loaded
    Tone.setContext(new Tone.Context(withListener(new AudioContext({ latencyHint })) as never));
    if (first instanceof Tone.Context) first.clockSource = "offline"; // it never plays: its clock can rest
  }
  Tone.getContext().lookAhead = lookAhead;
}
