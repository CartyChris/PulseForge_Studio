/** Opens a `#beat=…` link (made by AI apps through PulseForge's MCP address) as a new song. A `#song=…` link (made by "Share as link") is only shown first. */
import { decodeBeat } from "../../shared/beat-link";
import { produced, saveProject } from "../storage/projects";
import { engine } from "../engine/engine";
import { receiveSong } from "./share";
import { flushAutosave, useStudio } from "./store";

/** The new song's name, or null when the address holds no beat. */
export async function openBeatLink(): Promise<string | null> {
  const song = /^#song=([^&]*)/.exec(location.hash)?.[1];
  if (song !== undefined) {
    history.replaceState(null, "", location.pathname + location.search);
    receiveSong(song);
    return null;
  }
  const code = /^#beat=([\w-]+)/.exec(location.hash)?.[1];
  if (!code) return null;
  history.replaceState(null, "", location.pathname + location.search); // a reload must not make a second copy
  const spec = decodeBeat(code);
  engine.stop();
  await flushAutosave(); // what was open is kept
  const project = produced(spec.title, spec);
  await saveProject(project);
  useStudio.getState().setProject(project);
  return project.name;
}
