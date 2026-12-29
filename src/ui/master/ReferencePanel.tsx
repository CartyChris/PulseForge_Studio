/** Load a finished song and switch between it and yours at the same loudness. */
import { useEffect, useState } from "react";
import { isAudioFile } from "../../audio/assets";
import { chooseReference, loadReference, referenceFromFile, referenceLevel, setReference, setReferencePlay, toggleReference, useReference } from "../../engine/reference";
import { readReference } from "../../engine/reference-data";
import { masterEq } from "../../engine/mix-check";
import { useMonitor } from "../../engine/monitor";
import { matchEq, type EqMatch } from "../../engine/spectrum";
import { getHost } from "../../host/adapter";
import { useStudio } from "../../state/store";
import { MASTER_ID } from "../../../shared/project";
import { Icon } from "../shell/Icons";
import { listenToMix } from "./listen";

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function ReferencePanel() {
  const project = useStudio((s) => s.project), playing = useStudio((s) => s.playing);
  const ref = readReference(project), r = useReference(), source = useMonitor((s) => s.source);
  const [match, setMatch] = useState<(EqMatch & { low: number; high: number; assetId: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  const { toast, update } = useStudio.getState();
  useEffect(() => { void loadReference().catch((e) => toast(`Could not load the reference: ${e}`, "error")); }, [ref?.assetId, project.id, toast]);
  useEffect(() => { if (r.status !== "ready") return; const t = setInterval(() => tick((n) => n + 1), 500); return () => clearInterval(t); }, [r.status]); // the level match moves as the song is measured

  const pickFile = async () => {
    const [f] = await getHost().importFiles({ accept: [".wav", ".mp3", ".aac", ".m4a", ".ogg", ".flac", ".aif", ".aiff"], multiple: false });
    if (!f) return;
    if (!isAudioFile(f)) return toast(`${f.name} isn't an audio file`, "error");
    setBusy(true);
    try { await referenceFromFile(f.name, f.data); } catch (e) { toast(`${f.name}: ${e}`, "error"); } finally { setBusy(false); }
  };
  const suggest = async () => {
    setBusy(true);
    try {
      const heard = await listenToMix();
      const look = useReference.getState().look;
      if (!heard || !look || !ref) return;
      if (!Number.isFinite(heard.sound.loudness.integrated)) return toast("Add some sounds first, then compare");
      const eq = heard.project.mixer.channels.find((c) => c.id === MASTER_ID)?.effects.find((e) => e.type === "eq3" && e.enabled);
      const low = eq?.params.lowFreq ?? 400, high = eq?.params.highFreq ?? 2500;
      setMatch({ ...matchEq(heard.sound.bands, look.bands, low, high), low, high, assetId: ref.assetId });
    } catch (e) { toast(`Comparing failed: ${e}`, "error"); } finally { setBusy(false); }
  };

  const songs = project.assets.filter((a) => a.durationSec >= 5);
  const picker = (
    <div className="row mp-pick">
      <select className="sel" value={ref?.assetId ?? ""} aria-label="Reference track" onChange={(e) => chooseReference(project.assets.find((a) => a.id === e.target.value) ?? null)}>
        <option value="">{songs.length ? "No reference" : "Nothing in this project's sounds yet"}</option>
        {songs.map((a) => <option key={a.id} value={a.id}>{a.name} ({clock(a.durationSec)})</option>)}
      </select>
      <button className="btn small" disabled={busy} onClick={pickFile} title="A finished song from this device. It stays on this device and is never exported."><Icon name="plus" size={13} /> From a file</button>
    </div>
  );
  const { gainDb, short } = referenceLevel(), eq3 = match?.eq3, shown = match && match.assetId === ref?.assetId ? match : null;
  return (
    <section className="mp-box mp-ref" aria-label="Reference track">
      <div className="mp-head"><b>Reference track</b><div className="spacer" />
        {r.status === "ready" && (
          <span className="seg" role="radiogroup" aria-label="Listen to">
            <button role="radio" aria-checked={source === "song"} className={source === "song" ? "on" : ""} title="Your song (X)" onClick={() => source !== "song" && void toggleReference()}>Your song</button>
            <button role="radio" aria-checked={source === "reference"} className={source === "reference" ? "on" : ""} title="The reference (X)" onClick={() => source !== "reference" && void toggleReference()}>Reference</button>
          </span>
        )}
      </div>
      {picker}
      {!ref && <p className="small dim">Pick a finished song you love. Switch between it and yours with one key (X), at the same loudness.</p>}
      {r.status === "loading" && <p className="small dim">Listening to it… {Math.round(r.progress * 100)}%</p>}
      {r.status === "missing" && <p className="small dim">This reference isn't on this device. Choose it again.</p>}
      {r.status === "ready" && ref && r.look && (
        <>
          <p className="small dim" data-ref-level={gainDb.toFixed(2)}>
            It measures {r.look.loudness.integrated.toFixed(1)} LUFS. Playing it {Math.abs(gainDb).toFixed(1)} dB {gainDb <= 0 ? "quieter" : "louder"} to match your song.{short > 0.5 ? ` Still ${short.toFixed(1)} dB quieter: its peaks have no more room.` : ""}
          </p>
          <div className="row mp-wrap">
            <button className={`btn small ${r.alone ? "primary" : ""}`} disabled={playing} aria-pressed={r.alone} onClick={() => setReferencePlay({ alone: !r.alone })} title="Hear the reference by itself while your song is stopped"><Icon name={r.alone ? "stop" : "play"} size={12} /> {r.alone ? "Stop it" : "Play it"}</button>
            <button className={`chip ${r.sync ? "on" : ""}`} aria-pressed={r.sync} onClick={() => setReferencePlay({ sync: !r.sync })} title={r.sync ? "The reference follows your song's position" : "The reference runs on by itself"}>Follow the song</button>
            <button className={`chip ${r.loop ? "on" : ""}`} aria-pressed={!!r.loop} onClick={() => setReferencePlay({ loop: r.loop ? null : [Math.min(ref.startSec, Math.max(0, r.durationSec - 1)), Math.min(r.durationSec, ref.startSec + 16)] })} title="Repeat only a part of it">Loop a part</button>
          </div>
          <div className="mp-ranges">
            <label>Starts at <span className="mono">{clock(ref.startSec)}</span><input type="range" min={0} max={Math.max(1, Math.floor(r.durationSec - 1))} step={0.1} value={ref.startSec} aria-label="Reference start" onChange={(e) => setReference({ startSec: Number(e.target.value) })} /></label>
            {r.loop && <>
              <label>Loop from <span className="mono">{clock(r.loop[0])}</span><input type="range" min={0} max={Math.max(0, r.loop[1] - 0.5)} step={0.1} value={r.loop[0]} aria-label="Loop start" onChange={(e) => setReferencePlay({ loop: [Number(e.target.value), r.loop![1]] })} /></label>
              <label>to <span className="mono">{clock(r.loop[1])}</span><input type="range" min={r.loop[0] + 0.5} max={r.durationSec} step={0.1} value={r.loop[1]} aria-label="Loop end" onChange={(e) => setReferencePlay({ loop: [r.loop![0], Number(e.target.value)] })} /></label>
            </>}
            <label>Trim <span className="mono">{ref.gainDb > 0 ? "+" : ""}{ref.gainDb.toFixed(1)} dB</span><input type="range" min={-12} max={12} step={0.5} value={ref.gainDb} aria-label="Reference trim" onChange={(e) => setReference({ gainDb: Number(e.target.value) })} /></label>
          </div>
          <button className="btn small" disabled={busy} onClick={suggest} title="Compares the tone of your busiest eight bars with the reference"><Icon name="wand" size={13} /> {busy ? "Comparing…" : "Match EQ: what is different?"}</button>
          {shown && (
            <div className="mp-match" aria-live="polite">
              {shown.moves.length === 0 ? <p className="small">Your tone is already very close to it.</p> : <ul className="small">{shown.moves.map((m) => <li key={m.region}>{m.text}</li>)}</ul>}
              {eq3 && (eq3.low !== 0 || eq3.mid !== 0 || eq3.high !== 0) && (
                <button className="btn small" onClick={() => { update((p) => masterEq(p, eq3, shown.low, shown.high)); setMatch(null); toast("Gentle EQ added to the master (undo with ⌘Z)", "success"); }}
                  title={`Low ${eq3.low} dB, mid ${eq3.mid} dB, high ${eq3.high} dB on the master equalizer`}>Go halfway there for me</button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
