/** The chord names along the top of the roll: click to select a chord, drag to move it, click a gap to add the next one. */
import { memo, useEffect, useRef, useState } from "react";
import type { ChordSpan } from "../../../shared/chord-name";
import { chordPalette, voiceNear, type PaletteChord } from "../../../shared/harmony";
import { ticksPerBar, ticksPerBeat, type TimeSignature } from "../../../shared/time";
import { Portal, placeMenu } from "../shell/Portal";
import { Icon } from "../shell/Icons";
import { KEYS_W, STRIP_H } from "./geometry";

interface Props {
  spans: ChordSpan[]; pxPerTick: number; patternTicks: number; sig: TimeSignature; grid: number;
  songKey: string; rootPc: number; scaleName: string;
  onSelect: (s: ChordSpan) => void;
  onMove: (s: ChordSpan, ticks: number) => void;
  onStamp: (tick: number, length: number, pitches: number[]) => void;
  onHear: (pitches: number[]) => void;
}

export const ChordStrip = memo(function ChordStrip({ spans, pxPerTick, patternTicks, sig, grid, songKey, rootPc, scaleName, onSelect, onMove, onStamp, onHear }: Props) {
  const [open, setOpen] = useState<{ tick: number; at: DOMRect } | null>(null);
  const [sevenths, setSevenths] = useState(false);
  const [drag, setDrag] = useState<{ i: number; ticks: number } | null>(null);
  const dragged = useRef(false);
  const beat = ticksPerBeat(sig), bar = ticksPerBar(sig);
  const where = (tick: number) => `bar ${Math.floor(tick / bar) + 1} beat ${Math.floor((tick % bar) / beat) + 1}`;

  /** where a chord added at this place would sit: on the beat, after the chord before, up to the next chord or the bar's end */
  const slot = (tick: number): { tick: number; length: number } | null => {
    if (spans.some((s) => tick >= s.startTick && tick < s.endTick - 12)) return null; // a few ticks of overhang don't count
    const before = [...spans].reverse().find((s) => s.endTick <= tick);
    let t = Math.floor(tick / beat) * beat;
    if (before && t < before.endTick) t = Math.ceil((before.endTick - 12) / beat) * beat;
    const stop = Math.min(patternTicks, spans.find((s) => s.startTick >= t)?.startTick ?? Infinity, (Math.floor(t / bar) + 1) * bar);
    return stop - t >= beat / 2 ? { tick: t, length: stop - t } : null;
  };
  const lastEnd = spans[spans.length - 1]?.endTick ?? 0;
  const nextFree = slot(Math.ceil((lastEnd - 12) / beat) * beat);

  const startDrag = (e: React.PointerEvent<HTMLButtonElement>, i: number) => {
    if (e.button !== 0) return;
    const x0 = e.clientX, el = e.currentTarget, id = e.pointerId;
    el.setPointerCapture(id);
    dragged.current = false;
    let ticks = 0;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id || (!dragged.current && Math.abs(ev.clientX - x0) < 4)) return;
      dragged.current = true;
      const g = Math.max(1, grid);
      ticks = Math.max(-spans[i]!.startTick, Math.round((ev.clientX - x0) / pxPerTick / g) * g);
      setDrag({ i, ticks });
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
      setDrag(null);
      if (ev.type === "pointerup" && ticks) onMove(spans[i]!, ticks);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  };

  return (
    <div className="roll-chords" style={{ height: STRIP_H }} role="group" aria-label="Chords"
      onClick={(e) => {
        if (e.target !== e.currentTarget) return;
        const s = slot((e.clientX - e.currentTarget.getBoundingClientRect().left - KEYS_W) / pxPerTick);
        if (s) setOpen({ tick: s.tick, at: new DOMRect(e.clientX, e.currentTarget.getBoundingClientRect().top, 1, STRIP_H) });
      }}>
      <span className="roll-chords-cap" style={{ width: KEYS_W }}>Chords</span>
      {spans.map((s, i) => (
        <button key={`${s.startTick}-${i}`} className={`roll-chord ${s.name ? "" : "odd"}`} aria-label={`Chord ${s.label}, ${where(s.startTick)}`}
          title={`${s.label}: click to select its notes, drag to move it`}
          style={{ left: KEYS_W + (s.startTick + (drag?.i === i ? drag.ticks : 0)) * pxPerTick, width: Math.max(6, (Math.min(s.endTick, patternTicks) - s.startTick) * pxPerTick - 2) }}
          onPointerDown={(e) => startDrag(e, i)} onClick={() => { if (!dragged.current) { onSelect(s); onHear(s.pitches); } dragged.current = false; }}>{s.label}</button>
      ))}
      {nextFree && (
        <button className="roll-chord add" style={{ left: KEYS_W + nextFree.tick * pxPerTick }} aria-label={`Add a chord at ${where(nextFree.tick)}`} title="Add the next chord: pick one that fits your key"
          onClick={(e) => setOpen({ tick: nextFree.tick, at: e.currentTarget.getBoundingClientRect() })}><Icon name="plus" size={11} /></button>
      )}
      {open && (
        <ChordPalette at={open.at} title={`Chord at ${where(open.tick)}`} chords={chordPalette(songKey, rootPc, scaleName, { sevenths, after: [...spans].reverse().find((s) => s.endTick <= open.tick + 12 && s.name)?.name?.rootPc ?? null })}
          sevenths={sevenths} setSevenths={setSevenths} onClose={() => setOpen(null)}
          pitches={(c) => voiceNear(c.rootPc, c.intervals, [...spans].reverse().find((s) => s.startTick < open.tick)?.pitches.filter((p) => p >= 48) ?? null)}
          onHear={onHear}
          onPick={(pitches) => {
            const s = slot(open.tick);
            if (!s) return setOpen(null);
            onStamp(s.tick, s.length, pitches);
            onHear(pitches);
            const next = s.tick + s.length; // ready for the one after, so a progression is a few clicks
            if (next < patternTicks && !spans.some((x) => next >= x.startTick && next < x.endTick)) setOpen({ ...open, tick: next }); else setOpen(null);
          }} />
      )}
    </div>
  );
});

