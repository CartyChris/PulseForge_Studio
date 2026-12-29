/** Settings → Keyboard & MIDI. */
import { useState } from "react";
import { chordName, type VelocityCurve } from "../../../shared/live-record";
import { learn, setLivePrefs, setMidi, setTyping, unlink, useLive } from "../../state/live";
import { controlFor, learnTargets, sourceLabel, targetName } from "../../state/midi-map";
import { useStudio } from "../../state/store";

function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={`switch ${on ? "on" : ""}`} onClick={() => onChange(!on)}><i /></button>;
}

const STATUS = {
  off: "Off. Your browser will ask to use MIDI devices when you turn this on.",
  asking: "Waiting for you to allow it in the browser…",
  on: "",
  refused: "The browser refused. Allow MIDI for this site in the address bar's site settings, then turn this on again.",
  unsupported: "This browser has no MIDI support: Safari doesn't, and neither does any browser on iPhone or iPad. Chrome, Edge and Firefox on a computer do. The typing keyboard works everywhere.",
};

export function MidiPane() {
  const live = useLive();
  const project = useStudio((s) => s.project);
  const [pick, setPick] = useState("0.0");
  const groups = learnTargets(project);
  const [g, i] = pick.split(".").map(Number);
  const target = groups[g!]?.items[i!]?.target;
  const on = live.midiStatus === "on";
  return (
    <>
      <div className="set-row" style={{ cursor: "default" }}>
        <span className="set-text"><b>Typing keyboard</b><span>Play the selected instrument with your computer keyboard. A to P are the white and black keys, Z X change the octave, C V how hard you hit. Shortcut: <span className="kbd">N</span></span></span>
        <Switch on={live.typing} label="Typing keyboard" onChange={setTyping} />
      </div>
      <div className="set-row" style={{ cursor: "default" }}>
        <span className="set-text"><b>MIDI controller</b><span>{on ? (live.devices.length ? `Connected: ${live.devices.map((d) => d.name).join(", ")}${live.sounding.length ? ` · playing ${chordName(live.sounding)}` : ""}` : "On. Nothing is plugged in yet: plug a controller in and it appears here.") : STATUS[live.midiStatus]}</span></span>
        <Switch on={on} label="MIDI controller" onChange={(v) => void setMidi(v)} />
      </div>
      {on && (
        <div className="live-grid">
          <label className="field small">Device
            <select className="sel" value={live.device} onChange={(e) => setLivePrefs({ device: e.target.value })}>
              <option value="all">All devices</option>
              {live.devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              {live.device !== "all" && !live.devices.some((d) => d.id === live.device) && <option value={live.device}>(unplugged)</option>}
            </select>
          </label>
          <label className="field small">MIDI channel
            <select className="sel" value={live.channel} onChange={(e) => setLivePrefs({ channel: Number(e.target.value) })}>
              {Array.from({ length: 17 }, (_, c) => <option key={c} value={c}>{c || "All"}</option>)}
            </select>
          </label>
          <label className="field small">Velocity
            <select className="sel" value={live.curve} onChange={(e) => setLivePrefs({ curve: e.target.value as VelocityCurve })}>
              <option value="soft">Soft: loud with a light touch</option><option value="normal">Normal</option><option value="hard">Hard: needs a heavy touch</option><option value="fixed">Always the same</option>
            </select>
          </label>
          {live.curve === "fixed" && <label className="field small">Fixed at {Math.round(live.fixedVelocity * 100)}%
            <input type="range" min={0.1} max={1} step={0.05} value={live.fixedVelocity} onChange={(e) => setLivePrefs({ fixedVelocity: Number(e.target.value) })} /></label>}
          <label className="field small">Octave shift
            <select className="sel" value={live.midiOctave} onChange={(e) => setLivePrefs({ midiOctave: Number(e.target.value) })}>
              {[-3, -2, -1, 0, 1, 2, 3].map((o) => <option key={o} value={o}>{o > 0 ? `+${o}` : o}</option>)}
            </select>
          </label>
        </div>
      )}
      {on && (
        <div className="set-row" style={{ cursor: "default" }}>
          <span className="set-text"><b>Pads mode</b><span>Notes from C1 (36) up always play your drum pads, whichever channel is selected. With a drum selected they do anyway.</span></span>
          <Switch on={live.pads} label="Pads mode" onChange={(pads) => setLivePrefs({ pads })} />
        </div>
      )}
      <label className="field small" title="The studio already takes off the delay it knows about. Bluetooth headphones add more that it can't see.">Recording timing: {live.offsetMs === 0 ? "no extra shift" : `${Math.abs(live.offsetMs)} ms ${live.offsetMs > 0 ? "earlier" : "later"}`}. If recorded notes land late, move this right
        <input type="range" min={-100} max={300} step={5} value={live.offsetMs} aria-label="Recording timing" onChange={(e) => setLivePrefs({ offsetMs: Number(e.target.value) })} />
      </label>

      <h3 className="section">Knobs and buttons</h3>
      <p className="small dim" style={{ margin: "0 0 8px" }}>Tie anything to your controller: pick it here, or right-click a mixer fader, pan or instrument slider. A knob takes hold once it passes the current value, so nothing jumps.</p>
      <div className="row wrap">
        <select className="sel" style={{ flex: 1, minWidth: 0 }} value={pick} aria-label="Control to link" onChange={(e) => setPick(e.target.value)}>
          {groups.map((x, a) => <optgroup key={x.group} label={x.group}>{x.items.map((t, b) => <option key={b} value={`${a}.${b}`}>{t.label}</option>)}</optgroup>)}
        </select>
        {live.learning
          ? <button className="btn small" onClick={() => learn(null)}>Move a knob… (cancel)</button>
          : <button className="btn small primary" disabled={!target || live.midiStatus === "unsupported"} onClick={() => { learn(target!); void setMidi(true); }}>Learn</button>}
      </div>
      {live.links.map((l) => (
        <div key={l.source} className="set-row compact" style={{ cursor: "default", marginTop: 4 }}>
          <span className="set-text"><b>{targetName(l.target)}</b><span>{sourceLabel(l.source)}{l.target.kind !== "transport" && !controlFor(project, l.target) ? " · not in this song" : ""}</span></span>
          <button className="mini-btn" aria-label={`Unlink ${targetName(l.target)}`} onClick={() => unlink(l.target)}>✕</button>
        </div>
      ))}
    </>
  );
}
