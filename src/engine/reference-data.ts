/** The reference track as the project stores it, and the sums behind playing it. No audio here. */
import type { Project } from "../../shared/project";

export interface ReferenceRef {
  assetId: string;
  /** your own trim on top of the automatic level match */
  gainDb: number;
  /** the moment in the reference that lines up with the start of the song */
  startSec: number;
}

const num = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0);

/** project.ui is free-form and can come from a file someone sent: take only what makes sense. */
export function readReference(project: Pick<Project, "ui">): ReferenceRef | null {
  const r = project.ui.reference as Partial<ReferenceRef> | null | undefined;
  if (!r || typeof r !== "object" || typeof r.assetId !== "string") return null;
  return { assetId: r.assetId, gainDb: num(r.gainDb, -12, 12), startSec: num(r.startSec, 0, 36000) };
}

export function writeReference(project: Project, ref: ReferenceRef | null): Project {
  const { reference: _old, ...ui } = project.ui;
  return { ...project, ui: ref ? { ...ui, reference: ref } : ui };
}

/** Someone else's record must not travel with your project: drop it unless the song itself uses the sound. */
export function withoutReference(project: Project): Project {
  const ref = readReference(project);
  if (!ref) return project;
  const rest = writeReference(project, null);
  const { assets, ...song } = rest;
  return JSON.stringify(song).includes(JSON.stringify(ref.assetId)) ? rest : { ...rest, assets: assets.filter((a) => a.id !== ref.assetId) };
}

/** Position inside the played part, going round when the song runs longer. */
export function wrapPosition(sec: number, from: number, to: number): number {
  return sec < to ? Math.max(0, sec) : from + ((sec - from) % Math.max(0.05, to - from));
}

/** Volume that makes the reference as loud as the song, without pushing its peaks past full scale. */
export function matchGain(songLufs: number, ref: { integrated: number; truePeakDb: number }, trimDb = 0): { gainDb: number; short: number } {
  if (!Number.isFinite(ref.integrated)) return { gainDb: 0, short: 0 };
  const want = (Number.isFinite(songLufs) ? songLufs : -14) - ref.integrated + trimDb;
  const gainDb = Math.min(want, Math.max(0, -ref.truePeakDb));
  return { gainDb, short: want - gainDb };
}
