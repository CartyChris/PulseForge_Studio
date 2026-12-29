import { useState } from "react";
import { parseNumber } from "./text";

/** A number you can click and type over. Enter keeps it, Esc puts the old one back, arrows nudge. */
export function NumField({ value, min, max, step = 0.1, show, label, onChange, className = "" }: {
  value: number; min: number; max: number; step?: number; show(v: number): string; label: string; onChange(v: number): void; className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const put = (v: number) => onChange(Math.min(max, Math.max(min, Math.round(v * 1000) / 1000)));
  const typed = draft !== null && draft !== show(value); // only looked at: the shown number is rounded, so writing it back would change it
  const keep = () => { const v = typed ? parseNumber(draft) : null; if (v !== null) put(v); setDraft(null); };
  return (
    <input className={`num-field ${className}`} type="text" inputMode="text" aria-label={label} title={`${label}: click to type a value`} value={draft ?? show(value)} data-own-esc={typed || undefined}
      onClick={(e) => e.stopPropagation()} onFocus={(e) => { setDraft(show(value)); const el = e.currentTarget; requestAnimationFrame(() => { if (document.activeElement === el) el.select(); }); }}
      onChange={(e) => setDraft(e.target.value)} onBlur={keep}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !typed) return; // nothing typed: Esc is for the window around it
        e.stopPropagation();
        if (e.key === "Enter") e.currentTarget.blur();
        else if (e.key === "Escape") { setDraft(null); const el = e.currentTarget; requestAnimationFrame(() => el.blur()); }
        else if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); put(value + (e.key === "ArrowUp" ? step : -step)); setDraft(null); }
      }} />
  );
}
