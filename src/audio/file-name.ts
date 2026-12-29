/** Names for exported files, from a pattern such as "{name}_{bpm}bpm_{key}". */
import type { Project } from "../../shared/project";
import { id3Key } from "../../shared/audio-tags";

export const DEFAULT_PATTERN = "{name}_{bpm}bpm_{key}";

/** `part` (a stem, "loop") goes where {part} is, or at the end. Characters no computer allows in a file name become "-". */
export function fileName(pattern: string, project: Pick<Project, "name" | "bpm" | "key" | "scale">, part?: string): string {
  const key = id3Key(`${project.key} ${project.scale}`);
  const words: Record<string, string> = {
    name: project.name, bpm: String(Math.round(project.bpm * 100) / 100), key: key.replace(/m$/, "min"), part: part ?? "", date: new Date().toISOString().slice(0, 10),
  };
  let shape = pattern.trim() || DEFAULT_PATTERN;
  if (part && !shape.includes("{part}")) shape += "_{part}";
  const name = shape.replace(/\{(\w+)\}/g, (all, w: string) => words[w] ?? all)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/_{2,}/g, "_").replace(/^[\s._-]+|[\s._]+$/g, "").slice(0, 120);
  return name || "PulseForge";
}
