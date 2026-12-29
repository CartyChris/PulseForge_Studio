/** Export window: what, which files, how loud. The rest has good defaults under "More options". */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useStudio } from "../state/store";
import { exportAudio, exportMidi, exportRange, type ExportSummary, type ExportWhat } from "../audio/export";
import { estimateSize, type AudioFormat, type LoudnessGoal } from "../audio/encode";
import { DEFAULT_PATTERN, fileName } from "../audio/file-name";
import { secBetween, tempoOf } from "../../shared/tempo";
import { HEAVY_LIMITING_DB } from "../../shared/limiter";
import type { BitDepth } from "../../shared/wav";
import type { CoverArt } from "../../shared/audio-tags";
import type { Dither } from "../../shared/dither";
import { useEscape } from "./shell/escape";

type What = ExportWhat | "midi";
const WHAT: Array<[What, string, string]> = [
  ["song", "Whole song", "Start to finish, with the last reverb ringing out."],
  ["region", "Loop region", "Only the part between the loop markers."],
  ["loop", "Seamless loop", "The loop region at its exact length. Repeats without a gap in any app."],
  ["stems", "Stems", "One file per part, at your mix levels, for remixing or a mix engineer."],
  ["midi", "MIDI", "The notes only, for another DAW."],
];
const FORMATS: Array<[AudioFormat, string, string]> = [
  ["wav", "WAV", "Full quality, opens everywhere. For distributors, DAWs and mastering."],
  ["flac", "FLAC", "The same quality as WAV at about 60% of the size."],
  ["mp3", "MP3", "Small. For sending, beat stores and phones."],
];
const GOALS: Array<{ id: string; label: string; lufs?: number; tip: string }> = [
  { id: "off", label: "As mixed", tip: "Exactly the level you hear in the studio." },
  { id: "streaming", label: "Streaming", lufs: -14, tip: "Spotify, YouTube, TikTok. They turn louder songs down to about here." },
  { id: "apple", label: "Apple Music", lufs: -16, tip: "Matches Apple's Sound Check, and keeps the most punch." },
  { id: "store", label: "Beat store", lufs: -11, tip: "Stands up next to other previews without crushing the drums." },
  { id: "club", label: "Club", lufs: -9, tip: "Loud, for DJ sets. The drums give up some punch." },
  { id: "custom", label: "Custom", tip: "Pick your own number." },
  { id: "peak", label: "Peak only", tip: "Turned up until the loudest peak is at -1 dB. No limiting." },
];
const CEILING_DB = -1;

