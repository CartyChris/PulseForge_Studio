/** UI actions for whole-library backup/restore (Settings, project menu, Home shelf, ⌘K). */
import { ensureProjectAssetsLoaded } from "../audio/assets";
import { flushAutosave, useStudio } from "../state/store";
import { getHost } from "../host/adapter";
import { exportBackup, importBackup, requestPersistentStorage, restoreText, type RestoreSummary } from "../storage/backup";
import { listProjects, loadProjectWithRecovery } from "../storage/projects";

export async function backUpEverything(opts: { versions?: boolean } = {}): Promise<void> {
  const { toast, save } = useStudio.getState();
  try {
    await save(); // include the open project's latest edits
    const { blob, summary } = await exportBackup(opts);
    const stamp = new Date().toISOString().slice(0, 10);
    await getHost().exportFiles([{ name: `PulseForge Backup ${stamp}.pfbackup`, mime: "application/zip", data: blob }]);
    void requestPersistentStorage();
    toast(`Backed up ${summary.projects} project${summary.projects === 1 ? "" : "s"} and ${summary.assets} audio file${summary.assets === 1 ? "" : "s"} (${(summary.bytes / 1e6).toFixed(1)} MB)`, "success");
    if (summary.damaged) toast(`${summary.damaged} damaged song${summary.damaged === 1 ? "" : "s"} could not be read. The backup holds what is left of ${summary.damaged === 1 ? "it" : "them"}, in the folder "damaged"`, "error");
    if (summary.missing) toast(`${summary.missing} sound${summary.missing === 1 ? "" : "s"} in your songs ${summary.missing === 1 ? "has" : "have"} no audio on this device, so the backup doesn't have ${summary.missing === 1 ? "it" : "them"} either`, "error");
  } catch (e) {
    toast(`Backup failed: ${e instanceof Error ? e.message : String(e)}`, "error");
  }
}

/** Restore a backup's contents, and say what came of it. The open song follows if the backup had a newer one. */
export async function restoreBackup(data: ArrayBuffer): Promise<RestoreSummary> {
  await flushAutosave(); // the comparison is with what's on the screen, not with the last autosave
  const r = await importBackup(data), s = useStudio.getState();
  s.toast(restoreText(r), r.unreadable ? "error" : "success");
  if (r.restored.includes(s.project.id)) {
    const now = await loadProjectWithRecovery(s.project.id);
    if (now) { s.setProject(now.project); await ensureProjectAssetsLoaded(now.project); }
  }
  window.dispatchEvent(new CustomEvent("pf-projects-changed"));
  return r;
}

/** pick a .pfbackup and restore it; returns true when anything changed */
export async function restoreFromBackup(): Promise<boolean> {
  const { toast } = useStudio.getState();
  const files = await getHost().importFiles({ accept: [".pfbackup", ".zip"], multiple: false });
  if (!files[0]) return false;
  try {
    const r = await restoreBackup(files[0].data);
    return r.added + r.updated + r.versions > 0;
  } catch (e) {
    toast(`Restore failed: ${e instanceof Error ? e.message : String(e)}`, "error");
    return false;
  }
}

export async function projectCount(): Promise<number> {
  try { return (await listProjects()).length; } catch { return 0; }
}
