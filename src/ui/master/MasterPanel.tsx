/** The Mix page's Master panel: loudness, tone, width, reference track, listening checks and the mix check. */
import { useCallback, useEffect, useRef, useState } from "react";
import { loudnessTarget } from "../../ai/producer-agent";
import { masterMeter } from "../../engine/master-meter";
import { loudnessAdvice, TARGETS, TONE_RANGE, type TargetId } from "../../engine/mix-check";
import { SPEAKERS, useMonitor, type Speaker } from "../../engine/monitor";
import { useReference } from "../../engine/reference";
import { bandLevels, BAND_COUNT } from "../../engine/spectrum";
import { useStudio } from "../../state/store";
import type { GenreId } from "../../../shared/producer";
import { Icon } from "../shell/Icons";
import { atLeast, useLevel } from "../shell/Level";
import { drawHistory, drawScope, readPower, SpectrumView, useDrawLoop } from "./draw";
import { MixCheck } from "./MixCheck";
import { targetLufs, useMasterPrefs } from "./prefs";
import { ReferencePanel } from "./ReferencePanel";

const n1 = (v: number | undefined) => (v !== undefined && Number.isFinite(v) ? v.toFixed(1) : "–");
const TONES = [["low", "Low", 0, 150], ["mid", "Mid", 150, 5000], ["high", "High", 5000, 20000]] as const;
type Tone = (typeof TONES)[number][0];
const range = (k: Tone): readonly [number, number] => (k === "mid" ? [1 - TONE_RANGE.low[1] - TONE_RANGE.high[0], 1 - TONE_RANGE.low[0]] : TONE_RANGE[k]);

export function monoVerdict(correlation: number): string {
  return correlation < -0.05 ? "Not mono-safe: parts will vanish on a phone" : correlation < 0.3 ? "Very wide, check it in mono" : "Mono-safe";
}

/** the newest reading, at an unhurried pace: for sentences, not for meters */
function useSlowReading() {
  const [now, setNow] = useState(masterMeter.now);
  useEffect(() => { const t = setInterval(() => setNow(masterMeter.now), 500); return () => clearInterval(t); }, []);
  return now;
}

/** Beginners get the one thing worth knowing. */
export function LoudnessLine() {
  const now = useSlowReading(), l = now && now.blocks >= 20 ? now.integrated : -Infinity;
  const text = !Number.isFinite(l) ? "press play and I'll measure it" : l > -9 ? "very loud. Streaming will turn it down, so there is no need to go further" : l >= -16 ? "good for streaming" : l >= -20 ? "a little quiet for streaming. Auto-mix can lift it" : "too quiet for streaming. Press Auto-mix";
  return <p className="small dim loud-line" aria-live="polite">Loudness: {text}</p>;
}

/** folded away, the bar still says how loud the song is */
function Folded() {
  const now = useSlowReading();
  return <span className="mono small">{now && Number.isFinite(now.integrated) ? `${now.integrated.toFixed(1)} LUFS · peak ${now.truePeakDb.toFixed(1)} dB` : ""}</span>;
}

