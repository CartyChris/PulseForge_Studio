/** Notes and numbers as text, both ways. */
import { midiToName } from "../../../shared/time";

/** "A4", or "A4 +12" when it sits between keys (cents). */
export function noteOf(hz: number): string {
  const midi = 69 + 12 * Math.log2(hz / 440), near = Math.round(midi), cents = Math.round((midi - near) * 100);
  return midiToName(near) + (Math.abs(cents) >= 5 ? ` ${cents > 0 ? "+" : "−"}${Math.abs(cents)}` : "");
}
export const hzText = (hz: number): string => (hz >= 10000 ? `${(hz / 1000).toFixed(1)}k` : hz >= 1000 ? `${(hz / 1000).toFixed(2)}k` : hz >= 100 ? String(Math.round(hz)) : hz.toFixed(1));

/** Read a typed number: "1.2k", "-3 dB", "3,5". Null when there is no number in it. */
export function parseNumber(text: string): number | null {
  const m = /^\s*([+\-−]?)\s*(\d+(?:[.,]\d+)?|[.,]\d+)\s*(k)?/i.exec(text);
  if (!m) return null;
  return Number(m[2]!.replace(",", ".")) * (m[3] ? 1000 : 1) * (m[1] && m[1] !== "+" ? -1 : 1);
}
