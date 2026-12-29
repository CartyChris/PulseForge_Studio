/** How much time the audio gets to prepare: less is snappier, more survives a busy or slow machine. */
import * as Tone from "tone";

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

/** Before the first sound: open the audio output with the chosen setting. */
export function applyLatency(): void {
  const { lookAhead, latencyHint } = LATENCIES[readLatency()];
  if (latencyHint !== "interactive") Tone.setContext(new Tone.Context({ latencyHint, lookAhead }));
  Tone.getContext().lookAhead = lookAhead;
}
