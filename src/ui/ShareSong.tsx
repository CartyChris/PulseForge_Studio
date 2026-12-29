/** "Share as link", and the card shown when someone opens one. */
import { useEffect, useMemo, useRef, useState } from "react";
import { exportPortable } from "../audio/export";
import { formatSeconds } from "../../shared/time";
import { secAt, tempoOf } from "../../shared/tempo";
import { songEndTick } from "../engine/playback-plan";
import { openIncoming, songLink, useIncoming } from "../state/share";
import { playPreview, stopPreview } from "../state/song-preview";
import { useStudio } from "../state/store";
import { Icon } from "./shell/Icons";
import { Sheet } from "./shell/Sheet";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ShareSong({ onClose }: { onClose: () => void }) {
  const project = useStudio((s) => s.project), toast = useStudio((s) => s.toast);
  const link = useMemo(() => songLink(project), [project]);
  const box = useRef<HTMLInputElement>(null);
  const copy = async () => {
    try { await navigator.clipboard.writeText(link.url); toast("Link copied", "success"); }
    catch { box.current?.select(); toast("Press ⌘C or Ctrl+C to copy the selected link"); }
  };
  return (
    <Sheet title="Share as link" icon="export" width={560} onClose={onClose}>
      <p className="small dim">The whole song is inside the link: every note, sound setting, clip and mixer move. Nothing is uploaded, and whoever opens it gets their own copy to play and edit.</p>
      {link.tooLong
        ? <p className="lm-note warn">This song is too big for a link that works everywhere. Send it as a file instead: it holds the audio too, and opens with Import.</p>
        : <div className="row vh-name">
            <input ref={box} className="bk-input mono" readOnly value={link.url} aria-label="Song link" onFocus={(e) => e.target.select()} />
            <button className="btn primary" onClick={() => void copy()}><Icon name="copy" size={14} /> Copy</button>
          </div>}
      {link.missing.length > 0 && <p className="small"><b>Not included</b> (your own audio can't travel in a link): {link.missing.join(", ")}</p>}
      <p className="small faint">Left out on purpose: session notes, marker comments, takes, AI prompts and file details.</p>
      <div className="row end">
        <button className={`btn ${link.tooLong ? "primary" : ""}`} onClick={async () => {
          try { const note = await exportPortable(project); toast(`Portable project exported${note && `. ${note}`}`, "success"); } catch (e) { toast(errText(e), "error"); }
        }}>Save as a file (.pfproj)</button>
      </div>
    </Sheet>
  );
}

export function IncomingSong() {
  const song = useIncoming((s) => s.song), toast = useStudio((s) => s.toast);
  const [state, setState] = useState<"idle" | "rendering" | "playing" | "opening">("idle");
  useEffect(() => stopPreview, []);
  if (!song) return null;
  const p = song.project, end = songEndTick(p);
  const close = () => { stopPreview(); useIncoming.setState({ song: null }); };
  const listen = async () => {
    if (state !== "idle") return stopPreview();
    try {
      const playing = playPreview(p, (s) => setState(s === "playing" ? "playing" : "idle"));
      setState("rendering");
      await playing;
    } catch (e) { toast(errText(e), "error"); }
  };
  const open = async () => {
    stopPreview();
    setState("opening");
    try {
      await openIncoming();
      useStudio.getState().setTab("playlist");
      toast(`"${p.name}" is yours to edit. The song you had open is saved`, "success");
    } catch (e) { toast(`It could not be opened: ${errText(e)}`, "error"); setState("idle"); }
  };
  return (
    <Sheet title="Someone shared a song" icon="song" width={480} onClose={close}>
      <div className="vh-card">
        <b className="vh-song">{p.name}</b>
        <span className="dim">{p.bpm} BPM · {p.key} {p.scale} · {end ? formatSeconds(secAt(tempoOf(p), end)) : "a loop"} · {p.channels.length} instrument{p.channels.length === 1 ? "" : "s"}</span>
      </div>
      {song.missing.length > 0 && <p className="small"><b>Not included</b> (the sender's own audio): {song.missing.join(", ")}</p>}
      <div className="row end wrap">
        <button className="btn" disabled={state === "opening"} onClick={() => void listen()}><Icon name={state === "idle" ? "play" : "stop"} size={14} /> {state === "rendering" ? "Getting ready…" : state === "playing" ? "Stop" : "Play it"}</button>
        <div className="spacer" />
        <button className="btn" onClick={close}>Cancel</button>
        <button className="btn primary" disabled={state === "opening"} onClick={() => void open()}>Open as new project</button>
      </div>
    </Sheet>
  );
}
