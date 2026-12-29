import { useStudio } from "../../state/store";
import { activeSlot, copyToOther, switchTo } from "./ab";

/** Two whole mixes to flip between. */
export function MixerAB() {
  const project = useStudio((s) => s.project), update = useStudio((s) => s.update), toast = useStudio((s) => s.toast);
  const on = activeSlot(project), other = on === "a" ? "B" : "A";
  return (
    <div className="mixer-ab" role="group" aria-label="Compare two mixes">
      <span className="seg">
        {(["a", "b"] as const).map((s) => (
          <button key={s} className={on === s ? "on" : ""} aria-pressed={on === s} aria-label={`Mix ${s.toUpperCase()}`} title={on === s ? `You are hearing mix ${s.toUpperCase()}` : `Switch to mix ${s.toUpperCase()} (this one is kept)`}
            onClick={() => update((p) => switchTo(p, s))}>{s.toUpperCase()}</button>
        ))}
      </span>
      <button className="btn small" title={`Make mix ${other} the same as this one, then change it and compare`} onClick={() => { update(copyToOther); toast(`Mix ${other} is now a copy of mix ${on.toUpperCase()}`, "success"); }}>Copy to {other}</button>
    </div>
  );
}
