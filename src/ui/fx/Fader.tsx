import { useRef, type MouseEventHandler } from "react";

const MIN = -60, MAX = 12;
const tidy = (db: number) => Math.round(Math.min(MAX, Math.max(MIN, db)) * 10) / 10;

/** Channel fader: drag from anywhere on it, hold Shift for fine moves, double-click for 0 dB. */
export function Fader({ name, value, onChange, onContextMenu }: { name: string; value: number; onChange(db: number): void; onContextMenu?: MouseEventHandler<HTMLInputElement> }) {
  const drag = useRef<{ y: number; db: number } | null>(null);
  return (
    <input className="fader" type="range" min={MIN} max={MAX} step={0.1} value={value} aria-label={`${name} volume`}
      title={`${value.toFixed(1)} dB. Shift-drag for fine moves, double-click for 0 dB`}
      onChange={(e) => onChange(tidy(Number(e.target.value)))}
      onDoubleClick={() => onChange(0)} onContextMenu={onContextMenu}
      onPointerDown={(e) => { // a finger uses the browser's own slider; a mouse moves relative to where it grabbed, so a click never jumps the level
        if (e.pointerType === "touch" || e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.focus({ preventScroll: true });
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { y: e.clientY, db: value };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        d.db -= ((e.clientY - d.y) / Math.max(60, e.currentTarget.clientHeight - 14)) * (MAX - MIN) * (e.shiftKey ? 0.1 : 1);
        d.y = e.clientY;
        const db = tidy(d.db);
        if (db !== value) onChange(db);
      }}
      onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
      onKeyDown={(e) => {
        const by = e.key === "ArrowUp" || e.key === "ArrowRight" ? 1 : e.key === "ArrowDown" || e.key === "ArrowLeft" ? -1 : 0;
        if (!by) return;
        e.preventDefault();
        e.stopPropagation();
        onChange(tidy(value + by * (e.shiftKey ? 0.1 : 0.5)));
      }} />
  );
}
