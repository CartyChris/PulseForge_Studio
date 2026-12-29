/** "Randomize" for one row: a part that suits the drum, taken from a whole Beat Brain beat. */
import type { Step } from "../../../shared/project";
import { euclideanPattern } from "../../../shared/time";
import { BRAIN_STYLES, ROLE_NAMES, generateBeat, type BrainStyle } from "../../engine/beat-brain";

type BrainRole = (typeof ROLE_NAMES)[number];
const LIKE: Record<string, BrainRole> = {
  "kick-808": "kick", rimshot: "clap", snap: "clap", shaker: "hat-closed", tambourine: "hat-closed", ride: "hat-closed", crash: "hat-open",
};
/** styles that put their backbeat on the other hand: house claps where boom bap snares */
const PARTNER: Partial<Record<BrainRole, BrainRole>> = { snare: "clap", clap: "snare" };

export function randomRow(role: string, lengthSteps: number, seed: number, style: BrainStyle = "boom-bap"): Step[] {
  const want = LIKE[role] ?? ((ROLE_NAMES as readonly string[]).includes(role) ? (role as BrainRole) : "perc");
  const out: Step[] = [];
  for (let base = 0; base < lengthSteps; base += 64) {
    const n = Math.min(64, Math.max(16, Math.ceil((lengthSteps - base) / 16) * 16));
    const s = (seed + base * 7919) >>> 0;
    const grid = generateBeat(BRAIN_STYLES.indexOf(style), n, s, 35 + (s % 45), 30 + ((s >>> 7) % 60), 24);
    const row = (r: BrainRole) => [...grid.subarray(ROLE_NAMES.indexOf(r) * n, (ROLE_NAMES.indexOf(r) + 1) * n)];
    let vel = row(want);
    const room = Math.min(n, lengthSteps - base);
    // a hit in the first bar: the fill at the end alone isn't a part
    const isPart = () => vel.slice(0, Math.min(16, room)).some(Boolean);
    if (PARTNER[want] && !isPart()) vel = row(PARTNER[want]!);
    if (!isPart()) { // some styles leave a part out altogether: give it a light, even rhythm
      const pulses = Math.max(1, Math.round((room / 16) * (want === "perc" ? 3 + (s % 3) : 2)));
      vel = euclideanPattern(room, pulses, PARTNER[want] ? 5 : want === "perc" ? s % 4 : 3).map((on, i) => (on ? 70 + ((s >>> (i % 16)) % 30) : 0));
    }
    vel.forEach((v, i) => { if (v > 0 && base + i < lengthSteps) out.push({ index: base + i, velocity: Math.round((v / 127) * 100) / 100, probability: 1, micro: 0 }); });
  }
  return out;
}
