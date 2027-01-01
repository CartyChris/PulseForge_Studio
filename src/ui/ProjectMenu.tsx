/** Project menu: new/templates, open, save as, duplicate, portable import/export, WAV/MIDI export. */
import { sessionSheet } from "../../shared/session-sheet";
import { useEffect, useRef, useState } from "react";
import { useStudio, pickFields, keepBeforeLeaving } from "../state/store";
import { listProjects, loadProjectWithRecovery, deleteProject, duplicateProject, PROJECT_TEMPLATES, importPortableProject, saveProject, type ProjectListEntry } from "../storage/projects";
import { ensureProjectAssetsLoaded } from "../audio/assets";
import { getHost } from "../host/adapter";
import { newId } from "../../shared/project";
import { engine } from "../engine/engine";
import { later } from "./shell/later";
import { Portal, placeMenu } from "./shell/Portal";
import { backUpEverything, restoreFromBackup } from "./backup-actions";
import { openPanel } from "./SafetyHost";
import { useEscape } from "./shell/escape";
import { askText } from "./shell/Ask";

export const ExportDialog = later(() => import("./ExportDialog").then((m) => m.ExportDialog));

type Dialog = null | "open" | "new" | "saveas" | "export";

export function ProjectMenu() {
  const { project, setProject, save, toast } = useStudio(pickFields("project", "setProject", "save", "toast"));
  const [menuAt, setMenuAt] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const menuOpen = menuAt !== null;
  const setMenuOpen = (open: boolean) => {
    if (!open) return setMenuAt(null);
    const r = ref.current?.getBoundingClientRect();
    if (r) setMenuAt(placeMenu(r, 280, 380));
  };
  const [dialog, setDialog] = useState<Dialog>(null);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEscape(() => setMenuAt(null), menuOpen);
  // the menu is portaled to <body>, so "outside" means outside both the button and the menu
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !menuRef.current?.contains(t)) setMenuAt(null);
    };
    const gone = () => setMenuAt(null);
    window.addEventListener("mousedown", close);
    window.addEventListener("resize", gone);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("resize", gone); };
  }, [menuOpen]);

  const openProject = async (id: string) => {
    engine.stop();
    if (!(await keepBeforeLeaving())) return; // reopening the same song must not go back to before your last edits
    const rec = await loadProjectWithRecovery(id);
    if (!rec) return toast("Project could not be loaded", "error");
    setProject(rec.project);
    await ensureProjectAssetsLoaded(rec.project);
    if (rec.recovered) toast("Recovered a newer autosave of this project", "info");
    if (rec.warning) toast(rec.warning, "error");
    setDialog(null);
  };

  const importPortable = async () => {
    const files = await getHost().importFiles({ accept: [".pfproj", ".zip"], multiple: false });
    if (!files[0]) return;
    try {
      const imported = await importPortableProject(files[0].data);
      await openProject(imported.id);
      toast(`Imported "${imported.name}"`, "success");
    } catch (e) {
      toast(`Import failed: ${e}`, "error");
    }
  };

  const renameSong = async () => {
    const name = await askText("Song name", useStudio.getState().project.name);
    if (!name || name === useStudio.getState().project.name) return;
    useStudio.getState().update((p) => ({ ...p, name }));
    await save();
    window.dispatchEvent(new Event("pf-projects-changed"));
  };
  useEffect(() => {
    const open = (e: Event) => { const what = (e as CustomEvent<Dialog | "rename">).detail; if (what === "rename") void renameSong(); else setDialog(what); };
    window.addEventListener("pf-project", open);
    return () => window.removeEventListener("pf-project", open);
  });

  const item = (label: string, action: () => void, hint?: string) => (
    <div className="result" role="menuitem" tabIndex={0}
      onClick={() => { setMenuOpen(false); action(); }}
      onKeyDown={(e) => e.key === "Enter" && (setMenuOpen(false), action())}>
      <span>{label}</span>{hint && <span className="kbd">{hint}</span>}
    </div>
  );

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button className="tbtn proj-btn" title={`Project menu: ${project.name}`} aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
        <span className="proj-name">{project.name}</span> ▾
      </button>
      {menuAt && (
        <Portal>
        <div ref={menuRef} className="palette menu-pop" style={{ left: menuAt.left, top: menuAt.top, width: 280 }} role="menu" aria-label="Project">
          <div className="results" style={{ borderTop: "none", maxHeight: menuAt.maxHeight - 16 }}>
            {item("New Project…", () => setDialog("new"))}
            {item("Open Project…", () => setDialog("open"))}
            {item("Save", () => save(true), "⌘S")}
            {item("Rename…", () => void renameSong())}
            {item("Save As…", () => setDialog("saveas"))}
            {item("Duplicate Project", async () => {
              await save();
              const copy = await duplicateProject(project.id);
              if (copy) { await openProject(copy.id); toast(`Duplicated as "${copy.name}"`, "success"); }
            })}
            {item("Version History…", () => openPanel("versions"))}
            {item("Undo History…", () => openPanel("undo"))}
            {item("Share as Link…", () => openPanel("share"))}
            {item("Export…", () => setDialog("export"))}
            {item("Export Portable Project (.pfproj)", async () => {
              await save();
              try { const note = await (await import("../audio/export")).exportPortable(project); toast(`Portable project exported${note && `. ${note}`}`, "success"); }
              catch (e) { toast(String(e), "error"); }
            })}
            {item("Import Portable Project…", importPortable)}
            {item("Back Up All Projects (.pfbackup)…", () => void backUpEverything())}
            {item("Restore From Backup…", () => void restoreFromBackup())}
            {item("Export MIDI (.mid)", async () => {
              try { await (await import("../audio/export")).exportMidi(project, useStudio.getState().selection.patternId); toast("MIDI exported", "success"); }
              catch (e) { toast(String(e), "error"); }
            })}
            {item("Export Session Sheet with comments (.md)", async () => {
              try {
                const md = sessionSheet(project, { exportedFile: `${project.name}.wav` });
                await getHost().exportFiles([{ name: `${project.name} - session sheet.md`, mime: "text/markdown", data: new Blob([md], { type: "text/markdown" }) }]);
                toast("Session sheet exported: send it with your WAV so collaborators can comment by bar and time", "success");
              } catch (e) { toast(String(e), "error"); }
            })}
          </div>
        </div>
        </Portal>
      )}
      <Portal>
      {dialog === "open" && <OpenDialog onOpen={openProject} onClose={() => setDialog(null)} />}
      {dialog === "new" && <NewDialog onClose={() => setDialog(null)} onOpen={openProject} />}
      {dialog === "saveas" && (
        <NameDialog
          title="Save As"
          initial={`${project.name} copy`}
          onSubmit={async (name) => {
            const copy = { ...project, id: newId("proj"), name };
            await saveProject(copy);
            setProject(copy);
            toast(`Saved as "${name}"`, "success");
            setDialog(null);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "export" && <ExportDialog onClose={() => setDialog(null)} />}
      </Portal>
    </div>
  );

  function NewDialog({ onClose, onOpen }: { onClose: () => void; onOpen: (id: string) => void }) {
    const [name, setName] = useState("Untitled");
    const [templateId, setTemplateId] = useState("beat-rack");
    useEscape(onClose);
    return (
      <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <div className="modal" role="dialog" aria-label="New project">
          <h2>New Project</h2>
          <div className="field"><label>Name</label>
            <input value={name} aria-label="Name" onChange={(e) => setName(e.target.value)} autoFocus /></div>
          <div className="field"><label>Template</label>
            <select value={templateId} aria-label="Template" onChange={(e) => setTemplateId(e.target.value)}>
              {PROJECT_TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.name} — {t.description}</option>)}
            </select></div>
          <div className="row end">
            <button className="btn" onClick={onClose}>Cancel</button>
            <button className="btn primary" onClick={async () => {
              const tpl = PROJECT_TEMPLATES.find((t) => t.id === templateId)!;
              const p = { ...tpl.create(), name };
              await saveProject(p);
              onOpen(p.id);
            }}>Create</button>
          </div>
        </div>
      </div>
    );
  }
}

