/** AI Producer — describe → plan → compose → arrange → mix → review, then iterate in plain English. */
import { useEffect, useState } from "react";
import { useStudio, pickFields } from "../../state/store";
import { useProducer } from "../../ai/useProducer";
import { OnDeviceAI } from "../OnDeviceAI";
import { ClaudeHostCard } from "../ClaudeHostCard";
import { GENRES, GENRE_IDS, type GenreId, type ProductionSpec } from "../../../shared/producer";
import { NOTE_NAMES, SCALES } from "../../../shared/time";
import { engine } from "../../engine/engine";
import { BrainButton } from "../BrainPicker";
import { Icon, type IconName } from "../shell/Icons";
import { ShowAt, Coach, useLevel } from "../shell/Level";
import { GENRE_COLORS, IDEAS } from "./Home";
import { ExportDialog } from "../ProjectMenu";
import { useGenerate, previewAsset, placeOnSong, stopPreview } from "../../audio/sampling";
import type { AudioOutput } from "../../ai/generate-audio";

const STAGE_ICON: Record<string, IconName> = { plan: "sparkles", compose: "keys", arrange: "song", mix: "mixer", review: "headphones" };
const COMPLEXITY_NOTE = {
  low: "Quicker and lighter: fewer layers and a short, simple form.",
  medium: "Balanced: a full arrangement planned in one AI pass. The default.",
  high: "Takes much, much longer and uses much more of your AI usage: after planning, the AI re-edits the whole song three more times, building a proper hook or chorus, lifts into it, a contrasting bridge or breakdown, a varied second verse and counter-melodies. Works for any style, EDM to folk, instrumental or classical-style. With no AI connected, the same full form is built offline.",
} as const;
const REVISE_IDEAS = ["faster", "darker", "hit harder", "more swing", "another version", "longer", "softer, more space", "use a piano"];

