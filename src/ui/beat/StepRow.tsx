/** One channel of the rack. Memoized on plain values, so an edit in one row redraws that row only. */
import { memo, type CSSProperties } from "react";
import type { Channel, Step } from "../../../shared/project";
import { describeStep } from "../../../shared/steplanes";
import { useStudio } from "../../state/store";
import { ShowAt } from "../shell/Level";
import { deleteChannel, generators, patchChannel, renameChannel, setRowLength } from "./actions";
import { dragRow, gridClick, gridContextMenu, gridFocus, gridKeyDown, gridMouseDown, gridPointerDown } from "./grid-input";
import { renderCount } from "./rack-store";
import { NumBox } from "../shell/NumBox";

export const COLORS = ["#e8663c", "#ffd166", "#4cc2ff", "#8ef58a", "#7b6cff", "#ff7bd5", "#5ad9c9", "#f5a623"];

interface Props {
  ch: Channel;
  steps: Step[];
  noteCount: number;
  /** columns drawn, and where this row starts over */
  length: number;
  own: number;
  beat: number;
  bar: number;
  /** selected columns, "lo-hi" or "" */
  sel: string;
  /** column Tab lands on, or -1 */
  tab: number;
  selected: boolean;
  /** a dragged row would land here */
  drop: "" | "move" | "copy";
  onMenu: (channelId: string, at: DOMRect) => void;
}

const marks = (s: Step, hits: number) => {
  const roll = s.ratchet ?? hits;
  return (
    <>
      <span className="vel" style={{ height: `${(1 - s.velocity) * 100}%` }} />
      {roll > 1 && <span className="mk-roll" style={{ "--n": roll } as CSSProperties} />}
      {s.probability < 1 && <span className="mk-chance" />}
      {!!s.pitch && <span className="mk-pitch">{s.pitch > 0 ? "+" : "−"}{Math.abs(s.pitch)}</span>}
      {s.every && <span className="mk-every">{s.every[0]}:{s.every[1]}</span>}
    </>
  );
};