function OpenDialog({ onOpen, onClose }: { onOpen: (id: string) => void; onClose: () => void }) {
  const [projects, setProjects] = useState<ProjectListEntry[]>([]);
  const toast = useStudio((s) => s.toast);
  const refresh = () => listProjects().then(setProjects);
  useEffect(() => { refresh(); }, []);
  useEscape(onClose);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="Open project" style={{ minWidth: 520 }}>
        <h2>Open Project</h2>
        {!projects.length && <p className="dim">No saved projects yet.</p>}
        {projects.map((p) => (
          <div key={p.id} className="take-row">
            <span style={{ flex: 1 }}>{p.name}</span>
            <span className="dim small">{p.bpm} BPM · {new Date(p.modifiedAt).toLocaleString()}</span>
            <button className="btn small primary" onClick={() => onOpen(p.id)}>Open</button>
            <button className="btn small danger" onClick={async () => {
              if (confirm(`Delete "${p.name}"? This cannot be undone.`)) {
                await deleteProject(p.id);
                toast(`Deleted "${p.name}"`);
                refresh();
              }
            }}>Delete</button>
          </div>
        ))}
        <div className="row end"><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

function NameDialog({ title, initial, onSubmit, onClose }: { title: string; initial: string; onSubmit: (name: string) => void; onClose: () => void }) {
  const [name, setName] = useState(initial);
  useEscape(onClose);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label={title}>
        <h2>{title}</h2>
        <div className="field"><label>Name</label>
          <input value={name} aria-label="Name" autoFocus onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && onSubmit(name)} /></div>
        <div className="row end">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={() => onSubmit(name)}>OK</button>
        </div>
      </div>
    </div>
  );
}
