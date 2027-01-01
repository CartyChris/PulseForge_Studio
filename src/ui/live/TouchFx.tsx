/** The touch effects pad: pick an effect, put a finger (or the mouse) on the pad, and the whole beat bends. Floats over any page. */
import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { TOUCH_MODES } from "../../engine/touch-fx";
import { closeTouchFx, letGo, setLatch, setTouchMode, startTake, stopTake, touchDown, touchMove, useTouchFx } from "../../state/touch-fx";
import { useStudio } from "../../state/store";
import { engine } from "../../engine/engine";
import { ensureAssetLoaded } from "../../audio/assets";
import { encodeWav } from "../../../shared/wav";
import { getHost } from "../../host/adapter";
import { Icon } from "../shell/Icons";
import { Portal } from "../shell/Portal";
import { useEscape } from "../shell/escape";

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

function Pad() {
  const { mode, x, y, on, ready } = useTouchFx();
  const box = useRef<HTMLDivElement>(null), finger = useRef<number | null>(null);
  const info = TOUCH_MODES.find((m) => m.id === mode)!;
  const at = (e: PointerEvent): [number, number] => {
    const r = box.current!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height))];
  };
  const up = (e: PointerEvent) => { if (finger.current === e.pointerId) { finger.current = null; letGo(); } };
  const keys = (e: KeyboardEvent) => {
    const by = e.shiftKey ? 0.02 : 0.1, move = ({ ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, by], ArrowDown: [0, -by] } as Record<string, [number, number]>)[e.key];
    if (move) { touchMove(Math.min(1, Math.max(0, x + move[0])), Math.min(1, Math.max(0, y + move[1]))); }
    else if (e.key === "Enter") { if (!e.repeat) { if (on) letGo(true); else touchDown(x, y); } }
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  // a window that loses the pointer (a call, another app) must not leave the beat bent
  useEffect(() => { const off = () => { finger.current = null; letGo(); }; window.addEventListener("blur", off); return () => window.removeEventListener("blur", off); }, []);
  return (
    <div ref={box} className={`tfx-pad ${on ? "on" : ""}`} role="button" tabIndex={0} aria-pressed={on} aria-disabled={ready !== "yes"}
      aria-label={`${info.name} pad. ${info.hint}. Enter switches it on and off, arrows move across (${info.across}) and up (${info.up})`}
      onPointerDown={(e) => { if (finger.current !== null || e.button > 0) return; e.currentTarget.setPointerCapture(e.pointerId); finger.current = e.pointerId; touchDown(...at(e)); }}
      onPointerMove={(e) => { if (finger.current === e.pointerId) touchMove(...at(e)); }}
      onPointerUp={up} onPointerCancel={up} onContextMenu={(e) => e.preventDefault()} onKeyDown={keys}>
      {info.steps && <div className="tfx-steps" aria-hidden="true">{info.steps.map((s, i, all) => <span key={s} className={on && Math.min(all.length - 1, Math.floor(x * all.length)) === i ? "on" : ""}>{s}</span>)}</div>}
      <span className="tfx-across" aria-hidden="true">{info.across}</span><span className="tfx-up" aria-hidden="true">{info.up}</span>
      <i className="tfx-dot" style={{ left: `${x * 100}%`, bottom: `${y * 100}%` }} aria-hidden="true" />
      {ready === "loading" && <span className="tfx-note">Getting the effects ready…</span>}
      {ready === "unsupported" && <span className="tfx-note">This browser can't run live effects. Chrome, Edge, Firefox and Safari 14.1 or later can.</span>}
    </div>
  );
}

function Take() {
  const take = useTouchFx((s) => s.take);
  const kept = useStudio((s) => !!take && s.project.assets.some((a) => a.id === take.id));
  if (!take) return null;
  const save = async () => {
    const buf = await ensureAssetLoaded(take);
    if (!buf) return;
    const data = encodeWav([buf.getChannelData(0), buf.getChannelData(buf.numberOfChannels > 1 ? 1 : 0)], buf.sampleRate, 24);
    await getHost().exportFiles([{ name: `${useStudio.getState().project.name} - ${take.name}.wav`, mime: "audio/wav", data: new Blob([data], { type: "audio/wav" }) }]);
  };
  return (
    <div className="tfx-take" role="status">
      <span className="ellipsis"><b>{take.name}</b> <span className="dim">{clock(take.durationSec)} · {kept ? "kept with this song" : "not in this song"}</span></span>
      {kept && <button className="btn small" onClick={() => { closeTouchFx(); const s = useStudio.getState(); s.select({ assetId: take.id }); s.setTab("audio-editor"); }}>Chop it</button>}
      <button className="btn small" onClick={() => void save()}>Save WAV</button>
    </div>
  );
}

export function TouchFxPanel(_: { onClose?: () => void }) {
  const { mode, latch, rec, saving, ready } = useTouchFx();
  const playing = useStudio((s) => s.playing);
  const info = TOUCH_MODES.find((m) => m.id === mode)!;
  useEscape(closeTouchFx);
  return (
    <Portal>
      <section className="tfx" aria-label="Touch effects">
        <div className="row tfx-head">
          <b><Icon name="sliders" size={14} /> Touch effects</b>
          <div className="spacer" />
          <button className={`btn small ${latch ? "on" : ""}`} aria-pressed={latch} title="Hold: the effect stays on when you lift your finger" onClick={() => setLatch(!latch)}>Hold</button>
          <button className={`btn small rec ${rec !== null ? "on" : ""}`} aria-pressed={rec !== null} disabled={ready !== "yes" || saving} title="Record what you hear, effects included, into a sample of its own"
            onClick={() => void (rec === null ? startTake() : stopTake())}><Icon name="record" size={13} /> {saving ? "Keeping…" : rec === null ? "Rec" : clock(rec)}</button>
          <button className="icon-btn" aria-label="Close touch effects" onClick={closeTouchFx}><Icon name="close" size={15} /></button>
        </div>
        <div className="tfx-modes" role="radiogroup" aria-label="Effect">
          {TOUCH_MODES.map((m) => <button key={m.id} role="radio" aria-checked={m.id === mode} className={`chip ${m.id === mode ? "on" : ""}`} title={m.hint} onClick={() => setTouchMode(m.id)}>{m.name}</button>)}
        </div>
        <Pad />
        <div className="row tfx-foot">
          <span className="small dim">{info.hint}</span>
          <div className="spacer" />
          {!playing && <button className="btn small primary" onClick={() => void engine.play()}><Icon name="play" size={12} /> Play</button>}
        </div>
        <Take />
      </section>
    </Portal>
  );
}
