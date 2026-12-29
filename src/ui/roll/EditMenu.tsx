/** Edit ▾: every note edit in one grouped menu, and the small floating panel for the ones with settings. */
import { useEffect, useRef, useState } from "react";
import { Portal, placeMenu } from "../shell/Portal";
import { Icon } from "../shell/Icons";
import { CHOP_RHYTHMS } from "../../../shared/rolltools";
import { spellMidi } from "../../../shared/chord-name";
import { PANEL_TITLE, type Panel } from "./panels";

export interface EditItem { label: string; tip: string; keys?: string; run: () => void }
export interface EditGroup { name: string; items: EditItem[] }

export function EditMenu({ groups, count, scope }: { groups: EditGroup[]; count: number; scope: string }) {
  const [at, setAt] = useState<DOMRect | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!at) return;
    pop.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopImmediatePropagation(); setAt(null); button.current?.focus(); } };
    const away = (e: PointerEvent) => { const t = e.target as Node; if (!pop.current?.contains(t) && !button.current?.contains(t)) setAt(null); };
    window.addEventListener("keydown", key, true);
    window.addEventListener("pointerdown", away, true);
    return () => { window.removeEventListener("keydown", key, true); window.removeEventListener("pointerdown", away, true); };
  }, [at]);
  const width = Math.min(620, window.innerWidth - 16);
  return (
    <>
      <button ref={button} className={`btn small ${at ? "on" : ""}`} aria-haspopup="dialog" aria-expanded={!!at} title="Every note edit: cut, glue, quantize, strum, chords, velocity…"
        onClick={(e) => setAt(at ? null : e.currentTarget.getBoundingClientRect())}>Edit <Icon name="chevron" size={11} style={{ transform: "rotate(90deg)" }} /></button>
      {at && (
        <Portal>
          <div ref={pop} className="palette menu-pop roll-pop roll-menu" role="dialog" aria-label="Edit notes" style={{ ...placeMenu(at, width, 420), width }}>
            <div className="small dim">Changes {scope}</div>
            <div className="roll-groups">
              {groups.map((g) => (
                <section key={g.name} aria-label={g.name}>
                  <h4>{g.name}</h4>
                  {g.items.map((it) => (
                    <button key={it.label} className="roll-item" title={it.tip} disabled={!count && g.name !== "File"} onClick={() => { setAt(null); it.run(); }}>
                      <span>{it.label}</span>{it.keys && <span className="kbd">{it.keys}</span>}
                    </button>
                  ))}
                </section>
              ))}
            </div>
          </div>
        </Portal>
      )}
    </>
  );
}

const GRIDS: Array<[number, string]> = [[96, "1/4"], [48, "1/8"], [32, "1/8 triplet"], [24, "1/16"], [16, "1/16 triplet"], [12, "1/32"]];
const pct = (v: number) => `${Math.round(v * 100)}%`;

function Slider({ label, value, min, max, step = 0.01, show = pct, onChange }: { label: string; value: number; min: number; max: number; step?: number; show?: (v: number) => string; onChange: (v: number) => void }) {
  return (
    <label className="roll-slider"><span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label={label} aria-valuetext={show(value)} />
      <output>{show(value)}</output></label>
  );
}
function Choice<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map(([v, l]) => <button key={v} role="radio" aria-checked={v === value} className={v === value ? "on" : ""} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  );
}

