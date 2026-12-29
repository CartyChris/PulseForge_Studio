/** Volume shaper: pick a shape or draw one across the bar. */
import { useRef } from "react";
import type { EffectInstance } from "../../../shared/project";
import { useStudio } from "../../state/store";
import { ticksPerBar, ticksToSeconds } from "../../../shared/time";
import { CUSTOM_SHAPE, cycleTicks, shapeAt, shaperCurve, SHAPER_POINTS, SHAPER_RATES, SHAPES } from "../../engine/fx/shaper-math";
import { patchEffect } from "./edit";

const W = 480, H = 150, N = 480;

export function ShaperEditor({ channelId, fx, params }: { channelId: string; fx: EffectInstance; params: Record<string, number> }) {
  const bpm = useStudio((s) => s.project.bpm), sig = useStudio((s) => s.project.timeSignature);
  const svg = useRef<SVGSVGElement>(null);
  const last = useRef(-1);
  const shape = Math.round(params.shape ?? 0);
  const cycle = cycleTicks(params, ticksPerBar(sig));
  const curve = shaperCurve(params, ticksToSeconds(cycle, bpm), N);
  const point = (i: number) => (shape === CUSTOM_SHAPE ? params[`p${i + 1}`] ?? 1 : shapeAt(params, (i + 0.5) / SHAPER_POINTS));
  const set = (patch: Record<string, number>) => patchEffect(channelId, fx.id, (f) => ({ ...f, params: { ...f.params, ...patch } }));
  /** The first touch on a ready-made shape turns it into points you can edit. */
  const draw = (edits: Record<string, number>) => set(shape === CUSTOM_SHAPE ? edits
    : { ...Object.fromEntries(Array.from({ length: SHAPER_POINTS }, (_, i) => [`p${i + 1}`, Math.round(point(i) * 100) / 100])), shape: CUSTOM_SHAPE, rate: Math.max(0, SHAPER_RATES.findIndex((r) => r.ticks === cycle || (r.ticks < 0 && -r.ticks * ticksPerBar(sig) === cycle))), ...edits });
  const paint = (e: React.PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const i = Math.min(SHAPER_POINTS - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * SHAPER_POINTS)));
    const v = Math.round(Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height)) * 50) / 50;
    const edits: Record<string, number> = {};
    const from = last.current < 0 ? i : last.current; // a fast stroke skips columns: fill the ones in between
    for (let k = Math.min(from, i); k <= Math.max(from, i); k++) edits[`p${k + 1}`] = v;
    last.current = i;
    draw(edits);
  };
  const col = W / SHAPER_POINTS;
  return (
    <div className="shaper">
      <div className="chip-row" role="group" aria-label="Shape">
        {SHAPES.map((s, i) => <button key={s} className={`chip ${i === shape ? "on" : ""}`} aria-pressed={i === shape} onClick={() => (i === CUSTOM_SHAPE && shape !== i ? draw({}) : set({ shape: i, rate: 0 }))}>{s}</button>)}
      </div>
      <svg ref={svg} className="shaper-graph" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="group" aria-label="Volume over one cycle: draw on it"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); last.current = -1; paint(e); }}
        onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) paint(e); }}
        onPointerUp={() => { last.current = -1; }} onPointerCancel={() => { last.current = -1; }}>
        {Array.from({ length: SHAPER_POINTS }, (_, i) => (
          <g key={i}>
            <line x1={i * col} x2={i * col} y1={0} y2={H} className={`eq-grid ${i % 4 ? "" : "zero"}`} />
            <rect x={i * col + 1} width={col - 2} y={H - point(i) * H} height={Math.max(2, point(i) * H)} className="shaper-bar" tabIndex={0} role="slider"
              aria-label={`Point ${i + 1}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(point(i) * 100)}
              onKeyDown={(e) => {
                const by = e.key === "ArrowUp" ? 0.1 : e.key === "ArrowDown" ? -0.1 : 0;
                if (!by) return;
                e.preventDefault(); e.stopPropagation();
                draw({ [`p${i + 1}`]: Math.round(Math.min(1, Math.max(0, point(i) + by)) * 100) / 100 });
              }} />
          </g>
        ))}
        <path className="eq-line" vectorEffect="non-scaling-stroke" d={Array.from(curve, (v, i) => `${i ? "L" : "M"}${((i / (N - 1)) * W).toFixed(1)} ${(H - v * (H - 4) - 2).toFixed(1)}`).join("")} />
      </svg>
      <div className="eq-row">
        <label className="eq-num"><span>Length</span>
          <select className="sel" aria-label="Cycle length" value={Math.round(params.rate ?? 0)} onChange={(e) => set({ rate: Number(e.target.value) })}>
            {SHAPER_RATES.map((r, i) => <option key={r.label} value={i}>{r.label}</option>)}
          </select></label>
        {shape === CUSTOM_SHAPE && <button className={`btn small ${params.join ? "primary" : ""}`} aria-pressed={!!params.join} onClick={() => set({ join: params.join ? 0 : 1 })}>{params.join ? "Joined line" : "Steps"}</button>}
      </div>
    </div>
  );
}
