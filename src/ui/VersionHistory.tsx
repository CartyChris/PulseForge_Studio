/** Version history: every past state of the open song, what changed in it, and ways to hear it, bring it back or keep it. */
import { useCallback, useEffect, useRef, useState } from "react";
import { describeChanges } from "../../shared/project-diff";
import { newId, type Project } from "../../shared/project";
import { ensureProjectAssetsLoaded } from "../audio/assets";
import { saveProject } from "../storage/projects";
import { changeVersion, deleteVersion, listVersions, loadVersion, type VersionMeta } from "../storage/versions";
import { playPreview, stopPreview } from "../state/song-preview";
import { keepVersion, useStudio } from "../state/store";
import { openProjectById } from "./pages/Home";
import { Icon } from "./shell/Icons";
import { Sheet } from "./shell/Sheet";

const KIND: Record<VersionMeta["kind"], string> = { saved: "Saved", auto: "While you worked", before: "Before a big change", named: "" };
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const day = (at: number) => {
  const d = new Date(at).toDateString();
  if (d === new Date().toDateString()) return "Today";
  if (d === new Date(Date.now() - 864e5).toDateString()) return "Yesterday";
  return new Date(at).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
};
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Bring a version back. What was open is kept as a version first, and one undo also takes it back. */
export async function restoreVersion(v: VersionMeta): Promise<void> {
  const next = await loadVersion(v);
  const s = useStudio.getState();
  if (s.project.id !== v.projectId) throw new Error("Another song is open now");
  if (s.openElsewhere) throw new Error("This song is open in another tab");
  await keepVersion("before", `Before going back to ${v.label ? `"${v.label}"` : clock(v.at)}`);
  stopPreview();
  await ensureProjectAssetsLoaded(next);
  if (useStudio.getState().project.id !== v.projectId) throw new Error("Another song was opened, so nothing was changed"); // its audio can take a while to load
  useStudio.getState().update(() => next);
  await keepVersion("saved", `Back to ${v.label ? `"${v.label}"` : clock(v.at)}`);
  const { selection, select, save } = useStudio.getState();
  select({
    clipIds: [], noteIds: [],
    patternId: (next.patterns.find((p) => p.id === selection.patternId) ?? next.patterns[0])?.id ?? null,
    channelId: (next.channels.find((c) => c.id === selection.channelId) ?? next.channels[0])?.id ?? null,
    mixerChannelId: (next.mixer.channels.find((c) => c.id === selection.mixerChannelId) ?? next.mixer.channels[0])?.id ?? null,
  });
  await save();
}