/** Settings for one edit. The roll shows and plays the result while this is open; nothing is written until Apply. */
export function EditPanel({ panel, set, scope, songKey, scaleName, onApply, onCancel }: {
  panel: Panel; set: (p: Panel) => void; scope: string; songKey: string; scaleName: string; onApply: () => void; onCancel: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const acts = useRef({ onApply, onCancel });
  acts.current = { onApply, onCancel };
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("input, select, .seg button.on")?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopImmediatePropagation(); acts.current.onCancel(); }
      else if (e.key === "Enter" && !(e.target as HTMLElement).closest?.("button")) { e.preventDefault(); e.stopImmediatePropagation(); acts.current.onApply(); }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [panel.kind]);
  const p = panel;
  const note = (v: number) => spellMidi(v, songKey, scaleName);
  return (
    <Portal>
      <div ref={ref} className="palette menu-pop roll-pop roll-panel" role="dialog" aria-label={PANEL_TITLE[p.kind]}>
        <div className="row"><b>{PANEL_TITLE[p.kind]}</b><span className="small dim">{scope}</span><div className="spacer" /><button className="icon-btn" onClick={onCancel} aria-label="Cancel"><Icon name="close" size={14} /></button></div>
        {p.kind === "quantize" && <>
          <label className="roll-slider"><span>Grid</span><select className="sel" value={p.grid} onChange={(e) => set({ ...p, grid: Number(e.target.value) })} aria-label="Grid">
            {(GRIDS.some(([g]) => g === p.grid) ? GRIDS : [[p.grid, "Snap setting"] as [number, string], ...GRIDS]).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <Slider label="Strength" value={p.strength} min={0} max={1} onChange={(strength) => set({ ...p, strength })} />
          <Slider label="Swing" value={p.swing} min={0} max={1} onChange={(swing) => set({ ...p, swing })} />
          <Choice label="What to move" value={p.what} options={[["starts", "Starts only"], ["both", "Starts and ends"], ["ends", "Ends only"]]} onChange={(what) => set({ ...p, what })} />
        </>}
        {p.kind === "strum" && <>
          <Choice label="Direction" value={p.how} options={[["up", "Low to high"], ["down", "High to low"], ["tighter", "Tighter"]]} onChange={(how) => set({ ...p, how })} />
          {p.how === "tighter" ? <Slider label="Pull together" value={p.tighten} min={0} max={1} onChange={(tighten) => set({ ...p, tighten })} />
            : <Slider label="Spread" value={p.ticks} min={1} max={23} step={1} show={(v) => `${v} ticks`} onChange={(ticks) => set({ ...p, ticks })} />}
        </>}
        {p.kind === "split" && <Choice label="Parts" value={p.parts} options={[2, 3, 4, 6, 8].map((n) => [n, String(n)] as [number, string])} onChange={(parts) => set({ ...p, parts })} />}
        {p.kind === "chop" && <label className="roll-slider"><span>Rhythm</span><select className="sel" value={p.rhythm} onChange={(e) => set({ ...p, rhythm: e.target.value })} aria-label="Rhythm">
          {CHOP_RHYTHMS.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>}
        {p.kind === "humanize" && <>
          <Slider label="Timing" value={p.ticks} min={0} max={12} step={1} show={(v) => `±${v} ticks`} onChange={(ticks) => set({ ...p, ticks })} />
          <Slider label="Velocity" value={p.velocity} min={0} max={0.4} show={(v) => `±${pct(v)}`} onChange={(velocity) => set({ ...p, velocity })} />
          <button className="btn small" onClick={() => set({ ...p, seed: p.seed + 1 })}><Icon name="dice" size={13} /> Another take</button>
        </>}
        {p.kind === "velocity" && <>
          <Slider label="Louder / softer" value={p.scale} min={0.2} max={2} onChange={(scale) => set({ ...p, scale })} />
          <Slider label="Even out" value={p.compress} min={-1} max={1} onChange={(compress) => set({ ...p, compress })} />
          <Slider label="Random" value={p.random} min={0} max={0.5} show={(v) => `±${pct(v)}`} onChange={(random) => set({ ...p, random })} />
          <label className="row small"><input type="checkbox" checked={p.ramp} onChange={(e) => set({ ...p, ramp: e.target.checked })} />Ramp from start to end</label>
          {p.ramp && <><Slider label="From" value={p.from} min={0.05} max={1} onChange={(from) => set({ ...p, from })} /><Slider label="To" value={p.to} min={0.05} max={1} onChange={(to) => set({ ...p, to })} /></>}
        </>}
        {p.kind === "range" && <><Slider label="Lowest" value={p.low} min={0} max={127} step={1} show={note} onChange={(low) => set({ ...p, low })} /><Slider label="Highest" value={p.high} min={0} max={127} step={1} show={note} onChange={(high) => set({ ...p, high })} /></>}
        {p.kind === "thin" && <Slider label="Take away" value={p.amount} min={0} max={0.9} onChange={(amount) => set({ ...p, amount })} />}
        <div className="row end"><button className="btn small" onClick={onCancel}>Cancel</button><button className="btn small primary" onClick={onApply}>Apply</button></div>
      </div>
    </Portal>
  );
}
