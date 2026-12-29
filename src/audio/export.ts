/**
 * Export pipeline: full-mix / region / stem WAV via the offline renderer,
 * MIDI export, portable project archives. Files leave through the host adapter.
 */
import type { Project } from "../../shared/project";
import { ticksToSeconds } from "../../shared/time";
import { renderProject, renderProjectToWav, cancelRender, type RenderOptions } from "../engine/render";
import { engine } from "../engine/engine";
import { ensureProjectAssetsLoaded } from "./assets";
import { getHost } from "../host/adapter";
import { writeMidi } from "../midi";
import { planStems } from "./stems";
import { songToMidi } from "./song-midi";
import { withoutReference } from "../engine/reference-data";
import { exportPortableProject } from "../storage/projects";
import type { BitDepth } from "../../shared/wav";
import { encodeWav, foldTail, peakLevel } from "../../shared/wav";

export interface ExportSettings {
  sampleRate: number;
  bitDepth: BitDepth;
  normalize: boolean;
  tailSec: number;
  fromTick?: number;
  toTick?: number;
}

export interface ExportSummary {
  file: string;
  durationSec: number;
  peakDb: number;
  clipped: boolean;
}

const resolveBuffer = (id: string) => engine.getAssetBuffer(id);

export async function exportMixWav(project: Project, settings: ExportSettings, fileName?: string): Promise<ExportSummary | null> {
  await ensureProjectAssetsLoaded(project);
  const out = await renderProjectToWav(project, resolveBuffer, toRenderOptions(settings), "export");
  if (!out) return null;
  const name = fileName ?? `${project.name}.wav`;
  await getHost().exportFiles([{ name, mime: "audio/wav", data: out.wav }]);
  return summary(name, out.result.durationSec, out.result.peak, out.result.clipped);
}

export function cancelExport(): void {
  cancelRender("export");
}

/** One WAV per part of the mix (see stems.ts). Parts that never make a sound get no file. */
export async function exportStems(project: Project, settings: ExportSettings): Promise<ExportSummary[]> {
  await ensureProjectAssetsLoaded(project);
  const results: ExportSummary[] = [];
  const files: Array<{ name: string; mime: string; data: ArrayBuffer }> = [];
  for (const stem of planStems(project)) {
    const out = await renderProjectToWav(stem.project, resolveBuffer, { ...toRenderOptions(settings), onlySources: stem.sources }, "export");
    if (!out) return []; // cancelled: nothing was written
    if (out.result.peak < 1e-4) continue;
    files.push({ name: `${project.name} - ${stem.name}.wav`, mime: "audio/wav", data: out.wav });
    results.push(summary(`${stem.name}.wav`, out.result.durationSec, out.result.peak, out.result.clipped));
  }
  if (files.length) await getHost().exportFiles(files);
  return results;
}

/** The loop region as a file exactly that long, with the reverb and release tails folded back onto
 *  the start: it repeats without a gap or a click in any other app. */
export async function exportLoopWav(project: Project, settings: ExportSettings): Promise<ExportSummary | null> {
  await ensureProjectAssetsLoaded(project);
  const { startTick, endTick } = project.loop;
  const res = await renderProject(project, resolveBuffer, { ...toRenderOptions(settings), normalize: false, fromTick: startTick, toTick: endTick }, "export");
  if (!res) return null;
  const seconds = ticksToSeconds(endTick - startTick, project.bpm);
  const loop = foldTail(res.channelData, Math.round(seconds * res.sampleRate));
  let peak = peakLevel(loop);
  if (settings.normalize && peak > 0) {
    for (const ch of loop) for (let i = 0; i < ch.length; i++) ch[i]! *= 0.98 / peak;
    peak = 0.98;
  }
  const name = `${project.name} loop ${project.bpm}bpm.wav`;
  await getHost().exportFiles([{ name, mime: "audio/wav", data: encodeWav(loop, res.sampleRate, settings.bitDepth) }]);
  return summary(name, seconds, peak, false);
}

/** Every part as its own track, drums included: the song, or the given pattern when nothing is arranged yet. */
export async function exportMidi(project: Project, patternId?: string | null): Promise<void> {
  const tracks = songToMidi(project, patternId);
  if (!tracks.length) throw new Error("Nothing to export yet: add some steps or notes first");
  await getHost().exportFiles([{ name: `${project.name}.mid`, mime: "audio/midi", data: writeMidi(tracks, project.bpm, project.timeSignature) }]);
}

export async function exportPortable(project: Project): Promise<void> {
  const blob = await exportPortableProject(withoutReference(project));
  await getHost().exportFiles([{ name: `${project.name}.pfproj`, mime: "application/zip", data: blob }]);
}

function toRenderOptions(s: ExportSettings): RenderOptions {
  return {
    sampleRate: s.sampleRate,
    bitDepth: s.bitDepth,
    normalize: s.normalize,
    tailSec: s.tailSec,
    fromTick: s.fromTick,
    toTick: s.toTick,
  };
}

function summary(file: string, durationSec: number, peak: number, clipped: boolean): ExportSummary {
  return { file, durationSec, peakDb: peak > 0 ? Math.round(20 * Math.log10(peak) * 10) / 10 : -Infinity, clipped };
}

/** Render a project region to an asset-ready buffer (resampling workflow). */
export async function renderRegionToChannelData(project: Project, fromTick: number, toTick: number): Promise<{ channelData: Float32Array[]; sampleRate: number; nonSilent: boolean } | null> {
  await ensureProjectAssetsLoaded(project);
  const res = await renderProject(project, resolveBuffer, { fromTick, toTick, tailSec: 0.5 }, "region-render");
  if (!res) return null;
  return { channelData: res.channelData, sampleRate: res.sampleRate, nonSilent: peakLevel(res.channelData) > 0.001 };
}