export function Producer() {
  const level = useLevel();
  const { setTab, playing } = useStudio(pickFields("setTab", "playing"));
  const p = useProducer();
  const [prompt, setPrompt] = useState(p.lastRequest?.prompt ?? "");
  const [genre, setGenre] = useState<GenreId | "">("");
  const [bpm, setBpm] = useState("");
  const [key, setKey] = useState("");
  const [scale, setScale] = useState("");
  const [length, setLength] = useState<ProductionSpec["length"] | "">("");
  const [append, setAppend] = useState(false);
  const [output, setOutput] = useState<"project" | AudioOutput>("project");
  const g = useGenerate();
  const audioMode = output !== "project";
  const [change, setChange] = useState("");
  const [exportOpen, setExportOpen] = useState(false);

  useEffect(() => { void p.refreshProviders(); }, []); // mount only
  const run = audioMode ? g.run : p.run;
  const running = audioMode ? g.running : p.running;

  const go = () => {
    if (audioMode) {
      void g.start({
        prompt: prompt || (genre ? GENRES[genre].name : "beat"), output, loopBars: 8, complexity: p.complexity,
        overrides: { genre: genre || undefined, bpm: bpm ? Math.max(50, Math.min(200, Number(bpm))) : undefined, key: key || undefined, scale: scale || undefined, length: length || undefined },
      });
      return;
    }
    void p.start({
      prompt: prompt || (genre ? GENRES[genre].name : "beat"),
      mode: append ? "append" : "replace",
      overrides: {
        genre: genre || undefined,
        bpm: bpm ? Math.max(50, Math.min(200, Number(bpm))) : undefined,
        key: key || undefined,
        scale: scale || undefined,
        length: length || undefined,
      },
    });
  };
  const play = async () => {
    if (engine.playing) { engine.stop(); return; }
    useStudio.getState().setPlayMode("song");
    await engine.play(0);
  };

  return (
    <div className="page-fill">
      <div className="page-bar">
        <h1><Icon name="sparkles" /> AI Producer</h1>
        <span className="sub">A full beat from one sentence. With AI or fully offline.</span>
        <div className="spacer" />
        <BrainButton label="AI" />
        <ShowAt min="intermediate">
          <label className="small dim row" title="After mixing, an AI mix engineer reviews the measurements and suggests fixes">
            <input type="checkbox" checked={p.review} onChange={(e) => p.setReview(e.target.checked)} /> Review
          </label>
          <label className="small dim row" title="Apply the reviewer's safe mixer fixes automatically (always undoable)">
            <input type="checkbox" checked={p.autoApply} onChange={(e) => p.setAutoApply(e.target.checked)} /> Auto-apply fixes
          </label>
        </ShowAt>
      </div>

      <div className="fill" style={{ overflowY: "auto" }}>
        <Coach id="producer-intro" title="How it works:">
          the planner (your AI, or the offline producer) picks genre, tempo, key, chords, form and sounds. Then the engine writes every note in key, builds the session on real mixer tracks, and checks loudness on a test render. Every step can be undone.
        </Coach>
        <div className="grid two" style={{ padding: 16, alignItems: "start" }}>
          <div style={{ gridColumn: "1 / -1" }}><ClaudeHostCard /></div>
          {/* ── request ── */}
          <div className="card">
            <h3><Icon name="wand" /> Describe your beat</h3>
            <textarea className="prompt-box" style={{ width: "100%" }} rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)}
              placeholder="Genre, mood, tempo, key, instruments, references… e.g. “moody drill beat with strings and a sliding 808, 142 bpm in F# minor”"
              onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) go(); }} />
            <div className="idea-row">{IDEAS.slice(0, 5).map((i) => <button key={i} className="chip" onClick={() => setPrompt(i)}>{i}</button>)}</div>

            <h3 className="section">Genre</h3>
            <div className="row wrap">
              <button className={`chip ${genre === "" ? "on" : ""}`} onClick={() => setGenre("")}>Auto</button>
              {GENRE_IDS.map((g) => (
                <button key={g} className={`chip ${genre === g ? "on" : ""}`} style={genre === g ? { borderColor: GENRE_COLORS[g] } : undefined} onClick={() => setGenre(g)} title={GENRES[g].blurb}>{GENRES[g].name}</button>
              ))}
            </div>

            <ShowAt min="intermediate">
              <h3 className="section">Options</h3>
              <div className="row wrap">
                <label className="small dim row">BPM <input className="num-input" placeholder="auto" value={bpm} onChange={(e) => setBpm(e.target.value.replace(/\D/g, ""))} /></label>
                <select className="sel" value={key} onChange={(e) => setKey(e.target.value)} aria-label="Key"><option value="">Key: auto</option>{NOTE_NAMES.map((n) => <option key={n}>{n}</option>)}</select>
                <select className="sel" value={scale} onChange={(e) => setScale(e.target.value)} aria-label="Scale"><option value="">Scale: auto</option>{Object.keys(SCALES).filter((s) => s !== "chromatic").map((s) => <option key={s}>{s}</option>)}</select>
                <select className="sel" value={length} onChange={(e) => setLength(e.target.value as ProductionSpec["length"])} aria-label="Length">
                  <option value="">Length: auto</option><option value="short">Short (~1 min)</option><option value="standard">Standard (~2–3 min)</option><option value="extended">Extended (~4 min)</option>
                </select>
                <label className="small dim row" title="Add the new beat after your current song instead of replacing the arrangement">
                  <input type="checkbox" checked={append} onChange={(e) => setAppend(e.target.checked)} /> Add to current song
                </label>
              </div>
            </ShowAt>

            <h3 className="section">Song complexity</h3>
          <div className="seg" role="radiogroup" aria-label="Song complexity">
            {(["low", "medium", "high"] as const).map((c) => (
              <button key={c} role="radio" aria-checked={p.complexity === c} className={p.complexity === c ? "on" : ""} onClick={() => p.setComplexity(c)}>{c === "low" ? "Low" : c === "medium" ? "Medium" : "High"}</button>
            ))}
          </div>
          <p className={`small ${p.complexity === "high" ? "complexity-warn" : "faint"}`} style={{ margin: "6px 0 0" }}>{COMPLEXITY_NOTE[p.complexity]}</p>

          <h3 className="section">What do you want back?</h3>
            <div className="seg" role="radiogroup" aria-label="Output">
              {([["project", "Editable song", "song"], ["song", "Full song audio", "wave"], ["loop", "Loop / sample", "loop"], ["stems", "Stem pack", "layers"]] as const).map(([id, label, icon]) => (
                <button key={id} role="radio" aria-checked={output === id} className={output === id ? "on" : ""} onClick={() => setOutput(id)}><Icon name={icon} size={14} />{label}</button>
              ))}
            </div>
            <div className="row wrap" style={{ marginTop: 12 }}>
              {!running
                ? <button className="btn primary big" onClick={go}><Icon name="sparkles" /> {audioMode ? "Make audio" : "Produce beat"}</button>
                : <button className="btn danger big" onClick={audioMode ? g.cancel : p.cancel}><Icon name="stop" /> Cancel</button>}
              <span className="small faint">{audioMode
                ? output === "song" ? "Renders a mixed, mastered song into your library. Your project isn't touched"
                  : output === "loop" ? "An 8-bar seamless loop for your library: chop it, flip it, use it as a sample"
                  : "The 8-bar loop plus separate drums, bass, chords and melody stems"
                : append ? "Adds after your song" : "Replaces the arrangement (your recordings & imports stay). Undo with ⌘Z"}</span>
            </div>
          </div>

          {/* ── progress + result ── */}
          <div className="col">
            {!run && (
              <div className="card">
                <h3><Icon name="layers" /> The pipeline</h3>
                <div className="stage-list">
                  {(["Plan: genre, tempo, key, chords, form, sounds", "Compose: drums, 808/bass, chords, melody, counter-melody", "Arrange: tracks, patterns, transitions, automation", "Mix & master: test render, measure, gain staging", "Review: an AI mix engineer checks the numbers (optional)"] as const).map((t, i) => (
                    <div key={i} className="stage"><div className="dot">{i + 1}</div><div><span>{t}</span></div></div>
                  ))}
                </div>
              </div>
            )}

            {run && (
              <div className="card">
                <h3><Icon name="layers" /> {running ? "Producing…" : run.error ? "Stopped" : "Done"}</h3>
                <div className="stage-list">
                  {run.stages.map((s) => (
                    <div key={s.id} className={`stage ${s.status}`}>
                      <div className="dot">{s.status === "done" ? <Icon name="check" size={15} /> : s.status === "error" ? <Icon name="alert" size={15} /> : <Icon name={STAGE_ICON[s.id] ?? "sparkles"} size={14} />}</div>
                      <div><b>{s.label}</b>{s.detail && <span>{s.detail}</span>}</div>
                    </div>
                  ))}
                </div>
                {run.notes.length > 0 && (
                  <ul className="small dim" style={{ margin: "4px 0 0", paddingLeft: 18, lineHeight: 1.6 }}>{run.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
                )}
              </div>
            )}

            {audioMode && !g.running && g.results.length > 0 && (
              <div className="result-card">
                <h2>Your audio</h2>
                <p className="dim" style={{ marginTop: 0 }}>{g.lastSummary}. Saved to your library (Sounds → Project Assets) with its tempo and key.</p>
                {g.results.slice(0, 6).map((r) => (
                  <div key={r.assetId} className="row wrap" style={{ padding: "6px 0", borderTop: "1px solid var(--line)" }}>
                    <span className="small" style={{ flex: 1, minWidth: 200 }}><b>{r.role === "song" ? "Full song" : r.role === "loop" ? "Loop" : `${r.role[0]!.toUpperCase()}${r.role.slice(1)} stem`}</b> <span className="faint">{r.bpm} BPM · {r.key}</span></span>
                    <button className="btn small" onClick={() => { const a = useStudio.getState().project.assets.find((x) => x.id === r.assetId); if (a) void previewAsset(a); }}><Icon name="play" size={13} /> Play</button>
                    <button className="btn small" onClick={stopPreview}><Icon name="stop" size={13} /></button>
                    <button className="btn small" onClick={() => { useStudio.getState().select({ assetId: r.assetId }); setTab("audio-editor"); }}><Icon name="wave" size={13} /> Chop it</button>
                    <button className="btn small" onClick={() => { placeOnSong(r.assetId); useStudio.getState().toast("Placed on the Song (Samples track)", "success"); }}><Icon name="song" size={13} /> Add to song</button>
                  </div>
                ))}
                {g.notes.length > 0 && <p className="small faint">{g.notes.slice(0, 3).join(" · ")}</p>}
              </div>
            )}

            {!audioMode && run && !run.error && !p.running && run.summary && (
              <div className="result-card">
                <h2>{run.spec?.title}</h2>
                <p className="dim" style={{ marginTop: 0 }}>{run.summary}</p>
                {run.spec?.notes && run.usedAI && <p className="small dim">{run.spec.notes}</p>}
                <div className="row wrap">
                  <button className="btn primary" onClick={play}><Icon name={playing ? "stop" : "play"} /> {playing ? "Stop" : "Play song"}</button>
                  <button className="btn" onClick={() => p.variation()}><Icon name="shuffle" /> New variation</button>
                  <button className="btn" onClick={() => setTab("playlist")}><Icon name="song" /> Open song</button>
                  <button className="btn" onClick={() => setTab("channel-rack")}><Icon name="pads" /> Edit drums</button>
                  <button className="btn" onClick={() => setExportOpen(true)}><Icon name="export" /> Export</button>
                </div>

                <h3 className="section">Change it</h3>
                <div className="row">
                  <input className="search-box" style={{ margin: 0, flex: 1 }} value={change} onChange={(e) => setChange(e.target.value)}
                    placeholder="e.g. “faster and darker”, “swap the melody to flute”, “another version”"
                    onKeyDown={(e) => { if (e.key === "Enter" && change.trim()) { void p.revise(change); setChange(""); } }} />
                  <button className="btn" disabled={!change.trim()} onClick={() => { void p.revise(change); setChange(""); }}><Icon name="wand" /> Apply</button>
                </div>
                <div className="idea-row">{REVISE_IDEAS.slice(0, level === "beginner" ? 5 : 8).map((r) => <button key={r} className="chip" onClick={() => p.revise(r)}>{r}</button>)}</div>
                {p.reviseLog.length > 0 && <p className="small faint">{p.reviseLog.slice(-3).join(" · ")}</p>}

                {run.critique && (
                  <>
                    <h3 className="section">Producer review {run.critique.verdict === "ship" ? <span className="pill ok">ready</span> : <span className="pill warn">suggestions</span>}</h3>
                    <p className="small dim">{run.critique.summary}</p>
                    {run.critique.issues.length > 0 && <ul className="small dim" style={{ paddingLeft: 18 }}>{run.critique.issues.map((i, k) => <li key={k}>{i}</li>)}</ul>}
                    {!!run.pendingFixes?.length && (
                      <button className="btn small" onClick={p.applyPendingFixes}><Icon name="check" size={13} /> Apply {run.pendingFixes.length} suggested fix{run.pendingFixes.length > 1 ? "es" : ""}</button>
                    )}
                  </>
                )}
                {run.metrics && (
                  <ShowAt min="intermediate">
                    <p className="small faint mono" style={{ marginBottom: 0 }}>
                      ≈{run.metrics.lufs} LUFS · peak {run.metrics.peakDb} dBFS · low {(run.metrics.low * 100).toFixed(0)}% · mid {(run.metrics.mid * 100).toFixed(0)}% · high {(run.metrics.high * 100).toFixed(0)}%
                    </p>
                  </ShowAt>
                )}
              </div>
            )}
          </div>
          <div style={{ gridColumn: "1 / -1" }}><OnDeviceAI /></div>
        </div>
      </div>
      {exportOpen && <ExportDialog onClose={() => setExportOpen(false)} />}
    </div>
  );
}
