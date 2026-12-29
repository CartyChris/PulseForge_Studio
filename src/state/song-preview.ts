/** Hear the first bars of a song that isn't the open one (a version, a shared link) without touching the open one. */
import type { Project } from "../../shared/project";
import { TICKS_PER_STEP, ticksPerBar } from "../../shared/time";
import { ensureProjectAssetsLoaded } from "../audio/assets";
import { engine } from "../engine/engine";
import { cancelRender, renderProject } from "../engine/render";

/** The bars worth hearing: from the first bar with a clip, or a loop of the first pattern that has notes. */
export function previewPlan(p: Project, bars: number): { project: Project; fromTick: number; toTick: number } | null {
  const bar = ticksPerBar(p.timeSignature);
  const heard = p.clips.filter((c) => c.kind !== "automation" && !c.muted);
  if (heard.length) {
    const fromTick = Math.floor(Math.min(...heard.map((c) => c.startTick)) / bar) * bar;
    const end = Math.max(...heard.map((c) => c.startTick + c.lengthTicks));
    return { project: p, fromTick, toTick: Math.min(Math.ceil(end / bar) * bar, fromTick + bars * bar) };
  }
  const pat = p.patterns.find((x) => Object.values(x.steps).some((s) => s.length) || Object.values(x.notes).some((n) => n.length));
  if (!pat) return null;
  const len = pat.lengthSteps * TICKS_PER_STEP, toTick = Math.min(bars * bar, len * Math.ceil((bars * bar) / len));
  const track = { id: "preview", name: "Preview", color: "#888888", kind: "pattern" as const, height: 56, muted: false, soloed: false, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null };
  const clip = (i: number): Project["clips"][number] => ({
    id: `preview${i}`, trackId: "preview", kind: "pattern", patternId: pat.id, startTick: i * len, lengthTicks: len, muted: false, offsetTicks: 0, gainDb: 0,
    fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [],
  });
  return { project: { ...p, tracks: [track], clips: Array.from({ length: Math.ceil(toTick / len) }, (_, i) => clip(i)) }, fromTick: 0, toTick };
}

let serial = 0;
let stopCurrent: (() => void) | null = null;
export const stopPreview = (): void => { stopCurrent?.(); };

/** Renders, then plays (from the first bars, or from `fromTick`). `on` hears "playing" once there is sound and "stopped" at the end, on cancel, or when something else is previewed. */
export async function playPreview(p: Project, on: (state: "playing" | "stopped") => void, bars = 4, fromTick?: number): Promise<void> {
  stopPreview();
  const id = `preview-${++serial}`;
  let stopSound: (() => void) | null = null, timer: ReturnType<typeof setTimeout> | undefined, over = false;
  const stop = () => {
    if (over) return;
    over = true;
    cancelRender(id); // a render can't be interrupted, but its result is thrown away
    clearTimeout(timer);
    stopSound?.();
    if (stopCurrent === stop) stopCurrent = null;
    on("stopped");
  };
  stopCurrent = stop;
  try {
    const plan = fromTick === undefined ? previewPlan(p, bars) : { project: p, fromTick, toTick: fromTick + bars * ticksPerBar(p.timeSignature) };
    if (!plan) throw new Error("There is nothing to hear in it yet");
    if (engine.playing) engine.pause();
    await ensureProjectAssetsLoaded(plan.project);
    if (over) return;
    // 32 kHz: a quick listen that is ready sooner
    const r = await renderProject(plan.project, (a) => engine.getAssetBuffer(a), { fromTick: plan.fromTick, toTick: plan.toTick, tailSec: 0.6, sampleRate: 32000 }, id);
    if (!r || over) return stop();
    const buf = new AudioBuffer({ length: r.channelData[0]!.length, numberOfChannels: 2, sampleRate: r.sampleRate });
    r.channelData.forEach((d, i) => buf.getChannelData(i).set(d));
    stopSound = engine.previewBuffer(buf);
    timer = setTimeout(stop, r.durationSec * 1000 + 100);
    on("playing");
  } catch (e) { stop(); throw e; }
}