function Meters() {
  const root = useRef<HTMLDivElement>(null), history = useRef<HTMLCanvasElement>(null), scope = useRef<HTMLCanvasElement>(null), spectrum = useRef<HTMLCanvasElement>(null);
  const work = useRef<{ view: SpectrumView; db: Float32Array<ArrayBuffer>; power: Float32Array; bands: Float32Array; l: Float32Array<ArrayBuffer>; r: Float32Array<ArrayBuffer>; tone: Record<Tone, number>; shown: Map<string, string>; since: number } | null>(null);
  const prefs = useMasterPrefs(), target = targetLufs(prefs);
  const genre = useStudio((s) => (s.project.ui as { production?: { genre?: GenreId } }).production?.genre) ?? "trap";
  const advice = loudnessAdvice(useSlowReading()?.integrated ?? -Infinity, prefs.target, target);

  const draw = useCallback((dt: number, calm: boolean) => {
    const w = (work.current ??= { view: new SpectrumView(), db: new Float32Array(4096), power: new Float32Array(4096), bands: new Float32Array(BAND_COUNT), l: new Float32Array(2048), r: new Float32Array(2048), tone: { low: 0, mid: 0, high: 0 }, shown: new Map(), since: 1 });
    const now = masterMeter.now, taps = masterMeter.analysers(), look = useReference.getState().look;
    drawHistory(history.current!, masterMeter.history, targetLufs(useMasterPrefs.getState()), look?.loudness.integrated ?? null);
    if (taps) {
      readPower(taps, w.db, w.power);
      const bin = taps.rate / 8192;
      bandLevels(w.power, bin, w.bands);
      taps.left.getFloatTimeDomainData(w.l); taps.right.getFloatTimeDomainData(w.r);
      drawScope(scope.current!, w.l, w.r, calm);
      if (now?.measuring) {
        const sums = TONES.map(([, , from, to]) => { let s = 0; for (let k = Math.max(1, Math.ceil(from / bin)); k < Math.min(4096, to / bin); k++) s += w.power[k]!; return s; }), all = sums[0]! + sums[1]! + sums[2]!;
        if (all > 1e-10) TONES.forEach(([k], i) => { const share = sums[i]! / all; w.tone[k] = w.tone.low + w.tone.mid + w.tone.high === 0 || w.tone[k] < 0 ? share : w.tone[k] + (share - w.tone[k]) * Math.min(1, dt / 1.5); });
      }
      w.view.draw(spectrum.current!, w.bands, look?.bands ?? null, dt, !!now?.measuring);
    }
    // numbers a few times a second: faster can't be read
    if ((w.since += dt) < 0.12) return;
    w.since = 0;
    const put = (key: string, text: string, style?: [string, string]) => {
      if (w.shown.get(key) === text) return;
      w.shown.set(key, text);
      const el = root.current!.querySelector<HTMLElement>(`[data-v="${key}"]`)!;
      if (style) el.style.setProperty(style[0], text); else el.textContent = text;
    };
    put("short", n1(now?.shortTerm)); put("whole", n1(now?.integrated)); put("moment", n1(now?.momentary));
    put("tp", n1(now?.truePeakDb)); put("lra", now && now.blocks >= 40 ? now.range.toFixed(1) : "–"); put("crest", now?.crestDb ? now.crestDb.toFixed(1) : "–");
    for (const i of [0, 1]) for (const kind of ["peak", "rms"] as const) {
      const v = now?.measuring ? now[kind][i]! : 0;
      put(`${kind}${i}`, `${v > 0 ? Math.max(0, Math.min(100, ((20 * Math.log10(v) + 48) / 48) * 100)).toFixed(0) : 0}%`, ["width", ""]);
    }
    const c = now?.blocks ? now.correlation : null;
    put("needle", `${c === null ? 50 : ((c + 1) * 50).toFixed(0)}%`, ["left", ""]);
    put("mono", c === null ? "Mono-safe?" : `${monoVerdict(c)} (${c > 0 ? "+" : ""}${c.toFixed(1)})`);
    for (const [k] of TONES) {
      put(`tone-${k}`, `${(w.tone[k] * 100).toFixed(0)}%`, ["left", ""]);
      const [lo, hi] = range(k), v = w.tone[k];
      put(`say-${k}`, w.tone.mid + w.tone.low + w.tone.high === 0 ? "" : v < lo ? "a bit little" : v > hi ? "a bit much" : "fine");
    }
  }, []);
  useDrawLoop(root, draw);

  const stat = (key: string, label: string, title: string) => <span className="mp-stat" title={title}><b className="mono" data-v={key}>–</b><span>{label}</span></span>;
  return (
    <div className="mp-meters" ref={root}>
      <section className="mp-box" aria-label="Loudness">
        <div className="mp-numbers">
          <span className="mp-big" title="Loudness of the last 3 seconds"><b className="mono" data-v="short">–</b><span>LUFS now</span></span>
          <span className="mp-big" title="Loudness of everything since you pressed play from the start. This is the number streaming services go by"><b className="mono" data-v="whole">–</b><span>LUFS whole song</span></span>
          <div className="mp-stats">
            {stat("moment", "moment", "Loudness of the last 0.4 seconds")}
            {stat("tp", "true peak", "The highest point between samples too. Keep it under -1 dB, or MP3s can crackle")}
            {stat("lra", "range", "How far quiet and loud parts lie apart, in LU")}
            {stat("crest", "punch", "Peak over average (crest factor), dB. Under 8 is squashed, over 14 is very open")}
          </div>
        </div>
        <div className="mp-lr" title="Left and right: average, with the peak behind it" aria-hidden="true">{[0, 1].map((i) => <div key={i}><i className="pk" data-v={`peak${i}`} /><i data-v={`rms${i}`} /></div>)}</div>
        <canvas ref={history} className="mp-history" role="img" aria-label="Loudness over the last 60 seconds" />
        <div className="row mp-wrap">
          <select className="sel" aria-label="Loudness target" value={prefs.target} onChange={(e) => prefs.set({ target: e.target.value as TargetId })}>
            {(Object.keys(TARGETS) as (keyof typeof TARGETS)[]).map((id) => <option key={id} value={id}>{TARGETS[id].name} {TARGETS[id].lufs}</option>)}
            <option value="custom">Custom…</option>
          </select>
          {prefs.target === "custom" && <input className="num-input" type="number" min={-30} max={-4} step={0.5} defaultValue={prefs.custom} aria-label="Custom target in LUFS" onChange={(e) => { const v = Number(e.target.value); if (v >= -30 && v <= -4) prefs.set({ custom: v }); }} />}
          <button className="mini-btn" onClick={() => { masterMeter.reset(); work.current?.view.reset(); }} title="Forget what was measured and start over from here">Start over</button>
        </div>
        <p className={`small ${advice.good ? "mp-good" : "dim"}`} data-advice aria-live="polite">{masterMeter.available ? `${advice.text}.` : "Live loudness needs a newer browser. The mix check still works."}</p>
      </section>

      <section className="mp-box" aria-label="Tone">
        <canvas ref={spectrum} className="mp-spectrum" role="img" aria-label="Spectrum with peak hold" />
        <div className="mp-tones" title={`The marked zone is where Auto-mix leaves the tone alone. For ${genre} it aims at ${loudnessTarget({ genre })} LUFS`}>
          {TONES.map(([k, label]) => {
            const [lo, hi] = range(k);
            return <div key={k}><span className="small">{label} <span className="dim" data-v={`say-${k}`} /></span><div className="mp-tone"><i style={{ left: `${lo * 100}%`, width: `${(hi - lo) * 100}%` }} /><b data-v={`tone-${k}`} /></div></div>;
          })}
        </div>
      </section>

      <section className="mp-box mp-width" aria-label="Stereo width">
        <canvas ref={scope} className="mp-scope" role="img" aria-label="Stereo field: a vertical line is mono, wide sounds spread sideways" />
        <div className="mp-corr" title="How alike left and right are: right is the same, left is opposite"><b data-v="needle" /></div>
        <p className="small dim" data-v="mono">Mono-safe?</p>
      </section>
    </div>
  );
}

