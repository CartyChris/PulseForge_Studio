/** Two octaves of keys that sound for as long as they are held; slide across them with the mouse or several fingers. */
import { useEffect, useRef, useState } from "react";
import { engine } from "../engine/engine";
import { midiToName } from "../../shared/time";

/** play and stop by hand; before the engine can hold notes, a short preview instead */
const live = engine as unknown as { noteOn?(channelId: string, midi: number, velocity?: number): unknown; noteOff?(channelId: string, midi: number): void };
const noteOn = (channelId: string, midi: number) => (live.noteOn ? live.noteOn(channelId, midi, 0.85) : void engine.auditionNote(channelId, midi, 0.5, 0.85));
const noteOff = (channelId: string, midi: number) => live.noteOff?.(channelId, midi);

const WHITES = [0, 2, 4, 5, 7, 9, 11, 12, 14, 16, 17, 19, 21, 23, 24];
const BLACKS = [1, 3, 6, 8, 10, 13, 15, 18, 20, 22];

export function HoldKeys({ channelId }: { channelId: string }) {
  const [octave, setOctave] = useState(3);
  const [down, setDown] = useState<number[]>([]);
  const held = useRef(new Map<number | string, number>()); // finger or key -> the note it holds
  const show = () => setDown([...held.current.values()]);

  const press = (by: number | string, midi: number | null) => {
    const was = held.current.get(by);
    if (was === midi || (was === undefined && midi === null)) return;
    held.current.delete(by);
    if (was !== undefined && ![...held.current.values()].includes(was)) noteOff(channelId, was);
    if (midi !== null) {
      if (![...held.current.values()].includes(midi)) noteOn(channelId, midi);
      held.current.set(by, midi);
    }
    show();
  };
  // nothing may be left sounding when the page, the channel or the octave changes, or the window loses focus
  useEffect(() => {
    const notes = held.current;
    const stop = () => { for (const m of notes.values()) noteOff(channelId, m); notes.clear(); setDown([]); };
    const lift = (e: PointerEvent) => { if (notes.has(e.pointerId)) pressRef.current(e.pointerId, null); };
    window.addEventListener("blur", stop);
    window.addEventListener("pointerup", lift);
    window.addEventListener("pointercancel", lift);
    return () => { window.removeEventListener("blur", stop); window.removeEventListener("pointerup", lift); window.removeEventListener("pointercancel", lift); stop(); };
  }, [channelId, octave]);
  const pressRef = useRef(press);
  pressRef.current = press;

  const under = (e: React.PointerEvent): number | null => {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-midi]");
    return el ? Number(el.dataset.midi) : null;
  };
  const base = (octave + 1) * 12;
  const key = (offset: number, black: boolean, left?: string) => {
    const midi = base + offset;
    return midi > 127 ? null : (
      <button key={offset} type="button" data-midi={midi} aria-label={midiToName(midi)} aria-pressed={down.includes(midi)}
        className={`hk ${black ? "black" : "white"} ${down.includes(midi) ? "on" : ""}`} style={left ? { left } : undefined}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); if (!e.repeat) press(e.key, midi); } }}
        onKeyUp={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); press(e.key, null); } }}
        onBlur={() => { press("Enter", null); press(" ", null); }}>
        {!black && offset % 12 === 0 && midiToName(midi)}
      </button>
    );
  };
  return (
    <>
      <div className="row" style={{ marginBottom: 8 }}>
        <button className="btn small" aria-label="Octave down" disabled={octave <= 0} onClick={() => setOctave(octave - 1)}>− oct</button>
        <span className="small dim">{midiToName(base)} to {midiToName(Math.min(127, base + 24))}</span>
        <button className="btn small" aria-label="Octave up" disabled={octave >= 7} onClick={() => setOctave(octave + 1)}>+ oct</button>
      </div>
      <div className="hold-keys" role="group" aria-label="Keyboard"
        onPointerDown={(e) => {
          if (e.button) return;
          (e.target as HTMLElement).releasePointerCapture?.(e.pointerId); // touch holds on to the first key otherwise
          press(e.pointerId, under(e));
        }}
        onPointerMove={(e) => { if (held.current.has(e.pointerId)) { const m = under(e); if (m !== null) press(e.pointerId, m); } }}
        onContextMenu={(e) => e.preventDefault()}>
        {WHITES.map((o) => key(o, false))}
        {BLACKS.map((o) => key(o, true, `${(WHITES.filter((w) => w < o).length / WHITES.length) * 100}%`))}
      </div>
    </>
  );
}
