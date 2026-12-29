/** Melody toolbar: record what you play, capture what you just played, or enter it step by step. */
import { useEffect, useState } from "react";
import { INPUT_GRIDS, type InputGrid } from "../../../shared/live-record";
import { capture, setLivePrefs, stepBack, stepRest, toggleRecording, toggleStepInput, useLive } from "../../state/live";
import { useStudio } from "../../state/store";
import { Icon } from "../shell/Icons";
import { ShowAt } from "../shell/Level";
import { placeMenu, Portal } from "../shell/Portal";
import { TypingButton } from "./LivePanel";

export function LiveRecControls() {
  const { rec, canCapture, step, typing, midiStatus } = useLive();
  const [at, setAt] = useState<DOMRect | null>(null);
  const on = rec !== "off";
  return (
    <span className="live-rec">
      <TypingButton />
      <button className={`btn small rec ${on ? "on" : ""}`} aria-pressed={on} onClick={(e) => { toggleRecording(); e.currentTarget.blur(); }}
        title={`Record what you play into this pattern${typing || midiStatus === "on" ? " (R)" : ". Turn on the typing keyboard (N) or a MIDI controller to play"}`}>
        <Icon name="record" size={13} /> {rec === "count-in" ? "Count-in…" : on ? "Recording" : "Rec"}
      </button>
      <button className="btn small" aria-label="Recording options" title="Recording options: quantize, overdub or replace, count-in" aria-expanded={!!at}
        onClick={(e) => setAt(at ? null : e.currentTarget.getBoundingClientRect())}><Icon name="chevronDown" size={13} /></button>
      <button className="btn small" disabled={!canCapture || on} onClick={capture} title="Not recording, but played something good? This turns it into notes">Capture</button>
      <ShowAt min="intermediate">
        <button className={`btn small ${step ? "primary" : ""}`} aria-pressed={step} onClick={(e) => { toggleStepInput(); e.currentTarget.blur(); }}
          title="Step input: with the pencil on, each note or chord you play is written at the cursor, which moves on by the snap grid. Backspace steps back, . is a rest">Step</button>
        {step && <><button className="btn small" onClick={stepBack} title="Step back and clear (Backspace)" aria-label="Step back">⌫</button><button className="btn small" onClick={stepRest} title="Leave a rest (.)">Rest</button></>}
      </ShowAt>
      {at && <Options at={at} onClose={() => setAt(null)} />}
    </span>
  );
}

function Options({ at, onClose }: { at: DOMRect; onClose: () => void }) {
  const { replace, grid, strength } = useLive();
  const { project, update } = useStudio();
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
    // once: the studio's own Esc re-renders this mid-key-press, and a listener added again then would miss it
  }, []);
  return (
    <Portal>
      <div className="brain-scrim" onMouseDown={onClose} />
      <div className="brain-pop" role="dialog" aria-label="Recording options" style={{ width: 270, overflowY: "auto", ...placeMenu(at, 270, 280) }}>
        <div className="seg" role="radiogroup" aria-label="Recording mode">
          <button role="radio" aria-checked={!replace} className={replace ? "" : "on"} title="Add to the notes already there" onClick={() => setLivePrefs({ replace: false })}>Overdub</button>
          <button role="radio" aria-checked={replace} className={replace ? "on" : ""} title="Clear this part's notes in this pattern first" onClick={() => setLivePrefs({ replace: true })}>Replace</button>
        </div>
        <label className="field small">Quantize as you play
          <select className="sel" value={grid} onChange={(e) => setLivePrefs({ grid: e.target.value as InputGrid })}>
            {INPUT_GRIDS.map((g) => <option key={g.id} value={g.id}>{g.id === "off" ? "Off (exactly as played)" : g.id.endsWith("T") ? `${g.id.slice(0, -1)} triplets` : g.id}</option>)}
          </select>
        </label>
        <label className="field small">Strength: {Math.round(strength * 100)}%
          <input type="range" min={0} max={1} step={0.05} value={strength} disabled={grid === "off"} onChange={(e) => setLivePrefs({ strength: Number(e.target.value) })} />
        </label>
        <label className="field small">Count-in
          <select className="sel" value={project.countInBars} onChange={(e) => update((p) => ({ ...p, countInBars: Number(e.target.value) }))}>
            {[0, 1, 2].map((n) => <option key={n} value={n}>{n === 0 ? "None" : `${n} bar${n > 1 ? "s" : ""}`}</option>)}
          </select>
        </label>
        <label className="row small"><input type="checkbox" checked={project.metronome} onChange={() => update((p) => ({ ...p, metronome: !p.metronome }))} />Metronome while recording</label>
      </div>
    </Portal>
  );
}

/** Where the next step-input note goes. */
export function StepCursor({ pxPerTick, patternTicks, height }: { pxPerTick: number; patternTicks: number; height: number }) {
  const { step, stepTick } = useLive();
  return step ? <div className="step-cursor" style={{ left: (stepTick % patternTicks) * pxPerTick, height }} /> : null;
}
