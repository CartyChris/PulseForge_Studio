/**
 * Reference track: a finished song played next to yours. It goes straight to the monitor, past the master
 * chain, matched to your song's loudness, so the A/B switch compares sound and not volume.
 */
import * as Tone from "tone";
import { create } from "zustand";
import type { AudioAsset } from "../../shared/project";
import { secAt, tempoOf } from "../../shared/tempo";
import { ensureAssetLoaded, importAudioData } from "../audio/assets";
import { useStudio } from "../state/store";
import { engine } from "./engine";
import { masterMeter, measureLoudness, type LoudnessReading } from "./master-meter";
import { monitor, useMonitor } from "./monitor";
import { matchGain, readReference, wrapPosition, writeReference } from "./reference-data";
import { averageBands } from "./spectrum";

export interface TrackLook { loudness: LoudnessReading; bands: Float32Array }
export interface ReferenceState {
  status: "none" | "loading" | "ready" | "missing";
  /** 0–1 while listening through the file */
  progress: number;
  assetId: string | null;
  durationSec: number;
  look: TrackLook | null;
  /** follow the song's position, or run on by itself */
  sync: boolean;
  /** seconds; null = the whole track */
  loop: [number, number] | null;
  /** playing by itself while the song is stopped */
  alone: boolean;
}
const EMPTY: ReferenceState = { status: "none", progress: 0, assetId: null, durationSec: 0, look: null, sync: true, loop: null, alone: false };
export const useReference = create<ReferenceState>(() => EMPTY);
const looks = new Map<string, TrackLook>();

let buffer: AudioBuffer | null = null;
let source: AudioBufferSourceNode | null = null;
let began = { time: 0, at: 0 };
let freeAt = 0;
let wiredTo: unknown = null;

const part = (): [number, number] => useReference.getState().loop ?? [0, buffer?.duration ?? 0];
const raw = () => Tone.getContext().rawContext as unknown as AudioContext;
const running = () => Tone.getTransport().state === "started";

/** seconds into the reference right now; null when it isn't running */
export function referencePosition(): number | null {
  if (!source || !buffer) return null;
  const t = raw().currentTime - began.time;
  return wrapPosition(began.at + Math.max(0, t), ...part());
}

function stopAt(time: number): void {
  if (!source) return;
  freeAt = wrapPosition(began.at + Math.max(0, time - began.time), ...part());
  try { source.stop(time); } catch { /* never started */ }
  source = null;
}

function startAt(time: number, songTicks: number): void {
  stopAt(time);
  if (!buffer || !monitor.reference) return;
  const { sync, alone } = useReference.getState(), [from, to] = part();
  const p = useStudio.getState().project;
  const at = sync && !alone ? (readReference(p)?.startSec ?? 0) + secAt(engine.playMode === "song" ? tempoOf(p) : p.bpm, songTicks) : Math.max(freeAt, from);
  source = raw().createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  source.loopStart = from;
  source.loopEnd = to;
  source.connect(monitor.reference);
  began = { time, at: wrapPosition(at, from, to) };
  source.start(time, began.at);
}

/** Something about how it plays changed: pick it up again from the right place. */
function restart(): void {
  const t = Tone.immediate() + 0.02;
  if (running()) startAt(t, Tone.getTransport().getTicksAtTime(t));
  else if (useReference.getState().alone) startAt(t, 0);
  else stopAt(t);
}

function wire(): void {
  const transport = Tone.getTransport();
  if (wiredTo === transport) return;
  wiredTo = transport;
  transport.on("start", (time: number) => { useReference.setState({ alone: false }); if (useReference.getState().sync || !source) startAt(time, transport.getTicksAtTime(time)); });
  transport.on("stop", (time: number) => stopAt(time));
  transport.on("pause", (time: number) => stopAt(time));
  // a pattern goes round every few seconds: the reference runs on instead of repeating with it
  transport.on("loop", (time: number) => { if (useReference.getState().sync && engine.loopPlan.kind === "region") startAt(time, engine.loopPlan.startTick); });
  masterMeter.subscribe(() => level());
}

