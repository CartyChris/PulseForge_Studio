/** Right-click / press and hold on a step: everything one hit can do. Works on all selected steps at once. */
import { useEffect, useRef } from "react";
import { PLAYS, ROLLS } from "../../../shared/steplanes";
import type { StepPatch } from "../../../shared/patterntools";
import { useStudio } from "../../state/store";
import { Portal, clampToWindow } from "../shell/Portal";
import { copySel, deleteSel, nudgeSel, pasteAt, patchSel, selectedSteps } from "./actions";
import { selSpan, useRack } from "./rack-store";

export function StepEditor() {
  const editor = useRack((s) => s.editor), clip = useRack((s) => s.clip), set = useRack((s) => s.set);
  useStudio((s) => s.project); // redraw as the steps change
  const box = useRef<HTMLDivElement>(null);
  const close = () => { const back = useRack.getState().editor?.back; set({ editor: null }); back?.focus(); };
  useEffect(() => {
    if (!editor) return;
    if (editor.back) box.current?.querySelector<HTMLElement>("input")?.focus();
    const outside = (e: Event) => { if (!box.current?.contains(e.target as Node)) set({ editor: null }); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("pointerdown", outside, true); window.removeEventListener("keydown", esc, true); };
  }, [editor]);
  if (!editor) return null;
  const { sel } = editor, picked = selectedSteps(sel), st = picked[0];
  const patch = (p: StepPatch) => patchSel(sel, p);
  const [lo, hi] = selSpan(sel);
  const slider = (label: string, value: number, min: number, max: number, step: number, text: string, to: (v: number) => StepPatch) => (
    <div className="knob-row"><label>{label}</label>
      <input type="range" aria-label={label} aria-valuetext={text} min={min} max={max} step={step} value={value} onChange={(e) => patch(to(Number(e.target.value)))} />
      <span className="val">{text}</span></div>
  );
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const plays = st?.every ? st.every.join(":") : "";
  const choices = [...PLAYS, ...(st?.every && !PLAYS.some((p) => p.join(":") === plays) ? [st.every] : [])];
  return (
    <Portal>
      <div ref={box} className="modal step-pop" role="dialog" aria-label={picked.length > 1 ? `Edit ${picked.length} steps` : `Edit step ${lo + 1}`} style={clampToWindow(editor.x, editor.y, 340, 372)}>
        <h2 style={{ fontSize: 13 }}>{hi > lo || picked.length > 1 ? `${picked.length} step${picked.length === 1 ? "" : "s"} selected` : `Step ${lo + 1}`}</h2>
        {st ? (
          <>
            {slider("Velocity", st.velocity, 0.05, 1, 0.01, pct(st.velocity), (velocity) => ({ velocity }))}
            {slider("Chance", st.probability, 0.05, 1, 0.01, pct(st.probability), (probability) => ({ probability }))}
            {slider("Timing", st.micro, -12, 12, 1, st.micro ? `${Math.abs(st.micro)} ${st.micro < 0 ? "early" : "late"}` : "on time", (micro) => ({ micro }))}
            {slider("Pitch", st.pitch ?? 0, -24, 24, 1, `${(st.pitch ?? 0) > 0 ? "+" : ""}${st.pitch ?? 0} st`, (pitch) => ({ pitch }))}
            {slider("Pan", st.pan ?? 0, -1, 1, 0.05, st.pan ? `${Math.round(Math.abs(st.pan) * 100)}% ${st.pan < 0 ? "L" : "R"}` : "centre", (pan) => ({ pan: Math.abs(pan) < 0.01 ? 0 : pan }))}
            <div className="knob-row"><label>Roll</label>
              <div className="seg step-roll" role="radiogroup" aria-label="Roll">
                {ROLLS.map((n) => <button key={n} role="radio" aria-checked={(st.ratchet ?? 1) === n} className={(st.ratchet ?? 1) === n ? "on" : ""} title={n === 1 ? "One hit" : `${n} even hits inside the step`} onClick={() => patch({ ratchet: n })}>{n}</button>)}
              </div></div>
            <div className="knob-row"><label>Plays</label>
              <select className="sel" aria-label="Plays" value={plays} onChange={(e) => patch({ every: e.target.value ? (e.target.value.split(":").map(Number) as [number, number]) : null })}>
                <option value="">every time</option>
                {choices.map(([a, b]) => <option key={`${a}:${b}`} value={`${a}:${b}`}>{a} of {b}</option>)}
              </select></div>
          </>
        ) : <p className="small dim">No hits in here yet.</p>}
        <div className="row wrap step-acts">
          <button className="btn small" title="Move one step earlier" aria-label="Move earlier" onClick={() => { nudgeSel(sel, -1); follow(-1); }}>←</button>
          <button className="btn small" title="Move one step later" aria-label="Move later" onClick={() => { nudgeSel(sel, 1); follow(1); }}>→</button>
          <button className="btn small" onClick={() => copySel(sel)}>Copy</button>
          <button className="btn small" disabled={!clip} onClick={() => { pasteAt(sel.chA, lo); close(); }}>Paste</button>
          <button className="btn small" onClick={() => { deleteSel(sel); close(); }}>Delete</button>
          <button className="btn small primary" onClick={close}>Done</button>
        </div>
      </div>
    </Portal>
  );
  /** the editor goes with the steps it moves */
  function follow(by: number) {
    const moved = useRack.getState().sel;
    const len = useStudio.getState().project.patterns.find((p) => p.id === sel.patternId)?.lengthSteps ?? 0;
    if (moved && editor && lo + by >= 0 && hi + by < len) set({ editor: { ...editor, sel: moved } });
  }
}
