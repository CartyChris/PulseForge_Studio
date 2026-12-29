/** The Instrument page's knobs: grouped, with readouts, double-click to reset, and an envelope to drag. */
import { useRef } from "react";
import type { ParamDesc } from "../engine/instruments";
import { midiToName } from "../../shared/time";

const GROUPS: [string, RegExp][] = [
  ["Envelope", /^(attack|decay|sustain|release|modDecay|modSustain|swell)$/],
  ["LFO", /^(lfo|vibrato|rotary|movement)/i],
  ["Filter", /^(cutoff|resonance|filter|envAmt|brightness|tone$|body)/i],
  ["Voice", /^(mono|glide|voices|polyphony|portamento|velocity|volume|gainDb|pan$|width|chorus|ensemble|reverb|delay|drive)/i],
];
const ORDER = ["Oscillator", "Filter", "Envelope", "LFO", "Voice"];
export const groupOf = (key: string): string => GROUPS.find(([, r]) => r.test(key))?.[0] ?? "Oscillator";

const isTime = (key: string) => /attack|decay|release|swell|glide|portamento/i.test(key);
/** wide ranges (Hz, seconds) move by ratio, so the low end is as easy to set as the high end */
const byRatio = (d: ParamDesc) => d.min > 0 && d.max / d.min >= 40;
const toPos = (d: ParamDesc, v: number) => (byRatio(d) ? Math.log(v / d.min) / Math.log(d.max / d.min) : (v - d.min) / (d.max - d.min));
const fromPos = (d: ParamDesc, x: number) => (byRatio(d) ? d.min * Math.pow(d.max / d.min, x) : d.min + x * (d.max - d.min));
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

export function readout(d: ParamDesc, v: number): string {
  if (d.key === "rootNote") return midiToName(v);
  if (isTime(d.key)) return v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`;
  if (/db$/i.test(d.key) || d.key === "volume") return `${v.toFixed(1)} dB`;
  if (/rate|speed/i.test(d.key)) return `${v.toFixed(2)} Hz`;
  if (d.max >= 800) return v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`;
  if (d.step && d.step >= 1) return String(Math.round(v));
  if (d.min === 0 && d.max === 1) return `${Math.round(v * 100)}%`;
  return v.toFixed(2);
}

interface Props { params: ParamDesc[]; values: Record<string, number>; onChange: (key: string, v: number) => void }

function Row({ d, v, onChange }: { d: ParamDesc; v: number; onChange: Props["onChange"] }) {
  if (d.choices) {
    return (
      <div className="knob-row">
        <label title={d.name}>{d.name}</label>
        <select className="sel" data-param={d.key} aria-label={d.name} value={Math.round(v)} onChange={(e) => onChange(d.key, Number(e.target.value))}>
          {d.choices.map((c, i) => <option key={c} value={d.min + i}>{c}</option>)}
        </select>
      </div>
    );
  }
  const ratio = byRatio(d);
  return (
    <div className="knob-row" title="Double-click to reset" onDoubleClick={() => onChange(d.key, d.default)}>
      <label>{d.name}</label>
      <input type="range" data-param={d.key} aria-label={d.name} aria-valuetext={readout(d, v)}
        min={ratio ? 0 : d.min} max={ratio ? 1 : d.max} step={ratio ? 0.002 : d.step ?? (d.max - d.min) / 200} value={ratio ? toPos(d, Math.max(d.min, v)) : v}
        onChange={(e) => onChange(d.key, ratio ? Number(fromPos(d, Number(e.target.value)).toPrecision(4)) : Number(e.target.value))} />
      <span className="val">{readout(d, v)}</span>
    </div>
  );
}

export function SoundControls({ params, values, onChange }: Props) {
  const of = (d: ParamDesc) => values[d.key] ?? d.default;
  return (
    <div className="snd-groups">
      {ORDER.map((g) => {
        const mine = params.filter((d) => groupOf(d.key) === g);
        if (!mine.length) return null;
        return (
          <section className="card snd-group" key={g} aria-label={g}>
            <h3>{g}</h3>
            {g === "Envelope" && <EnvelopeShape params={params} values={values} onChange={onChange} />}
            {mine.map((d) => <Row key={d.key} d={d} v={of(d)} onChange={onChange} />)}
          </section>
        );
      })}
    </div>
  );
}

const W = 280, H = 90, PAD = 10, SEG = 78, HOLD = 26;

/** Attack, decay, sustain and release as a line: drag its corners. The sliders below do the same from the keyboard. */
function EnvelopeShape({ params, values, onChange }: Props) {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<"attack" | "decay" | "release" | null>(null);
  const desc = (k: string) => params.find((d) => d.key === k);
  const [a, d, s, r] = ["attack", "decay", "sustain", "release"].map(desc);
  if (!a && !d && !r) return null;
  const x = (p: ParamDesc | undefined, none: number) => (p ? 4 + clamp01(toPos(p, Math.max(p.min, values[p.key] ?? p.default))) * SEG : none);
  const level = s ? clamp01(values.sustain ?? s.default) : d ? 0 : 1;
  const y = (v: number) => PAD + (1 - v) * (H - 2 * PAD);
  const xa = PAD + x(a, 4), xd = xa + x(d, 0), xs = xd + HOLD, xr = xs + x(r, 12);
  const move = (e: React.PointerEvent) => {
    const which = drag.current, box = svg.current?.getBoundingClientRect();
    if (!which || !box) return;
    const px = ((e.clientX - box.left) / box.width) * W, py = ((e.clientY - box.top) / box.height) * H;
    const p = which === "attack" ? a : which === "decay" ? d : r;
    const from = which === "attack" ? PAD : which === "decay" ? xa : xs;
    if (p) onChange(p.key, Number(fromPos(p, clamp01((px - from - 4) / SEG)).toPrecision(3)));
    if (which === "decay" && s) onChange("sustain", Number(clamp01(1 - (py - PAD) / (H - 2 * PAD)).toFixed(2)));
  };
  const handle = (which: "attack" | "decay" | "release", cx: number, cy: number) => (
    <g className="env-dot" data-dot={which} onPointerDown={(e) => { drag.current = which; e.currentTarget.setPointerCapture(e.pointerId); }}>
      <circle cx={cx} cy={cy} r={15} fill="transparent" /><circle cx={cx} cy={cy} r={5} />
    </g>
  );
  const line = `M${PAD},${y(0)} L${xa},${y(1)} Q${xa + (xd - xa) * 0.3},${y(level)} ${xd},${y(level)} L${xs},${y(level)} Q${xs + (xr - xs) * 0.3},${y(0)} ${xr},${y(0)}`;
  return (
    <svg ref={svg} className="env-shape" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Envelope shape: drag the dots"
      onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
      <path className="env-fill" d={`${line} Z`} /><path className="env-line" d={line} />
      {r && handle("release", xr, y(0))}
      {(d || s) && handle("decay", xd, y(level))}
      {a && handle("attack", xa, y(1))}
    </svg>
  );
}