function Checks() {
  const m = useMonitor();
  const toggle = (on: boolean, label: string, title: string, click: () => void) => <button key={label} className={`chip ${on ? "on" : ""}`} aria-pressed={on} title={title} onClick={click}>{label}</button>;
  return (
    <section className="mp-box mp-checks" aria-label="Listening checks">
      <div className="mp-head"><b>Listen through</b></div>
      <div className="row mp-wrap">
        {toggle(m.listen === "mono", "Mono", "Both sides added together, like many phones and clubs", () => m.set({ listen: m.listen === "mono" ? "stereo" : "mono" }))}
        {toggle(m.listen === "side", "Sides only", "Only what differs between left and right: what mono listeners miss", () => m.set({ listen: m.listen === "side" ? "stereo" : "side" }))}
        {(Object.keys(SPEAKERS) as Speaker[]).map((s) => toggle(m.speaker === s, SPEAKERS[s].name[0]!.toUpperCase() + SPEAKERS[s].name.slice(1), SPEAKERS[s].hint, () => m.set({ speaker: m.speaker === s ? null : s })))}
        {toggle(m.dim, "Dim", "20 dB quieter: talk over it, or check the balance at low volume", () => m.set({ dim: !m.dim }))}
      </div>
      <p className="small dim">Only changes what you hear. Exports always use the plain mix.</p>
    </section>
  );
}

export function MasterPanel() {
  const { open, set } = useMasterPrefs();
  if (!atLeast(useLevel(), "intermediate")) return <LoudnessLine />;
  return (
    <div className="card mp">
      <button className="mp-toggle" aria-expanded={open} onClick={() => set({ open: !open })}>
        <Icon name={open ? "chevronDown" : "chevron"} size={14} /><b>Master</b><span className="small dim">loudness, tone, width, reference, mix check</span><div className="spacer" />{!open && <Folded />}
      </button>
      {open && <><Meters /><div className="mp-tools"><MixCheck /><ReferencePanel /><Checks /></div></>}
    </div>
  );
}
