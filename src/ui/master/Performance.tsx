/** How the audio engine is coping (top bar, Expert), and the setting that helps when it isn't. */
import { useEffect, useState } from "react";
import { engine } from "../../engine/engine";
import { buildEventList, type EventList } from "../../engine/events";
import { LATENCIES, readLatency, setLatency, type Latency } from "../../engine/latency";
import { masterMeter } from "../../engine/master-meter";
import { useStudio } from "../../state/store";
import type { Project } from "../../../shared/project";

let events: { project: Project; key: string; list: EventList } | null = null;
/** notes, hits and clips sounding at this moment */
export function voicesNow(): number {
  if (!engine.playing) return 0;
  const { project } = useStudio.getState(), pattern = engine.playMode === "pattern" ? engine.activePatternId ?? project.patterns[0]?.id : undefined;
  if (events?.project !== project || events.key !== (pattern ?? "")) events = { project, key: pattern ?? "", list: buildEventList(project, pattern ? { patternId: pattern } : undefined) };
  const at = engine.positionTicks, second = (project.bpm / 60) * 96;
  let n = 0;
  for (const e of events.list.notes) if (e.tick <= at && at < e.tick + e.durTicks) n++;
  for (const e of events.list.drums) if (e.tick <= at && at < e.tick + second / 4) n++;
  for (const e of events.list.audio) if (e.tick <= at && at < e.tick + e.durSec * second) n++;
  return n;
}

export function EngineInfo() {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 500); return () => clearInterval(t); }, []);
  const s = engine.status();
  if (!s.running) return <span className="mono engine-info">engine idle</span>;
  const { load, dropouts } = masterMeter, voices = voicesNow(), busy = load !== null && load > 0.85;
  return (
    <button className={`mono engine-info perf ${busy || dropouts ? "hot" : ""}`} aria-label="Audio performance: open playback settings"
      onClick={() => window.dispatchEvent(new CustomEvent("pf-settings", { detail: "workspace" }))}
      title={[
        load === null ? "Audio load: this browser doesn't say" : `Audio load: about ${Math.round(load * 100)}% of the time there is`,
        `Dropouts since you opened the studio: ${dropouts}`,
        `Sounding right now: ${voices} notes, hits and clips`,
        `${(s.sampleRate / 1000).toFixed(1)} kHz, ${s.outputLatencyMs} ms to your ears`,
        "Crackling? Click for the playback setting that gives audio more time.",
      ].join("\n")}>
      {load === null ? `${(s.sampleRate / 1000).toFixed(1)}k · ${s.outputLatencyMs}ms` : `${Math.round(load * 100)}% · ${voices}♪`}{dropouts ? ` · ${dropouts} drop${dropouts === 1 ? "" : "s"}` : ""}
    </button>
  );
}

export function LatencySetting() {
  const [now, setNow] = useState(readLatency);
  const pick = (v: Latency) => { setLatency(v); setNow(v); };
  return (
    <div className="set-row" style={{ cursor: "default", flexWrap: "wrap" }}>
      <span className="set-text"><b>Time for audio to prepare</b><span>{LATENCIES[now].hint} Takes full effect the next time you open the studio.</span></span>
      <span className="seg" role="radiogroup" aria-label="Time for audio to prepare">
        {(Object.keys(LATENCIES) as Latency[]).map((v) => <button key={v} type="button" role="radio" aria-checked={now === v} className={now === v ? "on" : ""} onClick={() => pick(v)}>{LATENCIES[v].name}</button>)}
      </span>
    </div>
  );
}
