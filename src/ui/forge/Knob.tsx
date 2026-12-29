/** A knob for Forge: drag up/down or use the arrow keys, double-click for the default, drop a modulation source on it. */
import { useRef } from "react";
import { fromKnob, showValue, toKnob } from "../../engine/forge/params";
import type { ParamDesc } from "../../engine/instruments";

const arc = (a: number, b: number, r: number): string => {
  const at = (t: number) => { const q = ((-225 + 270 * t) * Math.PI) / 180; return `${24 + r * Math.cos(q)} ${24 + r * Math.sin(q)}`; };
  const [from, to] = a < b ? [a, b] : [b, a];
  return `M${at(from)}A${r} ${r} 0 ${(to - from) * 270 > 180 ? 1 : 0} 1 ${at(to)}`;
};

export interface KnobProps {
  desc: ParamDesc; value: number; label: string; size?: "big" | "small";
  onChange(v: number): void;
  /** text for the value (defaults to the parameter's own units) */
  text?: string;
  /** modulation destination number, and how much is linked to it now */
  dest?: number; linked?: number;
  /** a source is picked up: a tap links it instead of turning */
  armed?: boolean; onLink?(dest: number): void;
}

export function Knob({ desc, value, label, size, onChange, text, dest, linked, armed, onLink }: KnobProps) {
  const drag = useRef<{ y: number; x: number; at: number } | null>(null);
  const x = toKnob(desc, value), zero = desc.min < 0 ? toKnob(desc, 0) : 0, shown = text ?? showValue(desc, value);
  const set = (k: number) => { const v = fromKnob(desc, k); if (v !== value) onChange(v); };
  const step = desc.step ? desc.step / (desc.max - desc.min) : 0.02;
  const link = armed && dest !== undefined;
  return (
    <div className={`fg-knob ${size ?? ""} ${link ? "can-link" : ""}`} data-dest={dest} data-param={desc.key}>
      <svg viewBox="0 0 48 48" role="slider" tabIndex={0} aria-label={label} aria-valuemin={desc.min} aria-valuemax={desc.max} aria-valuenow={value} aria-valuetext={shown}
        onPointerDown={(e) => {
          if (link) { onLink?.(dest); return; }
          e.currentTarget.setPointerCapture(e.pointerId); drag.current = { y: e.clientY, x: e.clientX, at: x };
        }}
        onPointerMove={(e) => { const d = drag.current; if (d) set(d.at + (d.y - e.clientY + (e.clientX - d.x) * 0.5) / (e.shiftKey ? 800 : 170)); }}
        onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
        onDoubleClick={() => onChange(desc.default)}
        onKeyDown={(e) => {
          const by = { ArrowUp: step, ArrowRight: step, ArrowDown: -step, ArrowLeft: -step, PageUp: step * 5, PageDown: -step * 5 }[e.key];
          if (by) set(x + by); else if (e.key === "Home") set(0); else if (e.key === "End") set(1); else if (e.key === "Enter" && link) onLink?.(dest); else return;
          e.preventDefault(); e.stopPropagation();
        }}>
        <path d={arc(0, 1, 19)} className="bg" />
        {Math.abs(x - zero) > 0.004 && <path d={arc(zero, x, 19)} className="val" />}
        {!!linked && <path d={arc(Math.max(0, Math.min(x, x + linked)), Math.min(1, Math.max(x, x + linked)), 23)} className="mod" />}
        <circle cx="24" cy="24" r="13.5" className="cap" />
        <line x1="24" y1="24" x2="24" y2="13" className="tick" transform={`rotate(${-135 + 270 * x} 24 24)`} />
      </svg>
      <span className="lbl" aria-hidden="true">{label}</span><span className="num" aria-hidden="true">{shown}</span>
    </div>
  );
}
