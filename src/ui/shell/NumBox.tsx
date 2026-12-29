/** A number box you can type in like any other. A plain controlled one throws away "1" on the way to "140" because 1 BPM is
 *  not allowed, so nobody could type a tempo. This keeps what you type until you leave it, and uses it as soon as it fits. */
import { useState } from "react";

export function NumBox({ value, min, max, step = 1, label, title, onChange }: { value: number; min: number; max: number; step?: number; label: string; title?: string; onChange(v: number): void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input className="num-input" type="number" min={min} max={max} step={step} value={draft ?? value} aria-label={label} title={title}
      onFocus={(e) => e.target.select()} onBlur={() => setDraft(null)} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
      onChange={(e) => {
        setDraft(e.target.value);
        const v = Number(e.target.value);
        if (e.target.value && v >= min && v <= max && v !== value) onChange(v);
      }} />
  );
}
