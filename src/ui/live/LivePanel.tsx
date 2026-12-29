/** Playing from the computer keyboard, and tying controls to a MIDI controller: the button, the read-out, the menu. */
import { useEffect, type MouseEvent } from "react";
import { create } from "zustand";
import { chordName } from "../../../shared/live-record";
import { midiToName } from "../../../shared/time";
import { getEngine } from "../../engine/instruments";
import { learn, setMidi, setTyping, shiftOctave, shiftVelocity, unlink, useLive } from "../../state/live";
import { sameTarget, sourceLabel, targetName, type LearnTarget } from "../../state/midi-map";
import { useStudio } from "../../state/store";
import { Icon } from "../shell/Icons";
import { clampToWindow, Portal } from "../shell/Portal";

export function TypingButton({ className = "", small = false }: { className?: string; small?: boolean }) {
  const on = useLive((s) => s.typing);
  return (
    <button className={small ? `btn small ${on ? "primary" : ""}` : `tbtn ${on ? "active" : ""} ${className}`} aria-pressed={on} aria-label="Typing keyboard"
      title="Typing keyboard (N): play notes with your computer keyboard. A S D F… are the white keys, W E T Y U the black ones"
      onClick={(e) => { setTyping(!on); e.currentTarget.blur(); }}>
      <Icon name="typing" size={15} />{small && ` Typing keyboard ${on ? "on" : "off"}`}
    </button>
  );
}

const useLearnMenu = create<{ at: { x: number; y: number; target: LearnTarget } | null }>(() => ({ at: null }));

/** Spread onto a slider: right-click (or press and hold) offers to tie it to a knob. */
export const learnable = (target: LearnTarget) => ({
  onContextMenu: (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    useLearnMenu.setState({ at: { x: e.clientX, y: e.clientY, target } });
  },
});

/** Instrument sliders come from whatever draws the Instrument page, so they are recognised by their label there. */
function instrumentSlider(e: Event): void {
  const s = useStudio.getState(), input = (e.target as Element | null)?.closest?.("[data-param], input[type=range]");
  const ch = s.project.channels.find((c) => c.id === s.selection.channelId) ?? s.project.channels[0];
  if (!input || s.tab !== "instrument" || ch?.instrument.type !== "synth") return;
  const name = input.getAttribute("aria-label") ?? input.closest(".knob-row")?.querySelector("label")?.textContent;
  const key = input.getAttribute("data-param"); // Forge's knobs carry their parameter's key
  const param = getEngine(ch.instrument.synthId).params.find((p) => (key ? p.key === key : p.name === name))?.key;
  if (!param) return;
  e.preventDefault();
  const { clientX: x, clientY: y } = e as globalThis.MouseEvent;
  useLearnMenu.setState({ at: { x, y, target: { kind: "instrument", id: ch.id, name: ch.name, param } } });
}

function LearnMenu() {
  const at = useLearnMenu((s) => s.at);
  const { links, midiStatus } = useLive();
  const close = () => useLearnMenu.setState({ at: null });
  useEffect(() => {
    if (!at) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [at]);
  if (!at) return null;
  const linked = links.find((l) => sameTarget(l.target, at.target));
  const item = (label: string, run: () => void) => <button className="btn small" role="menuitem" onClick={() => { close(); run(); }}>{label}</button>;
  return (
    <>
      <div className="brain-scrim" onMouseDown={close} />
      <div className="brain-pop live-menu" role="menu" aria-label="MIDI link" style={clampToWindow(at.x, at.y, 250, 130)}>
        <b className="small">{targetName(at.target)}</b>
        {midiStatus === "unsupported" ? <span className="small dim">This browser has no MIDI support. Chrome, Edge and Firefox do.</span>
          : item(linked ? `Change its knob (now ${sourceLabel(linked.source)})` : "Link to a MIDI knob", () => { learn(at.target); void setMidi(true); })}
        {linked && item("Remove the link", () => unlink(at.target))}
      </div>
    </>
  );
}

function Learning() {
  const { learning, midiStatus } = useLive();
  useEffect(() => {
    if (!learning) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") learn(null); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [learning]);
  if (!learning) return null;
  return (
    <div className="live-hud" role="status">
      <span><b>{targetName(learning)}</b>: {midiStatus === "refused" ? "the browser refused MIDI access. Allow it in the site settings, then try again" : `move a knob or fader on your controller${learning.kind === "transport" ? ", or press a button" : ""}`}</span>
      <button className="btn small" onClick={() => learn(null)}>Cancel</button>
    </div>
  );
}

function TypingReadout() {
  const { typing, octave, velocity, sounding, learning } = useLive();
  const drum = useStudio((s) => (s.project.channels.find((c) => c.id === s.selection.channelId) ?? s.project.channels[0])?.instrument.type === "drum-sound");
  const channel = useStudio((s) => (s.project.channels.find((c) => c.id === s.selection.channelId) ?? s.project.channels[0])?.name);
  if (!typing || learning) return null;
  return (
    <div className="live-hud" role="group" aria-label="Typing keyboard">
      <span className="ellipsis live-hud-name" title="The channel you are playing">{channel}</span>
      {!drum && <span className="row" title="Octave (Z / X)"><button className="mini-btn" aria-label="Octave down" onClick={() => shiftOctave(-1)}>−</button><span className="mono">{midiToName((octave + 1) * 12)}</span><button className="mini-btn" aria-label="Octave up" onClick={() => shiftOctave(1)}>+</button></span>}
      <span className="row" title="Velocity: how hard the keys hit (C / V)"><button className="mini-btn" aria-label="Softer" onClick={() => shiftVelocity(-0.1)}>−</button><span className="mono">{Math.round(velocity * 100)}%</span><button className="mini-btn" aria-label="Harder" onClick={() => shiftVelocity(0.1)}>+</button></span>
      <span className="live-chord" aria-live="off">{drum ? "Pads: A W S E D…" : chordName(sounding) || "A S D F…"}</span>
      <button className="icon-btn" aria-label="Turn the typing keyboard off" title="Turn off (N)" onClick={() => setTyping(false)}><Icon name="close" size={13} /></button>
    </div>
  );
}

export function LiveOverlay() {
  useEffect(() => {
    document.addEventListener("contextmenu", instrumentSlider);
    return () => document.removeEventListener("contextmenu", instrumentSlider);
  }, []);
  return <Portal><TypingReadout /><Learning /><LearnMenu /></Portal>;
}
