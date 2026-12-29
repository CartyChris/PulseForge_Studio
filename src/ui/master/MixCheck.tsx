/** "Check my mix": one button, a list in plain words, and a fix where a safe one exists. */
import { useState } from "react";
import { checkMix, type Finding } from "../../engine/mix-check";
import type { Project } from "../../../shared/project";
import { useStudio } from "../../state/store";
import { Icon } from "../shell/Icons";
import { listenToMix } from "./listen";
import { targetLufs, useMasterPrefs } from "./prefs";

interface Report { projectId: string; bars: [number, number]; findings: Finding[]; /** what each fix found: when an undo brings that back, the fix is open again */ done: Map<Finding, Project> }

export function MixCheck() {
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const now = useStudio((s) => s.project), projectId = now.id;
  const run = async () => {
    setBusy(true);
    try {
      const heard = await listenToMix();
      const prefs = useMasterPrefs.getState();
      if (heard) setReport({ projectId, bars: heard.bars, findings: checkMix(heard.project, heard.sound, { id: prefs.target, lufs: targetLufs(prefs) }, heard.region), done: new Map() });
    } catch (e) {
      useStudio.getState().toast(`The mix check failed: ${e}`, "error");
    } finally { setBusy(false); }
  };
  const fix = (f: Finding) => {
    const before = useStudio.getState().project;
    useStudio.getState().update(f.fix!.apply);
    setReport((r) => r && { ...r, done: new Map(r.done).set(f, before) });
  };
  const shown = report?.projectId === projectId ? report : null;
  const isDone = (f: Finding) => { const before = shown?.done.get(f); return !!before && (before.mixer !== now.mixer || before.channels !== now.channels); };
  return (
    <section className="mp-box mp-check" aria-label="Mix check">
      <div className="mp-head">
        <b>Mix check</b><div className="spacer" />
        <button className="btn small primary" disabled={busy} onClick={run} title="Listens to the busiest eight bars and says what gets in the way"><Icon name="search" size={13} /> {busy ? "Listening…" : shown ? "Check again" : "Check my mix"}</button>
      </div>
      {!shown && <p className="small dim">Listens to the busiest eight bars and tells you in plain words what to fix. Every fix can be undone.</p>}
      {shown && (
        <div aria-live="polite">
          {shown.findings.length === 0 && <p className="small"><Icon name="check" size={13} /> Nothing wrong in bars {shown.bars[0]} to {shown.bars[1]}. Trust your ears from here.</p>}
          <ul className="mp-findings">
            {shown.findings.map((f, i) => (
              <li key={i} data-finding={f.id} className={isDone(f) ? "done" : ""}>
                <span><b>{f.title}</b><span className="small dim">{f.detail}</span></span>
                {f.fix && <button className="btn small" disabled={isDone(f)} onClick={() => fix(f)}>{isDone(f) ? "Done" : f.fix.label}</button>}
              </li>
            ))}
          </ul>
          {shown.findings.length > 0 && <p className="small faint">Bars {shown.bars[0]} to {shown.bars[1]}. Check again after fixing: one change can move another.</p>}
        </div>
      )}
    </section>
  );
}
