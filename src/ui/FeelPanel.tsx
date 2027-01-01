/** Feel templates: save how a channel swings and breathes, then lay that over any other channel. */
import { useEffect, useState } from "react";
import { useStudio, pickFields } from "../state/store";
import { allFeels, useFeels } from "../state/feels";
import { applyFeel, applyFeelToNotes, feelFromSteps, type Feel } from "../../shared/feel";
import { newId } from "../../shared/project";
import { trackLength } from "../../shared/stepplay";
import { Icon } from "./shell/Icons";
import { useEscape } from "./shell/escape";
import { askText } from "./shell/Ask";

export function FeelPanel({ onClose }: { onClose: () => void }) {
  const { project, selection, update, toast } = useStudio(pickFields("project", "selection", "update", "toast"));
  const { mine, load, save, remove } = useFeels();
  const [amount, setAmount] = useState(1);
  useEscape(onClose);
  const pattern = project.patterns.find((p) => p.id === selection.patternId) ?? project.patterns[0];
  const channel = project.channels.find((c) => c.id === selection.channelId);
  const [scope, setScope] = useState<"one" | "all">(channel ? "one" : "all");
  useEffect(() => { void load().catch(() => {}); }, [load]);
  if (!pattern) return null;
  const targets = scope === "one" && channel ? [channel] : project.channels;

  const apply = (feel: Feel) => {
    const has = targets.some((c) => pattern.steps[c.id]?.length || pattern.notes[c.id]?.length);
    if (!has) return toast("Nothing is played there yet, so there is nothing to move", "error");
    update((p) => ({
      ...p,
      patterns: p.patterns.map((x) => {
        if (x.id !== pattern.id) return x;
        const steps = { ...x.steps }, notes = { ...x.notes }, swing = x.swing || p.swing;
        for (const c of targets) {
          if (steps[c.id]) steps[c.id] = applyFeel(steps[c.id]!, feel, swing, amount);
          if (notes[c.id]) notes[c.id] = applyFeelToNotes(notes[c.id]!, feel, swing, amount);
        }
        return { ...x, steps, notes };
      }),
    }));
    toast(`"${feel.name}" on ${scope === "one" && channel ? channel.name : "every channel"}. Undo with ⌘Z.`, "success");
  };
  const saveMine = async () => {
    if (!channel) return toast("Select the channel whose feel you want to save", "error");
    const id = newId("feel");
    if (!feelFromSteps(pattern.steps[channel.id] ?? [], trackLength(pattern, channel.id), 0, "", id)) return toast(`${channel.name} has no steps to learn a feel from`, "error");
    const name = await askText("Name this feel", `${channel.name} feel`);
    if (!name) return;
    try {
      await save(feelFromSteps(pattern.steps[channel.id]!, trackLength(pattern, channel.id), pattern.swing || project.swing, name, id)!);
      toast(`Feel "${name}" saved. It's there in every song.`, "success");
    } catch { toast("This browser wouldn't store the feel", "error"); }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="Feel templates" style={{ width: "min(560px, calc(100vw - 24px))" }}>
        <div className="row"><h2 style={{ margin: 0 }}>Feel</h2><div className="spacer" /><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" /></button></div>
        <p className="small dim">Moves hits early or late and shapes their accents. Which notes play never changes.</p>
        <div className="row wrap" style={{ gap: 10, marginBottom: 10 }}>
          <div className="seg" role="radiogroup" aria-label="Apply to">
            <button role="radio" aria-checked={scope === "one"} className={scope === "one" ? "on" : ""} disabled={!channel} onClick={() => setScope("one")}>{channel?.name ?? "No channel selected"}</button>
            <button role="radio" aria-checked={scope === "all"} className={scope === "all" ? "on" : ""} onClick={() => setScope("all")}>Every channel</button>
          </div>
          <label className="row small">Amount
            <input type="range" min={0.1} max={1} step={0.05} value={amount} onChange={(e) => setAmount(Number(e.target.value))} aria-label="Feel amount" />
            <span className="mono">{Math.round(amount * 100)}%</span></label>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 8 }}>
          {allFeels(mine).map((f) => (
            <div key={f.id} className="row" style={{ gap: 2, alignItems: "stretch" }}>
              <button className="card groove-card" style={{ flex: 1, minWidth: 0 }} onClick={() => apply(f)}>
                <b>{f.name}</b>
                <svg viewBox="0 0 96 20" width="100%" height={20} aria-hidden preserveAspectRatio="none">
                  {f.timing.slice(0, 16).map((t, i) => <rect key={i} x={i * 6 + 1 + t / 5} y={20 - 14 * Math.min(1.4, f.accent[i] ?? 1)} width={3} height={20} fill={i % 4 === 0 ? "var(--accent)" : "var(--dim)"} />)}
                </svg>
                <span className="faint small">{f.tip ?? "Yours"}</span>
              </button>
              {!f.tip && <button className="mini-btn" aria-label={`Delete ${f.name}`} title="Delete" onClick={() => { if (confirm(`Delete the feel "${f.name}"?`)) void remove(f.id).catch(() => toast("This browser wouldn't delete it", "error")); }}>✕</button>}
            </div>
          ))}
        </div>
        <div className="row end" style={{ marginTop: 12 }}>
          <button className="btn primary" onClick={() => void saveMine()} disabled={!channel}>Save {channel ? `"${channel.name}"` : "a channel"} as a feel</button>
        </div>
      </div>
    </div>
  );
}
