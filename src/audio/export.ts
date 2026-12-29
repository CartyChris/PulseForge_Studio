/**
 * Export pipeline: song, region, seamless loop or stems through the offline renderer, then loudness and
 * encoding in a worker (encode.ts); MIDI export; portable project archives. Files leave through the host adapter.
 */
import { neededVersion, type Project } from "../../shared/project";
import { secBetween, tempoOf } from "../../shared/tempo";
import type { AudioTags, CoverArt } from "../../shared/audio-tags";
import type { Dither } from "../../shared/dither";
import type { Loudness } from "../../shared/loudness";
import { foldTail, peakLevel, type BitDepth } from "../../shared/wav";
import { renderProject, cancelRender, type RenderResult } from "../engine/render";
import { songEndTick } from "../engine/events";
import { engine } from "../engine/engine";
import { ensureProjectAssetsLoaded } from "./assets";
import { getHost, type ExportedFile } from "../host/adapter";
import { encodeInWorker, zipInWorker } from "../workers/encode-client";
import type { AudioFormat, EncodeJob, LoudnessGoal } from "./encode";
import { fileName } from "./file-name";
import { writeMidi } from "../midi";
import { planStems } from "./stems";
import { songToMidi } from "./song-midi";
import { withoutReference } from "../engine/reference-data";
import { exportPortableProject, missingAudio } from "../storage/projects";

export type ExportWhat = "song" | "region" | "loop" | "stems";

export interface ExportSettings {
  what: ExportWhat;
  formats: AudioFormat[];
  sampleRate: number;
  bitDepth: BitDepth;
  mp3Kbps: number;
  dither: Dither;
  /** ignored for stems: they keep their levels, so together they are still your mix */
  loudness: LoudnessGoal;
  tailSec: number;
  /** see file-name.ts */
  namePattern: string;
  title: string;
  artist: string;
  cover?: CoverArt;
  zipStems: boolean;
}

export interface ExportSummary {
  file: string;
  bytes: number;
  durationSec: number;
  before: Loudness;
  after: Loudness;
  limitedDb: number;
  clipped: boolean;
}
/** `done` runs 0 to 1 within a stage; null while a stage can't say how far it is. */
export interface ExportHooks { onProgress?: (stage: string, done: number | null) => void; signal?: AbortSignal }

const resolveBuffer = (id: string) => engine.getAssetBuffer(id);
const aborted = () => new DOMException("Cancelled", "AbortError");

/** What will be rendered, in ticks. */
export function exportRange(project: Project, what: ExportWhat): { from: number; to: number } {
  return what === "region" || what === "loop" ? { from: project.loop.startTick, to: project.loop.endTick } : { from: 0, to: songEndTick(project) };
}

/** The renderer only notices a cancel once it is finished; the person shouldn't have to wait for that. */
function render(project: Project, opts: Parameters<typeof renderProject>[2], signal?: AbortSignal): Promise<RenderResult> {
  return new Promise((resolve, reject) => {
    const stop = () => { cancelRender("export"); reject(aborted()); };
    if (signal?.aborted) return reject(aborted());
    signal?.addEventListener("abort", stop, { once: true });
    renderProject(project, resolveBuffer, opts, "export")
      .then((r) => (r ? resolve(r) : reject(aborted())), reject)
      .finally(() => signal?.removeEventListener("abort", stop));
  });
}