export function VersionHistory({ onClose }: { onClose: () => void }) {
  const project = useStudio((s) => s.project), toast = useStudio((s) => s.toast);
  const [list, setList] = useState<VersionMeta[] | null>(null);
  const [changes, setChanges] = useState<Record<string, string>>({});
  const [hearing, setHearing] = useState<{ id: string; ready: boolean } | null>(null);
  const [naming, setNaming] = useState<{ id: string; text: string } | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => listVersions(project.id).then(setList, (e) => { setList([]); toast(`Version history can't be read: ${errText(e)}`, "error"); }), [project.id, toast]);
  // opening the panel keeps the current state too, so the newest entry is always "now"
  const first = useRef(true);
  useEffect(() => {
    void (first.current ? keepVersion("auto").catch(() => {}) : Promise.resolve()).then(refresh);
    first.current = false;
  }, [refresh]);
  useEffect(() => stopPreview, []);

  // compare each version with the one before it, newest first, a few at a time so the panel opens at once
  useEffect(() => {
    if (!list) return;
    let stop = false;
    void (async () => {
      let newer: { v: VersionMeta; p: Project } | null = null;
      for (const v of list) {
        const p = await loadVersion(v).catch(() => null);
        if (stop) return;
        const above = newer;
        if (!p) setChanges((c) => ({ ...c, [v.id]: "Damaged: this one can't be opened" }));
        else {
          if (above) { const text = describeChanges(p, above.p, 4); setChanges((c) => ({ ...c, [above.v.id]: text })); }
          newer = { v, p };
        }
        await new Promise((r) => setTimeout(r));
      }
      if (newer && !stop) { const last = newer.v.id; setChanges((c) => ({ ...c, [last]: "The oldest version here" })); }
    })();
    return () => { stop = true; };
  }, [list]);

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try { await fn(); if (done) toast(done, "success"); await refresh(); } catch (e) { toast(errText(e), "error"); }
    setBusy(false);
  };
  const listen = async (v: VersionMeta) => {
    if (hearing?.id === v.id) return stopPreview();
    try {
      const p = await loadVersion(v);
      const playing = playPreview(p, (state) => setHearing((h) => (state === "playing" ? { id: v.id, ready: true } : h?.id === v.id ? null : h)));
      setHearing({ id: v.id, ready: false });
      await playing;
    } catch (e) { setHearing(null); toast(errText(e), "error"); }
  };
  const openCopy = (v: VersionMeta) => act(async () => {
    const p = await loadVersion(v);
    const copy = { ...p, id: newId("proj"), name: `${p.name} (${v.label || `${new Date(v.at).toLocaleDateString()} ${clock(v.at)}`})` };
    await saveProject(copy);
    stopPreview();
    onClose();
    await openProjectById(copy.id);
  }, "Opened as a new song. The other one is untouched");
  const saveNamed = () => {
    const label = name.trim();
    if (label) void act(async () => { await keepVersion("named", label); setName(""); }, `Kept as "${label}"`);
  };

  /** Enter with nothing in the box takes the name away; just leaving the box empty changes nothing */
  const rename = (v: VersionMeta, entered = false) => {
    const text = naming?.id === v.id ? naming.text.trim() : "";
    setNaming(null);
    if ((text || (entered && v.kind === "named")) && text !== v.label) void act(() => changeVersion(v.id, { name: text }));
  };

  let lastDay = "";
  return (
    <Sheet title="Version history" icon="layers" width={680} onClose={onClose}>
      <p className="small dim">“{project.name}” keeps its own past: when you save, every few minutes while you work, and before big changes. Older ones thin out over a month. Starred and named ones stay forever.</p>
      <div className="row vh-name">
        <input className="bk-input" value={name} maxLength={80} placeholder="Name the song as it is now, like “Before the drop rewrite”" aria-label="Name for this version"
          onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") saveNamed(); }} />
        <button className="btn primary" disabled={busy || !name.trim()} onClick={saveNamed}>Keep version</button>
      </div>
      {list === null && <p className="dim small">Loading…</p>}
      {list?.length === 0 && <p className="dim small">Nothing here yet. The first version appears when you save.</p>}
      <div role="list" aria-label="Versions">
        {list?.map((v, i) => {
          const head = day(v.at) !== lastDay ? (lastDay = day(v.at)) : null;
          const on = hearing?.id === v.id;
          const title = v.label || KIND[v.kind];
          const what = `${title}, ${clock(v.at)}`;
          return (
            <div key={v.id}>
              {head && <h3 className="section">{head}</h3>}
              <div className="vh-row" role="listitem">
                <button className={`icon-btn vh-star ${v.starred ? "on" : ""}`} aria-pressed={v.starred} title={v.starred ? "Starred: kept forever" : "Star to keep forever"} aria-label={`Star ${what}`}
                  onClick={() => act(() => changeVersion(v.id, { starred: !v.starred }))}><Icon name="star" size={15} /></button>
                <div className="vh-text">
                  {naming?.id === v.id
                    ? <input className="bk-input" autoFocus value={naming.text} maxLength={80} aria-label="Version name" onChange={(e) => setNaming({ id: v.id, text: e.target.value })}
                        onBlur={() => rename(v)}
                        onKeyDown={(e) => { if (e.key === "Enter") rename(v, true); }} />
                    : <button className="vh-title" title="Click to name it (named versions stay forever)" onClick={() => setNaming({ id: v.id, text: v.kind === "named" ? v.label : "" })}><b>{title}</b> <span className="dim">{clock(v.at)}</span>{i === 0 && <em className="pill ok">Now</em>}</button>}
                  <span className="small dim">{changes[v.id] ?? "…"}</span>
                </div>
                <div className="vh-acts">
                  <button className="icon-btn" title={on ? "Stop" : "Hear the first 4 bars"} aria-label={`${on ? "Stop" : "Hear"} ${what}`} onClick={() => void listen(v)}>{on && !hearing.ready ? <span className="small">…</span> : <Icon name={on ? "stop" : "play"} size={15} />}</button>
                  <button className="icon-btn" title="Open as a separate copy" aria-label={`Open ${what} as a copy`} disabled={busy} onClick={() => void openCopy(v)}><Icon name="copy" size={15} /></button>
                  <button className="icon-btn danger" title="Delete this version" aria-label={`Delete ${what}`} disabled={busy}
                    onClick={() => { if ((v.kind !== "named" && !v.starred) || confirm(`Delete "${title}"? It is marked to be kept.`)) void act(() => deleteVersion(v.id)); }}><Icon name="trash" size={15} /></button>
                  {i > 0 && <button className="btn small" disabled={busy} aria-label={`Restore ${what}`} onClick={() => void act(() => restoreVersion(v), "Restored. What you had is still here, one row below")}>Restore</button>}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </Sheet>
  );
}
