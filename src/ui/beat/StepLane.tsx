/** The graph under the grid for the selected channel: drag across it to draw velocity, chance, timing, pitch, pan or rolls. */
import { useState, type PointerEvent } from "react";
import type { Channel, Step } from "../../../shared/project";
import { LANES, drawLane } from "../../../shared/steplanes";
import { patchSteps, type StepPatch } from "../../../shared/patterntools";
import { editRow } from "./actions";
import { follow } from "./grid-input";
import { useRack } from "./rack-store";

const set = (steps: Step[], i: number, patch: StepPatch) => patchSteps(steps, i, i, patch);

export function StepLane({ ch, steps, own, length }: { ch: Channel; steps: Step[]; own: number; length: number }) {
  const laneId = useRack((s) => s.lane), setLane = useRack((s) => s.setLane);
  const [hover, setHover] = useState<number | null>(null);
  const lane = LANES.find((l) => l.id === laneId) ?? LANES[0]!;
  const byIndex = new Map(steps.map((s) => [s.index, s] as const).reverse());

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || (e.button !== 0 && e.button !== 2)) return;
    e.preventDefault();
    const box = e.currentTarget;
    const at = (ev: { clientX: number; clientY: number }) => {
      const cells = box.children;
      const a = cells[0]!.getBoundingClientRect();
      const pitch = cells.length > 1 ? cells[1]!.getBoundingClientRect().left - a.left : a.width;
      return { i: Math.max(0, Math.min(own - 1, Math.floor((ev.clientX - a.left) / pitch))), y: Math.max(0, Math.min(1, (a.bottom - ev.clientY) / a.height)) };
    };
    const reset = e.button === 2;
    let last = at(e);
    const draw = (to: typeof last) => {
      setHover(to.i);
      editRow(ch.id, (now) => {
        const next = drawLane(now, reset ? { ...lane, patch: () => lane.reset } : lane, last, to, set);
        return next.every((s, k) => s === now[k]) ? now : next;
      });
      last = to;
    };
    draw(last);
    follow(e, (ev) => draw(at(ev)), () => setHover(null));
  };
  const shown = hover === null ? null : byIndex.get(hover);
  return (
    <div className="rack-row step-lane" style={{ ["--row" as string]: ch.color }} role="group" aria-label={`${lane.label} graph for ${ch.name}`}>
      <div className="rack-chan lane-head">
        <span className="small ellipsis" aria-live="off"><b>{ch.name}</b> <span className="dim">{shown ? `step ${hover! + 1}: ${lane.text(shown)}` : steps.length ? lane.tip : "Add steps to draw"}</span></span>
        <div className="lane-kinds" role="radiogroup" aria-label="Graph shows">
          {LANES.map((l) => <button key={l.id} role="radio" aria-checked={l === lane} className={`mini-btn ${l === lane ? "on" : ""}`} title={l.tip} onClick={() => setLane(l.id)}>{l.label}</button>)}
        </div>
      </div>
      <div className={`lane-bars no-longpress ${lane.bipolar ? "bipolar" : ""}`} onPointerDown={down} onContextMenu={(e) => e.preventDefault()}
        title="Drag across to draw. Right-drag puts steps back to normal.">
        {Array.from({ length }, (_, i) => {
          const s = byIndex.get(i % own), h = s ? lane.height(s) * 100 : 0;
          const bar = !s ? null : lane.bipolar ? { bottom: `${Math.min(50, h)}%`, height: `max(3px, ${Math.abs(h - 50)}%)` } : { bottom: 0, height: `${h}%` };
          return <span key={i} className={`lane-slot ${i >= own ? "ghost" : ""}`}>{bar && <i style={bar} />}</span>;
        })}
      </div>
    </div>
  );
}