function ChordPalette({ at, title, chords, sevenths, setSevenths, pitches, onPick, onHear, onClose }: {
  at: DOMRect; title: string; chords: PaletteChord[]; sevenths: boolean; setSevenths: (v: boolean) => void;
  pitches: (c: PaletteChord) => number[]; onPick: (p: number[]) => void; onHear: (p: number[]) => void; onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>(".roll-pick")?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopImmediatePropagation(); close.current(); } };
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) close.current(); };
    window.addEventListener("keydown", key, true);
    window.addEventListener("pointerdown", away, true);
    return () => { window.removeEventListener("keydown", key, true); window.removeEventListener("pointerdown", away, true); };
  }, []);
  const width = Math.min(340, window.innerWidth - 16);
  const group = (borrowed: boolean) => (
    <div className="roll-picks">
      {chords.filter((c) => c.borrowed === borrowed).map((c) => (
        <span key={c.roman + c.label} className={`roll-pick-pair ${c.next ? "next" : ""}`}>
          <button className="roll-pick" onClick={() => onPick(pitches(c))} aria-label={`Add ${c.label}${c.next ? ", a good next chord" : ""}`}><b>{c.label}</b><small>{c.roman}</small></button>
          <button className="roll-hear" onClick={() => onHear(pitches(c))} aria-label={`Hear ${c.label}`} title="Listen first"><Icon name="play" size={10} /></button>
        </span>
      ))}
    </div>
  );
  return (
    <Portal>
      <div ref={ref} className="palette menu-pop roll-pop" role="dialog" aria-label={title} style={{ ...placeMenu(at, width, 300), width }} onClick={(e) => e.stopPropagation()}>
        <div className="row"><b>{title}</b><div className="spacer" /><label className="row small"><input type="checkbox" checked={sevenths} onChange={(e) => setSevenths(e.target.checked)} />7ths</label>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={14} /></button></div>
        <div className="small dim">In your key{chords.some((c) => c.next) ? " (dot = often comes next)" : ""}</div>
        {group(false)}
        <div className="small dim">Borrowed, for colour</div>
        {group(true)}
      </div>
    </Portal>
  );
}