let lastGain = NaN;
/** the volume the reference plays at right now, dB, and how much is missing because its peaks had no room */
export function referenceLevel(): { gainDb: number; short: number } {
  const { look } = useReference.getState();
  return look ? matchGain(masterMeter.now?.integrated ?? -Infinity, look.loudness, readReference(useStudio.getState().project)?.gainDb ?? 0) : { gainDb: 0, short: 0 };
}
function level(): void {
  const g = monitor.reference?.gain;
  if (!g || !useReference.getState().look) return;
  const { gainDb } = referenceLevel();
  if (Math.abs(gainDb - lastGain) < 0.05) return;
  lastGain = gainDb;
  g.setTargetAtTime(Tone.dbToGain(gainDb), raw().currentTime, 0.03);
}

/** Load whatever reference the open project names. Safe to call often. */
export async function loadReference(): Promise<void> {
  const { project } = useStudio.getState();
  const ref = readReference(project), have = useReference.getState();
  if (!ref) return drop();
  if (have.assetId === ref.assetId && have.status !== "none") return;
  drop();
  const asset = project.assets.find((a) => a.id === ref.assetId);
  if (!asset) return useReference.setState({ status: "missing", assetId: ref.assetId });
  useReference.setState({ status: "loading", assetId: asset.id, progress: 0 });
  await engine.init();
  const buf = await ensureAssetLoaded(asset);
  const still = () => useReference.getState().assetId === asset.id;
  if (!still()) return;
  if (!buf) return useReference.setState({ status: "missing" });
  let look = looks.get(asset.id);
  if (!look) {
    const channels = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, c) => buf.getChannelData(c));
    const loudness = await measureLoudness(channels, buf.sampleRate, (progress) => still() && useReference.setState({ progress }));
    look = { loudness, bands: await averageBands(channels, buf.sampleRate) };
    looks.set(asset.id, look);
  }
  if (!still()) return;
  buffer = buf;
  wire();
  lastGain = NaN;
  useReference.setState({ status: "ready", durationSec: buf.duration, look });
  level();
  restart();
}

function drop(): void {
  if (useReference.getState().status === "none") return;
  if (source) stopAt(Tone.immediate());
  buffer = null;
  freeAt = 0;
  useReference.setState({ ...EMPTY, sync: useReference.getState().sync });
  useMonitor.getState().set({ source: "song" });
}

export function chooseReference(asset: AudioAsset | null): void {
  useStudio.getState().update((p) => {
    const withAsset = asset && !p.assets.some((a) => a.id === asset.id) ? { ...p, assets: [...p.assets, asset] } : p;
    return writeReference(withAsset, asset && { assetId: asset.id, gainDb: 0, startSec: 0 });
  });
  void loadReference();
}

/** A song file from this device. It stays on this device. */
export async function referenceFromFile(name: string, data: ArrayBuffer): Promise<void> {
  chooseReference(await importAudioData(name, data, "import", { tags: ["reference"] }));
}

export function setReference(patch: { gainDb?: number; startSec?: number }): void {
  useStudio.getState().update((p) => { const r = readReference(p); return r ? writeReference(p, { ...r, ...patch }) : p; });
  if (patch.startSec !== undefined) restart(); else level();
}

export function setReferencePlay(patch: Partial<Pick<ReferenceState, "sync" | "loop" | "alone">>): void {
  if (patch.loop) { const [a, b] = patch.loop; if (!(b - a >= 0.5)) return; freeAt = a; }
  useReference.setState(patch);
  if (patch.alone) useMonitor.getState().set({ source: "reference" });
  if (patch.alone === false) useMonitor.getState().set({ source: "song" });
  restart();
}

/** The A/B switch. */
export async function toggleReference(): Promise<void> {
  await loadReference();
  const { status } = useReference.getState(), { toast } = useStudio.getState();
  if (status !== "ready") return toast(status === "missing" ? "The reference track isn't on this device. Choose it again in Mix → Master" : "Load a reference track first: Mix → Master", "info");
  const m = useMonitor.getState();
  if (m.source === "reference" && useReference.getState().alone) return setReferencePlay({ alone: false });
  m.set({ source: m.source === "song" ? "reference" : "song" });
}

// another project, or an undo, can take the reference away (the panel or the A/B key loads the new one)
useStudio.subscribe((s, was) => { if (s.project.ui !== was.project.ui && readReference(s.project)?.assetId !== useReference.getState().assetId) drop(); });
