/** A plucked string (Karplus-Strong), worked out sample by sample so every pitch is in tune and equally loud. */
import { mulberry32 } from "./dsp";

export interface PluckTone { brightness: number; damping: number; pick: number }

export function pluckString(freq: number, rate: number, tone: PluckTone): Float32Array {
  const soft = 0.04 + 0.42 * (1 - tone.brightness); // how much the string's own filter blurs each trip
  const period = rate / freq;
  const n = Math.max(2, Math.floor(period - soft - 0.1));
  const frac = period - soft - n;
  const allpass = (1 - frac) / (1 + frac);
  // seconds to fade by 60 dB: long low strings, but high ones still sing
  const ring = Math.min(8, (12 / -Math.log(0.999 - tone.damping * 0.12) / freq) * Math.pow(Math.max(1, freq / 220), 0.5));
  const loss = Math.pow(0.001, 1 / (ring * freq));
  const out = new Float32Array(Math.ceil(rate * Math.min(8, ring * 1.1 + 0.05)));

  // the pick: one trip of noise, duller for a softer pick, plucked a fifth of the way along the string
  const rng = mulberry32(Math.round(freq * 100));
  const line = new Float32Array(n);
  const open = 0.12 + 0.88 * tone.pick;
  let a = 0, b = 0;
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < n; i++) { a += open * ((pass ? line[i]! : rng() * 2 - 1) - a); line[i] = a; }
  const raw = line.slice(), gap = Math.max(1, Math.round(n / 5));
  let mean = 0;
  for (let i = 0; i < n; i++) { line[i] = raw[i]! - 0.8 * raw[(i - gap + n) % n]!; mean += line[i]! / n; }
  for (let i = 0; i < n; i++) line[i]! -= mean;

  let at = 0, lastIn = 0, lastB = 0, lastAp = 0, peak = 0;
  for (let i = 0; i < out.length; i++) {
    const x = line[at]!;
    out[i] = x;
    if (Math.abs(x) > peak) peak = Math.abs(x);
    b = loss * ((1 - soft) * x + soft * lastIn);
    lastIn = x;
    const y = allpass * (b - lastAp) + lastB;
    lastB = b;
    lastAp = y;
    line[at] = y;
    at = at + 1 === n ? 0 : at + 1;
  }
  const g = peak ? 0.7 / peak : 0, fade = Math.min(out.length, Math.round(rate * 0.01));
  for (let i = 0; i < out.length; i++) out[i]! *= g * Math.min(1, (out.length - 1 - i) / fade);
  return out;
}
