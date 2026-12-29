/** Things that look after your songs: the version, undo and share windows, the "open in another tab" bar, and backups. */
import { useEffect, useState } from "react";
import { newId } from "../../shared/project";
import { engine } from "../engine/engine";
import { backUpToFolderNow, dailyBackup, snoozeBackupReminder, type BackupNeed } from "../storage/auto-backup";
import { sweepBlobs } from "../storage/blob-trash";
import { saveProject } from "../storage/projects";
import { useIncoming } from "../state/share";
import { useStudio } from "../state/store";
import { backUpEverything } from "./backup-actions";
import { openProjectById } from "./pages/Home";
import { later } from "./shell/later";

const VersionHistory = later(() => import("./VersionHistory").then((m) => m.VersionHistory));
const UndoHistory = later(() => import("./UndoHistory").then((m) => m.UndoHistory));
const ShareSong = later(() => import("./ShareSong").then((m) => m.ShareSong));
const IncomingSong = later<object>(() => import("./ShareSong").then((m) => m.IncomingSong));

type Panel = "versions" | "undo" | "share";
/** Open one of these windows from anywhere. */
export const openPanel = (panel: Panel): void => { window.dispatchEvent(new CustomEvent("pf-panel", { detail: panel })); };

export function SafetyHost() {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [need, setNeed] = useState<BackupNeed>("none");
  const elsewhere = useStudio((s) => s.openElsewhere), toast = useStudio((s) => s.toast);
  const incoming = useIncoming((s) => s.song);

  useEffect(() => {
    const open = (e: Event) => setPanel((e as CustomEvent<Panel>).detail);
    window.addEventListener("pf-panel", open);
    // housekeeping waits until the song is up, and never runs while you listen or record
    const check = () => {
      if (engine.playing || useStudio.getState().recording) return;
      dailyBackup().then(setNeed, () => useStudio.getState().toast("The daily backup could not be written. Check the folder in Settings → Your data", "error"));
    };
    const soon = setTimeout(() => { check(); void sweepBlobs().catch(() => {}); }, 20_000);
    const hourly = setInterval(check, 3600_000);
    return () => { window.removeEventListener("pf-panel", open); clearTimeout(soon); clearInterval(hourly); };
  }, []);

  const saveCopy = async () => {
    try {
      const { project } = useStudio.getState();
      const copy = { ...project, id: newId("proj"), name: `${project.name} (other tab)` };
      await saveProject(copy);
      useStudio.getState().setProject(copy);
      toast(`This tab now edits "${copy.name}"`, "success");
    } catch (e) { toast(`Save failed: ${e}`, "error"); }
  };
  return (
    <>
      {elsewhere && (
        <div className="safety-bar warn" role="alert">
          <span>This song is open in another tab, so this one stopped saving it. Nothing here is lost: edits that weren't saved are in the version history.</span>
          <button className="btn small" onClick={() => void openProjectById(useStudio.getState().project.id)}>Edit here instead</button>
          <button className="btn small primary" onClick={() => void saveCopy()}>Save this one as a copy</button>
        </div>
      )}
      {!elsewhere && need !== "none" && (
        <div className="safety-bar" role="status">
          <span>{need === "permission" ? "Your browser wants a click before today's backup can go into your folder." : "It's been a while since your songs were backed up. One file holds them all, with their audio."}</span>
          <button className="btn small primary" onClick={async () => {
            setNeed("none");
            if (need === "remind") return backUpEverything();
            try { if (await backUpToFolderNow()) toast("Backed up to your folder", "success"); } catch (e) { toast(`Backup failed: ${e}`, "error"); }
          }}>Back up now</button>
          <button className="btn small ghost" onClick={() => { setNeed("none"); void snoozeBackupReminder(); }}>Later</button>
        </div>
      )}
      {panel === "versions" && <VersionHistory onClose={() => setPanel(null)} />}
      {panel === "undo" && <UndoHistory onClose={() => setPanel(null)} />}
      {panel === "share" && <ShareSong onClose={() => setPanel(null)} />}
      {incoming && <IncomingSong />}
    </>
  );
}
