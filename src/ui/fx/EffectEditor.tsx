/** The window that opens when you click an effect on a mixer strip. */
import { useEffect, useRef } from "react";
import { useStudio } from "../../state/store";
import type { EffectInstance } from "../../../shared/project";
import type { ParamDesc } from "../../engine/instruments";
import { controlValue, EFFECT_DEFS, effectControls } from "../../engine/effects";
import { effectiveParams, nearestNote, NOTE_LENGTHS, SYNC_PARAM, withEffectParam } from "../../engine/fx/notes";
import { Portal } from "../shell/Portal";
import { automate, moveEffect, patchEffect } from "./edit";
import { EqEditor } from "./EqEditor";
import { NumField } from "./NumField";
import { ShaperEditor } from "./ShaperEditor";

const HIDDEN: Partial<Record<EffectInstance["type"], RegExp>> = { eq8: /^b\d/, shaper: /^(shape|rate|join|p\d+)$/ };

function Row({ channelId, fx, p, bpm }: { channelId: string; fx: EffectInstance; p: ParamDesc; bpm: number }) {
  const kind = SYNC_PARAM[fx.type] === p.key ? SYNC_PARAM[fx.type] : undefined;
  const length = kind && fx.sync?.[p.key];
  const value = length ? effectiveParams(fx, { [p.key]: p.default }, bpm)[p.key]! : controlValue(fx, p);
  const put = (v: number) => patchEffect(channelId, fx.id, (f) => withEffectParam(f, p.key, v));
  const sync = (note: string | null) => patchEffect(channelId, fx.id, (f) => (note ? { ...f, sync: { ...f.sync, [p.key]: note } } : withEffectParam(f, p.key, Math.min(p.max, Math.max(p.min, Math.round(value * 1000) / 1000)))));
  const unit = kind === "rate" ? "Hz" : "sec";
  return (
    <div className="knob-row fx-row">
      <label title={p.name}>{length ? p.name.replace(/ \(.*\)$/, "") : p.name}</label>
      {kind && (
        <span className="seg fx-sync" role="group" aria-label={`${p.name}: free or in time with the song`}>
          <button className={length ? "" : "on"} aria-pressed={!length} title="Set it freely" onClick={() => length && sync(null)}>{unit}</button>
          <button className={length ? "on" : ""} aria-pressed={!!length} title="Follow the tempo" aria-label="Note length" onClick={() => !length && sync(nearestNote(kind, value, bpm))}>♪</button>
        </span>
      )}
      {length ? (
        <select className="sel" aria-label={`${p.name} note length`} value={length} onChange={(e) => sync(e.target.value)}>
          {NOTE_LENGTHS.map((n) => <option key={n} value={n}>{n.replace("d", " dotted").replace("t", " triplet")}</option>)}
        </select>
      ) : (
        <input type="range" min={p.min} max={p.max} step={p.step ?? (p.max - p.min) / 200} value={value} aria-label={p.name} onChange={(e) => put(Number(e.target.value))} onDoubleClick={() => put(p.default)} />
      )}
      {length ? <span className="val">{kind === "rate" ? `${value.toFixed(2)} Hz` : `${Math.round(value * 1000)} ms`}</span>
        : <NumField className="val" label={`${p.name} value`} value={value} min={p.min} max={p.max} step={p.step ?? (p.max - p.min) / 100} show={(v) => (p.step === 1 ? String(Math.round(v)) : v.toFixed(2))} onChange={put} />}
      <button className="mini-btn" title={`Automate ${p.name}: draw how it changes over the song`} aria-label={`Automate ${p.name}`}
        onClick={() => automate({ kind: "effect-param", mixerChannelId: channelId, effectId: fx.id, param: p.key }, (value - p.min) / (p.max - p.min))}>∿</button>
    </div>
  );
}

export function EffectEditor({ channelId, effectId, onClose }: { channelId: string; effectId: string; onClose: () => void }) {
  const project = useStudio((s) => s.project);
  const chan = project.mixer.channels.find((c) => c.id === channelId);
  const at = chan?.effects.findIndex((f) => f.id === effectId) ?? -1;
  const fx = chan?.effects[at];
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => { // added once: the global Esc re-renders this mid key press, and a re-added listener would miss it
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") close.current(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []);
  if (!chan || !fx) return null;
  const def = EFFECT_DEFS[fx.type];
  const params = { ...Object.fromEntries(def.params.map((p) => [p.key, p.default])), ...fx.params };
  const rows = effectControls(fx.type).filter((p) => !HIDDEN[fx.type]?.test(p.key));
  return (
    <Portal>
      <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <div className={`modal fx-editor ${fx.type === "eq8" ? "wide" : ""}`} role="dialog" aria-label={`${def.name} on ${chan.name}`}>
          <h2>{def.name.replace(/ \((?!approx).*\)$/, "")} <span className="dim small">on {chan.name}</span></h2>
          <div className="row fx-tools">
            <button className={`btn small ${fx.enabled ? "primary" : ""}`} aria-pressed={fx.enabled} title="Switch the effect on or off to compare" onClick={() => patchEffect(channelId, fx.id, (f) => ({ ...f, enabled: !f.enabled }))}>{fx.enabled ? "On" : "Bypassed"}</button>
            {chan.effects.length > 1 && <>
              <button className="btn small" disabled={at === 0} title="Earlier in the chain" aria-label="Move earlier in the chain" onClick={() => moveEffect(channelId, fx.id, at - 1)}>↑</button>
              <button className="btn small" disabled={at === chan.effects.length - 1} title="Later in the chain" aria-label="Move later in the chain" onClick={() => moveEffect(channelId, fx.id, at + 1)}>↓</button>
              <span className="dim small">{at + 1} of {chan.effects.length}</span>
            </>}
          </div>
          {def.name.includes("approx") && <p className="dim small">This effect is an approximation, labeled honestly and tuned to be useful.</p>}
          {fx.type === "eq8" && <EqEditor channelId={channelId} fx={fx} />}
          {fx.type === "shaper" && <ShaperEditor channelId={channelId} fx={fx} params={params} />}
          {rows.map((p) => <Row key={p.key} channelId={channelId} fx={fx} p={p} bpm={project.bpm} />)}
          <div className="row end"><button className="btn" onClick={onClose}>Close</button></div>
        </div>
      </div>
    </Portal>
  );
}
