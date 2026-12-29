/**
 * The last stretch between the master and your ears: song or reference (A/B), mono, side only, speaker
 * simulations and dim. Only the live output passes through here. Exports, recordings, the visualizer and the
 * loudness meter all take their sound before it.
 */
import * as Tone from "tone";
import { create } from "zustand";

export type Listen = "stereo" | "mono" | "side";
export type Speaker = "phone" | "car" | "club";
export interface MonitorState { listen: Listen; speaker: Speaker | null; dim: boolean; source: "song" | "reference" }

export const SPEAKERS: Record<Speaker, { name: string; hint: string }> = {
  phone: { name: "phone speaker", hint: "No bass at all, one small speaker: does the beat still make sense?" },
  car: { name: "small speaker", hint: "A car door or a kitchen radio: boomy low mids, no deep bass" },
  club: { name: "club sub", hint: "A big system: everything below 90 Hz much louder, and in mono" },
};
const PLAIN: MonitorState = { listen: "stereo", speaker: null, dim: false, source: "song" };

/** Never stored: opening the studio always starts with the plain sound. */
export const useMonitor = create<MonitorState & { set(patch: Partial<MonitorState>): void; clear(): void }>((set) => ({
  ...PLAIN,
  set: (patch) => set(patch),
  clear: () => set(PLAIN),
}));

/** What is changed about the sound right now, in words; empty when nothing is. */
export function monitorWords(s: MonitorState): string {
  return [
    s.source === "reference" ? "the reference" : "",
    s.speaker ? SPEAKERS[s.speaker].name : "",
    s.listen === "mono" ? "mono" : s.listen === "side" ? "sides only" : "",
    s.dim ? "dimmed" : "",
  ].filter(Boolean).join(", ");
}

type FilterSpec = [type: BiquadFilterType, hz: number, gainDb?: number, q?: number];
/** `levelDb` leaves room for the boosts, so a loud mix is not cut off by the check itself (the club sub may still light the clip meter) */
const VOICING: Record<Speaker, { mono: boolean; levelDb: number; filters: FilterSpec[] }> = {
  phone: { mono: true, levelDb: -4, filters: [["highpass", 420], ["highpass", 420], ["peaking", 2600, 4, 0.9], ["lowpass", 9000]] },
  car: { mono: false, levelDb: -3, filters: [["highpass", 85], ["highpass", 85], ["peaking", 150, 4, 1], ["highshelf", 9000, -4]] },
  club: { mono: true, levelDb: -6, filters: [["lowshelf", 90, 8], ["highshelf", 9000, -2]] },
};

class MonitorPath {
  private raw: AudioContext | null = null;
  private song: GainNode | null = null;
  private dim: GainNode | null = null;
  private chain: { fade: GainNode; nodes: AudioNode[] } | null = null;
  private built = "";
  /** where the reference track plays into; its volume is the level match */
  reference: GainNode | null = null;
  /** song and reference after the A/B switch, before any speaker simulation */
  mix: GainNode | null = null;
  /** what goes to the speakers */
  output: GainNode | null = null;

  /** Put the monitor between the master and the speakers. */
  connect(master: Tone.Gain): void {
    const raw = (this.raw = Tone.getContext().rawContext as unknown as AudioContext);
    this.song = raw.createGain();
    this.reference = raw.createGain();
    this.refSwitch = raw.createGain();
    this.refSwitch.gain.value = 0;
    this.mix = raw.createGain();
    this.dim = raw.createGain();
    this.output = this.dim;
    (master.output as unknown as AudioNode).connect(this.song);
    this.song.connect(this.mix);
    this.reference.connect(this.refSwitch);
    this.refSwitch.connect(this.mix);
    Tone.connect(this.dim, Tone.getDestination());
    this.built = "";
    this.chain = null;
    this.apply(useMonitor.getState());
    useMonitor.subscribe((s) => this.apply(s));
  }
  private refSwitch: GainNode | null = null;

  /** clicks join here, so the metronome is heard but never measured */
  get clicks(): AudioNode | null { return this.song; }

  private ramp(p: AudioParam, to: number, sec = 0.012): void {
    const t = this.raw!.currentTime;
    p.cancelScheduledValues(t);
    p.setValueAtTime(p.value, t);
    p.linearRampToValueAtTime(to, t + sec);
  }

  private apply(s: MonitorState): void {
    if (!this.raw) return;
    this.ramp(this.song!.gain, s.source === "song" ? 1 : 0);
    this.ramp(this.refSwitch!.gain, s.source === "song" ? 0 : 1);
    this.ramp(this.dim!.gain, s.dim ? 0.1 : 1, 0.05);
    const want = `${s.listen}|${s.speaker}`;
    if (want === this.built) return;
    this.built = want;
    const old = this.chain;
    this.chain = this.build(s);
    this.ramp(this.chain.fade.gain, 1, 0.03);
    if (old) {
      this.ramp(old.fade.gain, 0, 0.03);
      setTimeout(() => { this.mix!.disconnect(old.nodes[0]!); old.nodes.forEach((n) => n.disconnect()); }, 80);
    }
  }

  /** the filters of a listening check hold on to a sound that broke up: fresh ones */
  rebuild(): void { this.built = ""; this.apply(useMonitor.getState()); }

  private build(s: MonitorState): { fade: GainNode; nodes: AudioNode[] } {
    const raw = this.raw!, first = raw.createGain(), nodes: AudioNode[] = [first];
    let head: AudioNode = first;
    const next = <T extends AudioNode>(n: T): T => { head.connect(n); head = n; nodes.push(n); return n; };
    const voice = s.speaker ? VOICING[s.speaker] : null;
    if (s.listen === "side") {
      const split = next(raw.createChannelSplitter(2)), sum = raw.createGain();
      [0.5, -0.5].forEach((g, i) => { const side = raw.createGain(); side.gain.value = g; split.connect(side, i); side.connect(sum); nodes.push(side); });
      nodes.push(sum);
      head = sum;
    } else if (s.listen === "mono" || voice?.mono) {
      const sum = next(raw.createGain()); // two channels into one: half of each
      sum.channelCount = 1;
      sum.channelCountMode = "explicit";
    }
    for (const [type, hz, gainDb = 0, q = 0.707] of voice?.filters ?? []) {
      const f = next(raw.createBiquadFilter());
      f.type = type;
      f.frequency.value = hz;
      f.gain.value = gainDb;
      f.Q.value = type === "highpass" || type === "lowpass" ? -3 : q; // these two read Q in dB: -3 is flat
    }
    const fade = next(raw.createGain());
    fade.gain.value = 0;
    const level = next(raw.createGain());
    level.gain.value = Tone.dbToGain(voice?.levelDb ?? 0);
    head.connect(this.dim!);
    this.mix!.connect(first);
    return { fade, nodes };
  }
}

export const monitor = new MonitorPath();