const store = {
  get: (k: string) => { try { return localStorage.getItem(`pf_export_${k}`) ?? ""; } catch { return ""; } },
  set: (k: string, v: string) => { try { localStorage.setItem(`pf_export_${k}`, v); } catch {} },
};
const mb = (bytes: number) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`);
const num = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : "-∞");
const time = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;

async function readCover(file: File): Promise<CoverArt> {
  if (file.size > 5e6) throw new Error("That picture is over 5 MB. Try a smaller one");
  const data = new Uint8Array(await file.arrayBuffer());
  const png = data[0] === 0x89 && data[1] === 0x50, jpg = data[0] === 0xff && data[1] === 0xd8;
  if (!png && !jpg) throw new Error("Cover art has to be a JPEG or PNG picture");
  const pic = await createImageBitmap(new Blob([data])).catch(() => { throw new Error("That picture couldn't be opened"); });
  const { width, height } = pic;
  pic.close();
  return { mime: png ? "image/png" : "image/jpeg", data, width, height };
}

export function ExportDialog({ onClose }: { onClose: () => void }) {
  const project = useStudio((s) => s.project), toast = useStudio((s) => s.toast);
  const hasLoop = project.loop.endTick > project.loop.startTick;
  const [what, setWhat] = useState<What>("song");
  const [formats, setFormats] = useState<AudioFormat[]>(() => { const saved = store.get("formats").split(",").filter((f): f is AudioFormat => FORMATS.some(([id]) => id === f)); return saved.length ? saved : ["wav"]; });
  const [goal, setGoal] = useState(() => (GOALS.some((g) => g.id === store.get("goal")) ? store.get("goal") : "off"));
  const [customLufs, setCustomLufs] = useState(-12);
  const [sampleRate, setSampleRate] = useState(44100);
  const [bitDepth, setBitDepth] = useState<BitDepth>(24);
  const [mp3Kbps, setMp3Kbps] = useState(320);
  const [dither, setDither] = useState<Dither>("tpdf");
  const [tailSec, setTailSec] = useState(2);
  const [pattern, setPattern] = useState(() => store.get("pattern") || DEFAULT_PATTERN);
  const [title, setTitle] = useState(project.name);
  const [artist, setArtist] = useState(() => store.get("artist"));
  const [cover, setCover] = useState<CoverArt | undefined>();
  const [zipStems, setZipStems] = useState(true);
  const [progress, setProgress] = useState<{ stage: string; done: number | null } | null>(null);
  const [results, setResults] = useState<ExportSummary[]>([]);
  const [error, setError] = useState("");
  const job = useRef<AbortController | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const busy = progress !== null;

  useEffect(() => { // keyboard starts inside the window, and goes back where it was afterwards
    const from = document.activeElement as HTMLElement | null;
    box.current?.focus();
    return () => {
      job.current?.abort();
      setTimeout(() => (from?.isConnected && from !== document.body ? from : document.querySelector<HTMLElement>(".proj-btn"))?.focus());
    };
  }, []);

  useEscape(() => { if (busy) job.current?.abort(); else onClose(); });
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Tab") {
      const all = [...box.current!.querySelectorAll<HTMLElement>("button, input, select, summary")].filter((x) => !(x as HTMLButtonElement).disabled && x.getClientRects().length);
      const first = all[0], last = all[all.length - 1], at = document.activeElement;
      if (e.shiftKey ? at === first || at === box.current : at === last) { e.preventDefault(); (e.shiftKey ? last : first)?.focus(); }
    }
    e.stopPropagation(); // typing here must not play drums or start the transport
  };

  const midi = what === "midi", stems = what === "stems", needsLoop = (what === "region" || what === "loop") && !hasLoop;
  const seconds = useMemo(() => {
    if (midi) return 0;
    const { from, to } = exportRange(project, what);
    return secBetween(tempoOf(project), from, Math.max(from, to)) + (what === "loop" ? 0 : tailSec);
  }, [project, what, midi, tailSec]);
  const size = formats.reduce((n, f) => n + estimateSize(f, seconds, { sampleRate, bitDepth, mp3Kbps }), 0);
  const example = fileName(pattern, project, stems ? "Drums" : what === "loop" ? "loop" : what === "region" ? "part" : undefined);
  const chosen = GOALS.find((g) => g.id === goal)!;

  const run = async () => {
    setError(""); setResults([]);
    store.set("artist", artist); store.set("pattern", pattern === DEFAULT_PATTERN ? "" : pattern); store.set("formats", formats.join()); store.set("goal", goal);
    setProgress({ stage: "Getting ready", done: null });
    const control = (job.current = new AbortController());
    try {
      if (midi) {
        const file = await exportMidi(project, useStudio.getState().selection.patternId, fileName(pattern, project));
        toast(`Exported ${file}`, "success");
      } else {
        const loudness: LoudnessGoal = goal === "off" ? { kind: "off" } : goal === "peak" ? { kind: "peak", peakDb: CEILING_DB } : { kind: "lufs", lufs: chosen.lufs ?? customLufs, ceilingDb: CEILING_DB };
        const done = await exportAudio(project, { what, formats, sampleRate, bitDepth, mp3Kbps, dither, loudness, tailSec, namePattern: pattern, title, artist, cover, zipStems },
          { signal: control.signal, onProgress: (stage, d) => { if (!control.signal.aborted) setProgress({ stage, done: d }); } });
        setResults(done);
        toast(`Exported ${done.length} file${done.length === 1 ? "" : "s"}`, "success");
      }
    } catch (e) {
      if (control.signal.aborted) toast("Export cancelled");
      else setError(e instanceof Error ? e.message : String(e));
    }
    job.current = null;
    setProgress(null);
  };

  const toggle = (f: AudioFormat) => setFormats((now) => (now.includes(f) ? (now.length > 1 ? now.filter((x) => x !== f) : now) : FORMATS.map(([id]) => id).filter((id) => id === f || now.includes(id))));
  const master = !stems && results[0];

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()} onKeyDown={keys}>
      <div className="modal export-win" role="dialog" aria-modal="true" aria-label="Export Audio" tabIndex={-1} ref={box}>
        <h2>Export Audio</h2>
        <fieldset disabled={busy}>
          <div className="field">
            <label id="ex-what">What</label>
            <div className="ex-chips" role="radiogroup" aria-labelledby="ex-what">
              {WHAT.map(([id, label]) => <button key={id} type="button" role="radio" aria-checked={what === id} className={`chip ${what === id ? "on" : ""}`} onClick={() => { setWhat(id); setResults([]); }}>{label}</button>)}
            </div>
            <span className="small dim">{needsLoop ? "Drag across the ruler on the Song page to set a loop region first." : WHAT.find(([id]) => id === what)![2]}</span>
          </div>

          {!midi && <>
            <div className="field">
              <label id="ex-files">Files (pick as many as you like)</label>
              <div className="ex-formats" role="group" aria-labelledby="ex-files">
                {FORMATS.map(([id, label, tip]) => (
                  <button key={id} type="button" role="checkbox" aria-checked={formats.includes(id)} className={`ex-format ${formats.includes(id) ? "on" : ""}`} onClick={() => toggle(id)}>
                    <strong>{label}</strong><span>{tip}</span>
                  </button>
                ))}
              </div>
            </div>
            {!stems && (
              <div className="field">
                <label id="ex-loud">Loudness</label>
                <div className="ex-chips" role="radiogroup" aria-labelledby="ex-loud">
                  {GOALS.map((g) => <button key={g.id} type="button" role="radio" aria-checked={goal === g.id} className={`chip ${goal === g.id ? "on" : ""}`} onClick={() => setGoal(g.id)}>{g.label}{g.lufs && <span className="dim">{g.lufs}</span>}</button>)}
                </div>
                {goal === "custom" && <div className="row"><input type="range" min={-24} max={-6} step={0.5} value={customLufs} aria-label="Loudness target in LUFS" onChange={(e) => setCustomLufs(Number(e.target.value))} style={{ flex: 1, padding: 0 }} /><span className="mono small">{customLufs.toFixed(1)} LUFS</span></div>}
                <span className="small dim">{chosen.tip}</span>
              </div>
            )}
          </>}

          <details>
            <summary>More options <span className="dim small mono">{example}.{midi ? "mid" : stems && zipStems ? "zip" : formats[0]}</span></summary>
            {!midi && <div className="ex-grid">
              {formats.some((f) => f !== "mp3") && <div className="field"><label htmlFor="ex-bits">Bit depth</label>
                <select id="ex-bits" value={bitDepth} onChange={(e) => setBitDepth(Number(e.target.value) as BitDepth)}>
                  <option value={16}>16-bit (CD, some distributors)</option>
                  <option value={24}>24-bit (best for most things)</option>
                  <option value={32}>32-bit float (never clips{formats.includes("flac") ? "; FLAC gets 24" : ""})</option>
                </select></div>}
              {formats.includes("mp3") && <div className="field"><label htmlFor="ex-kbps">MP3 quality</label>
                <select id="ex-kbps" value={mp3Kbps} onChange={(e) => setMp3Kbps(Number(e.target.value))}>
                  <option value={320}>320 kbps (best)</option>
                  <option value={256}>256 kbps</option>
                  <option value={192}>192 kbps</option>
                  <option value={128}>128 kbps (quick preview)</option>
                </select></div>}
              <div className="field"><label htmlFor="ex-rate">Sample rate</label>
                <select id="ex-rate" value={sampleRate} onChange={(e) => setSampleRate(Number(e.target.value))}>
                  {[44100, 48000, 88200, 96000].map((r) => <option key={r} value={r}>{r / 1000} kHz{r === 44100 ? " (music)" : r === 48000 ? " (video)" : ""}</option>)}
                </select></div>
              {formats.some((f) => f !== "mp3") && bitDepth !== 32 && <div className="field"><label htmlFor="ex-dither">Dither</label>
                <select id="ex-dither" value={dither} onChange={(e) => setDither(e.target.value as Dither)}>
                  <option value="tpdf">On (smooth fade-outs)</option>
                  <option value="shaped">On, noise moved out of the way</option>
                  <option value="off">Off</option>
                </select></div>}
              {what !== "loop" && <div className="field"><label htmlFor="ex-tail">Reverb and delay tail</label>
                <select id="ex-tail" value={tailSec} onChange={(e) => setTailSec(Number(e.target.value))}>
                  {[0, 1, 2, 4, 8].map((t) => <option key={t} value={t}>{t ? `${t} s` : "None"}</option>)}
                </select></div>}
              {stems && <div className="field"><label htmlFor="ex-zip">Stems as</label>
                <select id="ex-zip" value={zipStems ? "zip" : "files"} onChange={(e) => setZipStems(e.target.value === "zip")}>
                  <option value="zip">One zip</option><option value="files">Separate files</option>
                </select></div>}
              <div className="field"><label htmlFor="ex-title">Title</label><input id="ex-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></div>
              <div className="field"><label htmlFor="ex-artist">Artist</label><input id="ex-artist" value={artist} maxLength={200} placeholder="Remembered for next time" onChange={(e) => setArtist(e.target.value)} /></div>
              {formats.some((f) => f !== "wav") && <div className="field"><label htmlFor="ex-cover">Cover art {cover && <button type="button" className="btn small ghost" onClick={() => setCover(undefined)}>Remove</button>}</label>
                <input id="ex-cover" type="file" accept="image/jpeg,image/png" onChange={(e) => { const f = e.target.files?.[0]; if (f) readCover(f).then(setCover, (err: Error) => { setCover(undefined); toast(err.message, "error"); }); }} /></div>}
            </div>}
            <div className="field"><label htmlFor="ex-name">File name</label>
              <input id="ex-name" value={pattern} maxLength={120} spellCheck={false} onChange={(e) => setPattern(e.target.value)} />
              <span className="small dim">You can use {"{name} {bpm} {key} {date}"}. This one: {example}</span></div>
          </details>
        </fieldset>

        {progress && (
          <div className="ex-progress" role="status">
            <span className="small">{progress.stage}{progress.done !== null && progress.done > 0 ? ` ${Math.round(progress.done * 100)}%` : "…"}</span>
            <progress max={1} value={progress.done ?? undefined} aria-label={progress.stage} />
          </div>
        )}
        {error && <p className="ex-note bad" role="alert">{error}</p>}
        {results.length > 0 && (
          <div className="ex-results">
            {results.map((r) => (
              <div key={r.file} className="take-row">
                <span className="ex-file">{r.file}</span>
                <span className="dim small mono">{time(r.durationSec)} · {mb(r.bytes)}</span>
                {r.clipped && <span className="ex-bad">CLIPPED</span>}
              </div>
            ))}
            {master && Number.isFinite(master.after.samplePeak) && (
              <table className="ex-loudness small">
                <thead><tr><th scope="col">Loudness</th><th scope="col">Your mix</th><th scope="col">In the file</th></tr></thead>
                <tbody>
                  <tr><th scope="row">Overall</th><td>{num(master.before.integrated)} LUFS</td><td>{num(master.after.integrated)} LUFS</td></tr>
                  <tr><th scope="row">Loudest moment</th><td>{num(master.before.momentaryMax)} LUFS</td><td>{num(master.after.momentaryMax)} LUFS</td></tr>
                  <tr><th scope="row">Highest peak</th><td>{num(master.before.truePeak)} dBTP</td><td>{num(master.after.truePeak)} dBTP</td></tr>
                </tbody>
              </table>
            )}
            {master && !Number.isFinite(master.after.samplePeak) && <p className="ex-note bad">This file is silent. Check that nothing is muted and that there is something in the part you exported.</p>}
            {master && master.limitedDb > HEAVY_LIMITING_DB && <p className="ex-note">Getting this loud took up to {master.limitedDb.toFixed(1)} dB of limiting, so the hardest hits are flattened. For more punch, pick a quieter target, or turn down the loudest drum in the mix.</p>}
            {results.some((r) => r.clipped) && <p className="ex-note bad">Some peaks go over the top and were cut off. {stems ? "Turn those parts down, or use 32-bit float WAV." : "Pick a loudness target or turn the master down, then export again."}</p>}
          </div>
        )}
        <div className="row end">
          {!midi && !busy && !needsLoop && <span className="small dim" style={{ marginRight: "auto" }}>{time(seconds)} · about {mb(size)}{stems ? " per part" : ""}</span>}
          {busy ? <button className="btn danger" onClick={() => job.current?.abort()}>Cancel export</button> : <button className="btn" onClick={onClose}>Close</button>}
          <button className="btn primary" onClick={run} disabled={busy || needsLoop}>{busy ? "Exporting…" : "Export"}</button>
        </div>
      </div>
    </div>
  );
}
