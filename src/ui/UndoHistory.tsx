/** The undo history as a list: every step in words. Click one to go straight there, back or forward. */
import { useEffect, useRef } from "react";
import { stepLabel } from "../../shared/project-diff";
import type { Project } from "../../shared/project";
import { useStudio, pickFields } from "../state/store";
import { Sheet } from "./shell/Sheet";

/** Words for each step, worked out once per pair of states and forgotten together with them. */
const labels = new WeakMap<Project, WeakMap<Project, string>>();
function labelOf(a: Project, b: Project): string {
  let of = labels.get(a);
  if (!of) labels.set(a, (of = new WeakMap()));
  let text = of.get(b);
  if (text === undefined) of.set(b, (text = stepLabel(a, b)));
  return text;
}

export function UndoHistory({ onClose }: { onClose: () => void }) {
  const { undoStack, redoStack, project, jumpTo } = useStudio(pickFields("undoStack", "redoStack", "project", "jumpTo"));
  const states = [...undoStack, project, ...[...redoStack].reverse()];
  const now = undoStack.length;
  const here = useRef<HTMLButtonElement>(null);
  useEffect(() => { here.current?.scrollIntoView({ block: "nearest" }); }, [now]);
  return (
    <Sheet title="Undo history" icon="undo" width={460} onClose={onClose}>
      <p className="small dim">Click a step to go back to right after it. Steps below “you are here” come back too, until you make a new edit. {states.length < 2 && "Nothing to undo yet."}</p>
      <div className="uh-list" role="listbox" aria-label="Steps">
        {states.map((s, i) => (
          <button key={i} ref={i === now ? here : null} role="option" aria-selected={i === now} className={`uh-step ${i === now ? "on" : i > now ? "undone" : ""}`} onClick={() => jumpTo(i)}>
            <span className="mono dim">{i || "•"}</span>
            <span className="grow">{i ? labelOf(states[i - 1]!, s) : "Where this list starts"}</span>
            {i === now && <em className="pill ok">You are here</em>}
          </button>
        ))}
      </div>
    </Sheet>
  );
}