export const StepRow = memo(function StepRow({ ch, steps, noteCount, length, own, beat, bar, sel, tab, selected, drop, onMenu }: Props) {
  renderCount.rows++;
  const at = new Map<number, Step[]>();
  for (const s of steps) { const here = at.get(s.index); if (here) here.push(s); else at.set(s.index, [s]); }
  const [lo, hi] = sel ? sel.split("-").map(Number) as [number, number] : [-1, -2];
  const openRoll = () => { const s = useStudio.getState(); s.select({ channelId: ch.id }); s.setTab("piano-roll"); };
  return (
    <div className={`rack-row ${drop ? `drop-${drop}` : ""}`} data-ch={ch.id} style={{ "--row": ch.color } as CSSProperties} role="row" aria-label={ch.name}>
      <div className={`rack-chan ${selected ? "selected" : ""}`} role="rowheader">
        <div className="chan-color" style={{ background: ch.color }} title="Drag to move this row, click to change its color"
          onPointerDown={(e) => { if (e.button === 0) dragRow(e, ch.id, false, undefined, () => patchChannel(ch.id, { color: COLORS[(COLORS.indexOf(ch.color) + 1) % COLORS.length]! })); }} />
        <span className="chan-name" title={`${ch.name} — click to select, double-click to rename`}
          onClick={() => useStudio.getState().select({ channelId: ch.id })}
          onDoubleClick={() => renameChannel(ch)}>
          {ch.name}{noteCount > 0 && <span className="dim"> ♪{noteCount}</span>}
        </span>
        <button className={`ms-btn m ${ch.muted ? "active" : ""}`} title="Mute" aria-pressed={ch.muted} aria-label={`Mute ${ch.name}`} onClick={() => patchChannel(ch.id, { muted: !ch.muted })}>M</button>
        <button className={`ms-btn s ${ch.soloed ? "active" : ""}`} title="Solo" aria-pressed={ch.soloed} aria-label={`Solo ${ch.name}`} onClick={() => patchChannel(ch.id, { soloed: !ch.soloed })}>S</button>
        <input type="range" style={{ width: 40 }} min={-30} max={6} step={0.5} value={ch.volumeDb} title={`Volume ${ch.volumeDb} dB`} aria-label={`${ch.name} volume`}
          onChange={(e) => patchChannel(ch.id, { volumeDb: Number(e.target.value) }, false)} />
        <input type="range" className="chan-pan" style={{ width: 30 }} min={-1} max={1} step={0.05} value={ch.pan} title={`Pan ${ch.pan}`} aria-label={`${ch.name} pan`}
          onChange={(e) => patchChannel(ch.id, { pan: Number(e.target.value) }, false)} />
        <button className="ms-btn chan-more" title="Fills, choke, length, copy and more" aria-haspopup="dialog" aria-label={`${ch.name} options`}
          onClick={(e) => { e.stopPropagation(); onMenu(ch.id, e.currentTarget.getBoundingClientRect()); }}>⋯</button>
      </div>

      <div className="steps" data-ch={ch.id} onPointerDown={gridPointerDown} onMouseDown={gridMouseDown} onClick={gridClick} onContextMenu={gridContextMenu} onKeyDown={gridKeyDown} onFocus={gridFocus}>
        {Array.from({ length }, (_, i) => {
          const here = at.get(i % own), st = here?.[0], ghost = i >= own;
          const words = st ? describeStep(st, here.length) : "";
          const label = `${ch.name}, step ${i + 1}, ${ghost ? `repeats step ${(i % own) + 1}, ` : ""}${st ? `on, ${words}` : "off"}`;
          return (
            <span role="gridcell" className="step-cell" key={i}>
              <button type="button" data-i={i} tabIndex={i === tab ? 0 : -1} aria-pressed={!!st} aria-label={label}
                title={st ? `Step ${i + 1}: ${words} — right-click or press and hold to edit` : `Step ${i + 1}`}
                className={`step${st ? " on" : ""}${i % beat === 0 ? " beat-start" : ""}${Math.floor(i / beat) % 2 ? " alt" : ""}${i && i % bar === 0 ? " bar-start" : ""}${ghost ? " ghost" : ""}${i === own && ghost ? " loop-start" : ""}${i >= lo && i <= hi ? " sel" : ""}`}>
                {st && marks(st, here.length)}
              </button>
            </span>
          );
        })}
      </div>

      <div className="row rack-tools" style={{ gap: 3 }}>
        <ShowAt min="intermediate"><RowLength ch={ch} own={own} length={length} /></ShowAt>
        <button className="mini-btn" title="Open on the Melody page" onClick={openRoll}>♪</button>
        <ShowAt min="intermediate"><button className="mini-btn" title="Even spread (Euclidean): share a number of hits out over the row" onClick={() => generators.euclidean(ch.id)}>E</button></ShowAt>
        <button className="mini-btn" title="Randomize: a new part that suits this drum" onClick={() => generators.randomize(ch.id)}>R</button>
        <ShowAt min="intermediate">
          <button className="mini-btn" title="Humanize velocities & timing" onClick={() => generators.humanize(ch.id)}>H</button>
          <button className="mini-btn" title="Generate variation" onClick={() => generators.variation(ch.id)}>V</button>
          <button className="mini-btn" title="Fill on the last beat" onClick={() => generators.fill(ch.id)}>F</button>
        </ShowAt>
        <ShowAt min="expert">
          <button className="mini-btn" title="Add ghost notes between hits" onClick={() => generators.ghosts(ch.id)}>G</button>
          <button className="mini-btn" title="Polyrhythm: a hit every so many steps" onClick={() => generators.poly(ch.id)}>P</button>
          <button className="mini-btn" title="Accent every 4th step" onClick={() => generators.accent(ch.id)}>A</button>
          <button className="mini-btn" title="Thin out (remove some off-beats)" onClick={() => generators.thin(ch.id)}>T</button>
          <button className="mini-btn" title="Reverse pattern in time" onClick={() => generators.reverse(ch.id)}>↔</button>
          <button className="mini-btn" title="Shift pattern one step later" onClick={() => generators.shift(ch.id, 1)}>→</button>
          <button className="mini-btn" title="Shift pattern one step earlier" onClick={() => generators.shift(ch.id, -1)}>←</button>
        </ShowAt>
        <button className="mini-btn" title="Delete channel" onClick={() => deleteChannel(ch)}>✕</button>
      </div>
    </div>
  );
});

/** How many steps before this row starts over. As long as the pattern = no loop of its own. */
export function RowLength({ ch, own, length }: { ch: Channel; own: number; length: number }) {
  return (
    <span className={`row-len ${own < length ? "on" : ""}`} title="This row's own length: it loops inside the pattern (polymeter)">
      <button className="mini-btn" aria-label={`${ch.name}: one step shorter`} disabled={own <= 1} onClick={() => setRowLength(ch.id, own - 1)}>−</button>
      <NumBox min={1} max={length} value={own} label={`${ch.name} length in steps`} onChange={(n) => setRowLength(ch.id, Math.round(n))} />
      <button className="mini-btn" aria-label={`${ch.name}: one step longer`} disabled={own >= length} onClick={() => setRowLength(ch.id, own + 1)}>+</button>
    </span>
  );
}
