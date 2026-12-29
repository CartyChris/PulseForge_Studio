/** The "⋯" of a row: fills, its own length, what it cuts off, copy and paste, moving. */
import { useEffect, useRef, useState } from "react";
import type { Channel } from "../../../shared/project";
import { fillEvery } from "../../../shared/patterntools";
import { hatRole, hatsUnlinked } from "../../../shared/choke";
import { useStudio } from "../../state/store";
import { Portal, placeMenu } from "../shell/Portal";
import { ShowAt } from "../shell/Level";
import { copySel, cutHats, deleteChannel, editRow, generators, moveRowBy, pasteAt, patchChannel, renameChannel } from "./actions";
import { clearRow } from "./grid-input";
import { useRack } from "./rack-store";
import { RowLength } from "./StepRow";

export function ChannelMenu({ ch, at, own, length, patternId, onClose }: { ch: Channel; at: DOMRect; own: number; length: number; patternId: string; onClose: () => void }) {
  const channels = useStudio((s) => s.project.channels), dispatch = useStudio((s) => s.dispatch);
  const clip = useRack((s) => s.clip);
  const [offset, setOffset] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const place = placeMenu(at, 300, 420);
  useEffect(() => {
    box.current?.focus();
    const outside = (e: Event) => { if (!box.current?.contains(e.target as Node)) onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("pointerdown", outside, true); window.removeEventListener("keydown", esc, true); };
  }, []);
  const others = (g: number) => channels.filter((c) => c.id !== ch.id && c.chokeGroup === g).map((c) => c.name).join(", ");
  const act = (fn: () => void) => () => { fn(); onClose(); };
  const spot = channels.findIndex((c) => c.id === ch.id);
  return (
    <Portal>
      <div ref={box} tabIndex={-1} className="modal step-pop chan-menu" role="dialog" aria-label={`${ch.name} options`} style={{ left: place.left, top: place.top, maxHeight: place.maxHeight }}>
        <h2 style={{ fontSize: 13 }}>{ch.name}</h2>
        <div className="knob-row"><label>Volume</label>
          <input type="range" aria-label="Volume" min={-30} max={6} step={0.5} value={ch.volumeDb} onChange={(e) => patchChannel(ch.id, { volumeDb: Number(e.target.value) }, false)} /><span className="val">{ch.volumeDb} dB</span></div>
        <div className="knob-row"><label>Pan</label>
          <input type="range" aria-label="Pan" min={-1} max={1} step={0.05} value={ch.pan} onChange={(e) => patchChannel(ch.id, { pan: Number(e.target.value) }, false)} /><span className="val">{ch.pan ? `${Math.round(Math.abs(ch.pan) * 100)}% ${ch.pan < 0 ? "L" : "R"}` : "centre"}</span></div>
        <h3 className="section">Fill</h3>
        <div className="row wrap chan-acts">
          <span className="small dim">Every</span>
          {[2, 4, 8, 16].map((n) => <button key={n} className="btn small" title={`A hit every ${n} steps`} aria-label={`Fill every ${n} steps`} onClick={() => editRow(ch.id, (steps, len) => fillEvery(steps, n, offset, len))}>{n}</button>)}
          <label className="row small dim">start at <input className="num-input" type="number" aria-label="Fill offset" min={1} max={16} value={offset + 1} onChange={(e) => setOffset(Math.max(0, Math.min(15, Math.round(Number(e.target.value) || 1) - 1)))} /></label>
        </div>
        <div className="row wrap chan-acts">
          <button className="btn small" onClick={act(() => generators.fill(ch.id))}>Last-beat fill</button>
          <button className="btn small" onClick={act(() => clearRow(ch.id))}>Clear steps</button>
        </div>
        <ShowAt min="intermediate">
          <h3 className="section">Loop length</h3>
          <div className="row"><RowLength ch={ch} own={own} length={length} /><span className="small dim">{own < length ? `starts over every ${own} steps` : "as long as the pattern"}</span></div>
        </ShowAt>
        <h3 className="section">Cuts off</h3>
        <select className="sel" style={{ width: "100%" }} aria-label="Cuts off" value={ch.chokeGroup ?? ""} onChange={(e) => dispatch({ type: "setChokeGroup", channelId: ch.id, group: e.target.value ? Number(e.target.value) : null })}>
          <option value="">Nothing: rings out</option>
          {[1, 2, 3, 4, 5, 6, 7, 8].map((g) => <option key={g} value={g}>Group {g}{others(g) ? `: ${others(g)}` : ""}</option>)}
        </select>
        {hatRole(ch) && hatsUnlinked(channels) && <button className="btn small" style={{ marginTop: 6 }} onClick={act(cutHats)}>Hats cut each other</button>}
        <h3 className="section">Row</h3>
        <div className="row wrap chan-acts">
          <button className="btn small" title="Or Alt-drag the row's steps onto another row" onClick={act(() => copySel({ patternId, chA: ch.id, chB: ch.id, a: 0, b: length - 1 }))}>Copy steps</button>
          <button className="btn small" disabled={!clip} onClick={act(() => pasteAt(ch.id, 0))}>Paste</button>
          <button className="btn small" aria-label="Move row up" disabled={spot <= 0} onClick={() => moveRowBy(ch.id, -1)}>↑</button>
          <button className="btn small" aria-label="Move row down" disabled={spot >= channels.length - 1} onClick={() => moveRowBy(ch.id, 1)}>↓</button>
          <button className="btn small" onClick={act(() => renameChannel(ch))}>Rename</button>
          <button className="btn small" onClick={act(() => deleteChannel(ch))}>Delete</button>
        </div>
      </div>
    </Portal>
  );
}
