/** Add channel: every kit sound and instrument, with search. */
import { useMemo, useState } from "react";
import { useStudio } from "../../state/store";
import { DRUM_KITS } from "../../engine/kits";
import { INSTRUMENT_PRESETS } from "../../engine/instruments";
import { COLORS } from "./StepRow";
import type { InstrumentRef } from "../../../shared/project";

export function AddChannel({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState("");
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (...text: string[]) => { const all = text.join(" ").toLowerCase(); return words.every((w) => all.includes(w)); };
  const kits = useMemo(() => DRUM_KITS.map((kit) => ({ kit, sounds: kit.sounds.filter((s) => hit(kit.name, s.name, s.role)) })).filter((k) => k.sounds.length), [q]);
  const presets = useMemo(() => INSTRUMENT_PRESETS.filter((p) => hit(p.name, p.category)), [q]);
  const add = (name: string, instrument: InstrumentRef) => {
    const { project, dispatch } = useStudio.getState();
    dispatch({ type: "createChannel", name, color: COLORS[project.channels.length % COLORS.length], instrument });
  };
  const drum = (kitId: string, s: { id: string; name: string }) => add(s.name, { type: "drum-sound", kitId, soundId: s.id });
  const cats = [...new Set(presets.map((p) => p.category))];
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <div className="modal add-channel" role="dialog" aria-label="Add Channel">
        <h2>Add Channel</h2>
        <input className="search-box" type="search" autoFocus placeholder="Search sounds and instruments…" aria-label="Search sounds and instruments" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="add-cols">
          {kits.length > 0 && <div>
            <h3 className="section">Drum Kits</h3>
            {kits.map(({ kit, sounds }) => (
              <div key={kit.id} style={{ marginBottom: 8 }}>
                <div className="row">
                  <strong className="small">{kit.name}</strong>
                  <button className="mini-btn" onClick={() => {
                    for (const r of ["kick", "snare", "clap", "hat-closed", "hat-open", "perc"]) drum(kit.id, kit.sounds.find((s) => s.role === r)!);
                    useStudio.getState().toast(`Added ${kit.name} starter channels`, "success");
                    onClose();
                  }}>+ starter set</button>
                </div>
                <div className="row wrap add-list">
                  {sounds.map((s) => <button key={s.id} className="mini-btn" title={`Add ${s.name}`} onClick={() => { drum(kit.id, s); onClose(); }}>{s.name}</button>)}
                </div>
              </div>
            ))}
          </div>}
          {cats.length > 0 && <div>
            <h3 className="section">Instruments</h3>
            {cats.map((cat) => (
              <div key={cat} style={{ marginBottom: 8 }}>
                <strong className="small">{cat}</strong>
                <div className="row wrap add-list">
                  {presets.filter((p) => p.category === cat).map((p) => (
                    <button key={p.id} className="mini-btn" onClick={() => { add(p.name, { type: "synth", synthId: p.engineId, presetId: p.id, params: p.params }); onClose(); }}>{p.name}</button>
                  ))}
                </div>
              </div>
            ))}
          </div>}
          {!kits.length && !cats.length && <p className="dim">Nothing called “{q}”. Try a sound like “hat” or “bass”.</p>}
        </div>
        <div className="row end"><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