/** Render, set the loudness, encode every chosen format and hand the files over. Rejects with an AbortError when cancelled: then nothing was written. */
export async function exportAudio(project: Project, s: ExportSettings, hooks: ExportHooks = {}): Promise<ExportSummary[]> {
  const { signal } = hooks, say = (stage: string, done: number | null = null) => hooks.onProgress?.(stage, done);
  const { from, to } = exportRange(project, s.what);
  if (!(to > from)) throw new Error(s.what === "song" || s.what === "stems" ? "Nothing to export yet: put something in the song first" : "Set a loop region on the song's ruler first");
  say("Loading sounds");
  await ensureProjectAssetsLoaded(project);
  const tempo = tempoOf(project), key = `${project.key} ${project.scale}`, seconds = secBetween(tempo, from, to), region = s.what !== "song" && s.what !== "stems";
  const tags: AudioTags = { title: s.title || project.name, artist: s.artist, bpm: project.bpm, key, cover: s.cover };
  const range = { sampleRate: s.sampleRate, tailSec: s.tailSec, ...(region ? { fromTick: from, toTick: to } : {}) };
  const beats = ((to - from) / 96) * (project.timeSignature.den / 4);
  const markers = [...project.markers.map((m) => ({ name: m.name, tick: m.tick })), ...project.sections.map((m) => ({ name: m.name, tick: m.startTick }))]
    .filter((m) => m.tick >= from && m.tick < to).sort((a, b) => a.tick - b.tick)
    .map((m) => ({ name: m.name, sample: Math.round(secBetween(tempo, from, m.tick) * s.sampleRate) }));

  const files: ExportedFile[] = [], out: ExportSummary[] = [];
  const encode = async (data: Float32Array[], part: string | undefined, where: string, more: Partial<EncodeJob> = {}) => {
    const job: EncodeJob = {
      kind: "encode", data, sampleRate: s.sampleRate, formats: s.formats, bitDepth: s.bitDepth, mp3Kbps: s.mp3Kbps,
      dither: s.dither === "shaped" && s.sampleRate > 48000 ? "tpdf" : s.dither, // the shaping curve is made for 44.1 and 48 kHz
      loudness: s.loudness, tags: { ...tags, title: part ? `${tags.title} - ${part}` : tags.title }, markers, ...more,
    };
    const res = await encodeInWorker(job, { signal, onProgress: (stage, done) => say(where + stage, done) });
    const name = fileName(s.namePattern, project, part);
    for (const f of res.files) {
      files.push({ name: `${name}.${f.format}`, mime: f.mime, data: f.data });
      out.push({ file: `${name}.${f.format}`, bytes: f.data.byteLength, durationSec: data[0]!.length / s.sampleRate, before: res.before, after: res.after, limitedDb: res.limitedDb, clipped: res.clipped });
    }
  };

  if (s.what === "stems") {
    const stems = planStems(project);
    for (const [i, stem] of stems.entries()) {
      const where = `${stem.name} (${i + 1} of ${stems.length}): `;
      say(`${where}rendering`, i / stems.length);
      const res = await render(stem.project, { ...range, onlySources: stem.sources }, signal);
      if (peakLevel(res.channelData) < 1e-4) continue; // parts that never make a sound get no file
      await encode(res.channelData, stem.name, where, { loudness: { kind: "off" } });
    }
    if (!out.length) throw new Error("No stems to export: nothing in this song makes a sound yet");
    if (s.zipStems) {
      say("Zipping");
      const data = await zipInWorker({ kind: "zip", files: files.map((f) => ({ name: f.name, data: f.data as ArrayBuffer })) }, { signal });
      files.splice(0, files.length, { name: `${fileName(s.namePattern, project, "stems")}.zip`, mime: "application/zip", data });
    }
  } else {
    say("Playing it through");
    if (s.what === "loop") {
      const res = await render(project, { ...range, tailSec: Math.max(2, s.tailSec) }, signal);
      const loop = foldTail(res.channelData, Math.round(seconds * res.sampleRate), 0);
      await encode(loop, "loop", "", { seamless: true, loop: { beats, timeSignature: project.timeSignature } });
    } else {
      const res = await render(project, range, signal);
      await encode(res.channelData, s.what === "region" ? "part" : undefined, "", s.what === "region" && !s.tailSec ? { loop: { beats, timeSignature: project.timeSignature } } : {});
    }
  }
  if (signal?.aborted) throw aborted();
  say("Saving", 1);
  await getHost().exportFiles(files);
  return out;
}

/** Every part as its own track, drums included: the song, or the given pattern when nothing is arranged yet. */
export async function exportMidi(project: Project, patternId?: string | null, name = project.name): Promise<string> {
  const tracks = songToMidi(project, patternId);
  if (!tracks.length) throw new Error("Nothing to export yet: add some steps or notes first");
  await getHost().exportFiles([{ name: `${name}.mid`, mime: "audio/midi", data: writeMidi(tracks, project.clips.some((c) => c.kind === "pattern") ? tempoOf(project) : project.bpm, project.timeSignature) }]);
  return `${name}.mid`;
}

/** Resolves to what the person should know about the file, or "" when there is nothing to say. */
export async function exportPortable(project: Project): Promise<string> {
  const song = withoutReference(project), missing = await missingAudio(song);
  const blob = await exportPortableProject(song);
  await getHost().exportFiles([{ name: `${project.name}.pfproj`, mime: "application/zip", data: blob }]);
  return [
    neededVersion(song) > 1 ? "This song needs the current PulseForge: version 2.0, like the older Mac app, will say it is too new" : "",
    missing.length ? `Without audio, because it isn't on this device: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` and ${missing.length - 5} more` : ""}` : "",
  ].filter(Boolean).join(". ");
}

/** Render a project region to an asset-ready buffer (resampling workflow). */
export async function renderRegionToChannelData(project: Project, fromTick: number, toTick: number): Promise<{ channelData: Float32Array[]; sampleRate: number; nonSilent: boolean } | null> {
  await ensureProjectAssetsLoaded(project);
  const res = await renderProject(project, resolveBuffer, { fromTick, toTick, tailSec: 0.5 }, "region-render");
  if (!res) return null;
  return { channelData: res.channelData, sampleRate: res.sampleRate, nonSilent: peakLevel(res.channelData) > 0.001 };
}
