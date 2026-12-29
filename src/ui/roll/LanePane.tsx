/** Velocity / Pan / Chance lane: draw freehand, ⇧ for a straight line, ⌘ or Ctrl to scale. */
import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import type { Note } from "../../../shared/project";
import { columnAt, laneScope, laneStroke, scaleLane, type Lane } from "../../../shared/rolltools";
import { LANE_H, laneH } from "./draw";

const NAMES: Record<Lane, string> = { velocity: "Vel", pan: "Pan", chance: "Chance" };
const TITLE: Record<Lane, string> = { velocity: "how loud each note is", pan: "left or right for each note (up = right)", chance: "how often each note plays" };

export function LanePane({ canvasRef, lane, setLane, notes, selected, tickAt, reach, preview, commit }: {
  canvasRef: RefObject<HTMLCanvasElement>;
  lane: Lane; setLane: (l: Lane) => void;
  notes: Note[]; selected: string[];
  tickAt: (clientX: number) => number;
  /** how far from a note's start a tap still counts, in ticks */
  reach: number;
  preview: (n: Note[] | null) => void;
  commit: (n: Note[]) => void;
}) {
  const down = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    const el = e.currentTarget, id = e.pointerId;
    const top = el.getBoundingClientRect().top;
    const at = (ev: { clientX: number; clientY: number }) => ({ tick: tickAt(ev.clientX), h: Math.max(0, Math.min(1, laneH(ev.clientY - top))) });
    const start = at(e), y0 = e.clientY;
    const mode = e.metaKey || e.ctrlKey ? "scale" : e.shiftKey ? "line" : "free";
    /** a line begins and ends on the closest column, so its first and last notes are never missed by a pixel */
    const onColumn = (q: { tick: number; h: number }) => ({ ...q, tick: columnAt(notes, q.tick, reach)[0]?.startTick ?? q.tick });
    const sel = new Set(selected);
    const some = notes.some((n) => sel.has(n.id));
    const scope = mode === "scale" ? new Set(notes.filter((n) => !some || sel.has(n.id)).map((n) => n.id)) : laneScope(notes, sel, start.tick, reach);
    let last = start, now = mode === "scale" ? notes : laneStroke(notes, lane, start, start, scope, reach);
    preview(now);
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      const p = at(ev);
      if (mode === "scale") now = scaleLane(notes, lane, 1 + (y0 - ev.clientY) / (LANE_H * 0.6), scope);
      else if (mode === "line") now = laneStroke(notes, lane, onColumn(start), onColumn(p), scope, 0);
      else now = laneStroke(now, lane, last, p, scope, reach);
      last = p;
      preview(now);
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      preview(null);
      if (ev.type === "pointerup" && now.some((n, i) => n !== notes[i])) commit(now);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };
  return (
    <div className="velocity-lane roll-lane">
      <select className="sel" value={lane} onChange={(e) => setLane(e.target.value as Lane)} aria-label="Lane mode" title={`Lane: ${TITLE[lane]}`}>
        {(Object.keys(NAMES) as Lane[]).map((l) => <option key={l} value={l}>{NAMES[l]}</option>)}
      </select>
      <canvas ref={canvasRef} role="img" aria-label={`${NAMES[lane]} lane: ${TITLE[lane]}. With the keyboard, use Edit, Shape velocity.`}
        title={`Drag to set ${TITLE[lane]}. ⇧ drag: straight line. ⌘ drag up or down: scale the selection. Start on a selected note to change only the selection`}
        onPointerDown={down} />
    </div>
  );
}
