/** EQ 8: the curve itself is the control. Drag a point for frequency and gain, wheel or pinch for Q, double-click to add or reset. */
import { useEffect, useRef, useState } from "react";
import type { EffectInstance } from "../../../shared/project";
import { engine } from "../../engine/engine";
import { bandDb, EQ_BANDS, EQ_DEFAULTS, EQ_SLOPES, EQ_TYPES, eqBand, eqBands, eqDb, hasGain, hasQ, isCut, type EqBand } from "../../engine/fx/eq-math";
import { patchEffect } from "./edit";
import { hzText, noteOf } from "./text";
import { NumField } from "./NumField";

const LO = 20, HI = 20000, SPAN = 24;
const COLORS = ["#8a93a6", "#ff6a3d", "#ffc94d", "#4fe39a", "#3ec6ff", "#8b6cff", "#ff6fcf", "#8a93a6"];
const xOf = (hz: number, w: number) => (Math.log(hz / LO) / Math.log(HI / LO)) * w;
const hzAt = (x: number, w: number) => LO * (HI / LO) ** Math.min(1, Math.max(0, x / w));
const yOf = (db: number, h: number) => h / 2 - (Math.min(SPAN, Math.max(-SPAN, db)) / SPAN) * (h / 2 - 8);
const dbAt = (y: number, h: number) => Math.min(SPAN, Math.max(-SPAN, ((h / 2 - y) / (h / 2 - 8)) * SPAN));
const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

/** The strip's own spectrum, before (outline) and after (filled) this EQ, drawn outside React. */
function Spectra({ channelId, effectId, w, h }: { channelId: string; effectId: string; w: number; h: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!, g = canvas.getContext("2d")!, dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    const css = getComputedStyle(canvas), cyan = css.getPropertyValue("--cyan").trim() || "#3ec6ff", dim = css.getPropertyValue("--dim").trim() || "#a0a7bc";
    let raf = 0;
    const data = new Uint8Array(2048);
    const draw = () => {
      raf = requestAnimationFrame(draw);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const taps = engine.effectSlot(channelId, effectId)?.taps(); // looked up each frame: the graph may have been rebuilt
      if (!taps) return;
      for (const [an, fill] of [[taps.post, true], [taps.pre, false]] as const) {
        an.getByteFrequencyData(data);
        g.beginPath();
        g.moveTo(0, h);
        for (let x = 0; x <= w; x += 2) {
          // the loudest bin this pixel covers, so narrow peaks at the top don't vanish
          const bin = taps.sampleRate / an.fftSize, a = hzAt(x, w) / bin, b = hzAt(x + 2, w) / bin;
          let v = 0;
          if (b - a < 1) { const i = Math.floor(a); v = (data[i] ?? 0) + ((data[i + 1] ?? 0) - (data[i] ?? 0)) * (a - i); }
          else for (let i = Math.floor(a); i <= b && i < data.length; i++) v = Math.max(v, data[i]!);
          g.lineTo(x, h - (v / 255) * h * 0.92);
        }
        g.lineTo(w, h);
        if (fill) { g.globalAlpha = 0.22; g.fillStyle = cyan; g.fill(); } else { g.globalAlpha = 0.5; g.strokeStyle = dim; g.lineWidth = 1; g.stroke(); }
        g.globalAlpha = 1;
      }
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [channelId, effectId, w, h]);
  return <canvas ref={ref} className="eq-spectrum" style={{ width: w, height: h }} aria-hidden="true" />;
}

export function EqEditor({ channelId, fx }: { channelId: string; fx: EffectInstance }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  const [sel, setSel] = useState(3);
  const h = w < 480 ? 210 : 280;
  useEffect(() => {
    const el = box.current!;
    const fit = () => setW(Math.max(200, Math.floor(el.clientWidth)));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const bands = eqBands(fx.params);
  const setBand = (i: number, patch: Partial<EqBand>) => patchEffect(channelId, fx.id, (f) => {
    const params = { ...f.params };
    for (const [k, v] of Object.entries(patch)) params[`b${i + 1}${k}`] = typeof v === "boolean" ? (v ? 1 : 0) : (v as number);
    return { ...f, params };
  });
  const setType = (i: number, type: number) => setBand(i, { type, on: true, ...(isCut(type) && !isCut(bands[i]!.type) ? { q: 0.71, gain: 0 } : {}) });
  const reset = (i: number) => {
    const b = bands[i]!, touched = b.gain !== 0 || b.q !== EQ_DEFAULTS[i]!.q;
    if (hasGain(b.type) && touched) setBand(i, { gain: 0, q: EQ_DEFAULTS[i]!.q });
    else setBand(i, { on: !b.on });
  };
  /** Double-click on the background: put an unused band there. */
  const add = (hz: number, db: number) => {
    const free = bands.findIndex((b, i) => i > 0 && i < EQ_BANDS - 1 && (!b.on || (b.type === 0 && b.gain === 0)));
    if (free < 0) return;
    setBand(free, { on: true, type: 0, freq: round(hz), gain: round(db), q: 1 });
    setSel(free);
  };

  // pointers: one drags the point it landed on, a second one pinches its Q
  const live = useRef({ drag: -1, pts: new Map<number, { x: number; y: number }>(), pinch: 0, q: 1, dx: 0, dy: 0 });
  const place = (e: { clientX: number; clientY: number }) => { const r = box.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const spot = (i: number) => { const b = bands[i]!; return { x: xOf(b.freq, w), y: yOf(hasGain(b.type) ? b.gain : 0, h) }; };
  const spread = () => { const [a, b] = [...live.current.pts.values()]; return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0; };
  const down = (e: React.PointerEvent) => {
    const at = place(e), s = live.current;
    s.pts.set(e.pointerId, at);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (s.pts.size === 2) { s.pinch = spread(); s.q = bands[s.drag >= 0 ? s.drag : sel]!.q; if (s.drag < 0) s.drag = sel; return; }
    const reach = e.pointerType === "touch" ? 26 : 14;
    let best = -1, near = reach;
    bands.forEach((_, i) => { const p = spot(i), d = Math.hypot(p.x - at.x, p.y - at.y); if (d < near) { near = d; best = i; } });
    s.drag = best;
    if (best >= 0) { const p = spot(best); s.dx = p.x - at.x; s.dy = p.y - at.y; setSel(best); (box.current!.querySelector(`[data-band="${best}"]`) as SVGElement | null)?.focus({ preventScroll: true }); }
  };
  const move = (e: React.PointerEvent) => {
    const s = live.current;
    if (!s.pts.has(e.pointerId)) return;
    const at = place(e);
    s.pts.set(e.pointerId, at);
    if (s.drag < 0) return;
    if (s.pts.size >= 2) { if (hasQ(bands[s.drag]!.type) && s.pinch > 4) setBand(s.drag, { q: round(Math.min(18, Math.max(0.1, (s.q * s.pinch) / Math.max(4, spread()))), 2) }); return; }
    const freq = round(hzAt(at.x + s.dx, w)), gain = round(dbAt(at.y + s.dy, h));
    setBand(s.drag, { on: true, freq, ...(hasGain(bands[s.drag]!.type) ? { gain: Math.abs(gain) < 0.25 ? 0 : gain } : {}) });
  };
  const up = (e: React.PointerEvent) => { const s = live.current; s.pts.delete(e.pointerId); if (!s.pts.size) s.drag = -1; else { s.drag = -1; } };

  const nudgeQ = (i: number, factor: number) => { const b = eqBand(fx.params, i); if (hasQ(b.type)) setBand(i, { q: round(Math.min(18, Math.max(0.1, b.q * factor)), 2) }); };
  const wheel = useRef<(e: WheelEvent) => void>(() => {});
  wheel.current = (e) => { e.preventDefault(); nudgeQ(sel, 1.0015 ** -e.deltaY); };
  useEffect(() => { // React's wheel listeners are passive: this one has to stop the dialog from scrolling
    const el = box.current!, on = (e: WheelEvent) => wheel.current(e);
    el.addEventListener("wheel", on, { passive: false });
    return () => el.removeEventListener("wheel", on);
  }, []);

  const key = (e: React.KeyboardEvent, i: number) => {
    const b = bands[i]!, fine = e.shiftKey, by = 2 ** ((fine ? 1 : 4) / 48);
    if (e.key === "ArrowRight") setBand(i, { on: true, freq: round(Math.min(HI, b.freq * by)) });
    else if (e.key === "ArrowLeft") setBand(i, { on: true, freq: round(Math.max(LO, b.freq / by)) });
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") { if (hasGain(b.type)) setBand(i, { on: true, gain: round(Math.min(SPAN, Math.max(-SPAN, b.gain + (e.key === "ArrowUp" ? 1 : -1) * (fine ? 0.1 : 0.5)))) }); }
    else if (e.key === "PageUp" || e.key === "]") nudgeQ(i, 1.1);
    else if (e.key === "PageDown" || e.key === "[") nudgeQ(i, 1 / 1.1);
    else if (e.key === "Delete" || e.key === "Backspace" || e.key === "Enter") reset(i);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const points = Math.max(80, Math.round(w / 3));
  const path = (f: (hz: number) => number) => Array.from({ length: points + 1 }, (_, i) => { const x = (i / points) * w; return `${i ? "L" : "M"}${x.toFixed(1)} ${yOf(f(hzAt(x, w)), h).toFixed(1)}`; }).join("");
  const b = bands[sel]!;
  const all = path((hz) => eqDb(fx.params, hz));
  return (
    <div className="eq8">
      <div className="eq-graph" ref={box} style={{ height: h }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        onDoubleClick={(e) => {
          const at = place(e);
          const hit = bands.findIndex((_, i) => { const p = spot(i); return Math.hypot(p.x - at.x, p.y - at.y) < 16; });
          if (hit >= 0) reset(hit); else add(hzAt(at.x, w), dbAt(at.y, h));
        }}>
        <Spectra channelId={channelId} effectId={fx.id} w={w} h={h} />
        <svg width={w} height={h} role="group" aria-label="EQ curve">
          {[50, 100, 200, 500, 1000, 2000, 5000, 10000].map((f) => (
            <g key={f}><line x1={xOf(f, w)} x2={xOf(f, w)} y1={0} y2={h} className="eq-grid" />
              {(w > 480 || [100, 1000, 10000].includes(f)) && <text x={xOf(f, w) + 3} y={h - 5} className="eq-tick">{f >= 1000 ? `${f / 1000}k` : f}</text>}</g>
          ))}
          {[-12, 0, 12].map((d) => <g key={d}><line x1={0} x2={w} y1={yOf(d, h)} y2={yOf(d, h)} className={`eq-grid ${d ? "" : "zero"}`} /><text x={4} y={yOf(d, h) - 3} className="eq-tick">{d > 0 ? `+${d}` : d}</text></g>)}
          {b.on && <path d={`${path((hz) => bandDb(b, hz))}L${w} ${yOf(0, h)}L0 ${yOf(0, h)}Z`} fill={COLORS[sel]} opacity={0.16} />}
          <path d={all} className="eq-line" />
          {bands.map((band, i) => {
            const p = spot(i);
            return (
              <g key={i} data-band={i} tabIndex={0} role="slider" className={`eq-point ${band.on ? "" : "off"} ${i === sel ? "sel" : ""}`} transform={`translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`}
                aria-label={`Band ${i + 1}, ${EQ_TYPES[band.type]}`} aria-valuemin={-SPAN} aria-valuemax={SPAN} aria-valuenow={hasGain(band.type) ? band.gain : 0}
                aria-valuetext={`${band.on ? "" : "off, "}${hzText(band.freq)} hertz${hasGain(band.type) ? `, ${band.gain} dB` : ""}`}
                onFocus={() => setSel(i)} onKeyDown={(e) => key(e, i)}>
                <circle r={18} fill="transparent" />
                <circle r={9} fill={COLORS[i]} className="dot" />
                <text textAnchor="middle" dy={3.5}>{i + 1}</text>
              </g>
            );
          })}
        </svg>
      </div>
      <div className="eq-bands" role="group" aria-label="Bands">
        {bands.map((band, i) => (
          <button key={i} className={`eq-band ${i === sel ? "sel" : ""} ${band.on ? "" : "off"}`} style={{ "--band": COLORS[i] } as React.CSSProperties} aria-pressed={i === sel}
            aria-label={`Select band ${i + 1}`} title={`Band ${i + 1}: ${EQ_TYPES[band.type]}, ${hzText(band.freq)} Hz${band.on ? "" : " (off)"}`} onClick={() => setSel(i)}>{i + 1}</button>
        ))}
      </div>
      <div className="eq-row">
        <button className={`btn small ${b.on ? "primary" : ""}`} aria-pressed={b.on} onClick={() => setBand(sel, { on: !b.on })}>{b.on ? "Band on" : "Band off"}</button>
        <select className="sel" aria-label="Band shape" value={b.type} onChange={(e) => setType(sel, Number(e.target.value))}>{EQ_TYPES.map((t, i) => <option key={t} value={i}>{t}</option>)}</select>
        {isCut(b.type) && <select className="sel" aria-label="Cut slope" value={EQ_SLOPES.reduce((a, s) => (Math.abs(s - b.slope) < Math.abs(a - b.slope) ? s : a))} onChange={(e) => setBand(sel, { slope: Number(e.target.value) })}>{EQ_SLOPES.map((s) => <option key={s} value={s}>{s} dB/oct</option>)}</select>}
        <label className="eq-num"><span>Freq</span><NumField label="Band frequency (Hz)" value={b.freq} min={LO} max={HI} step={b.freq * 0.02} show={(v) => `${hzText(v)} Hz`} onChange={(freq) => setBand(sel, { freq, on: true })} /><i>{noteOf(b.freq)}</i></label>
        {hasGain(b.type) && <label className="eq-num"><span>Gain</span><NumField label="Band gain (dB)" value={b.gain} min={-SPAN} max={SPAN} step={0.5} show={(v) => `${v > 0 ? "+" : ""}${v.toFixed(1)} dB`} onChange={(gain) => setBand(sel, { gain, on: true })} /></label>}
        {hasQ(b.type) && <label className="eq-num"><span>Q</span><NumField label="Band Q" value={b.q} min={0.1} max={18} step={0.1} show={(v) => v.toFixed(2)} onChange={(q) => setBand(sel, { q, on: true })} /></label>}
      </div>
      <p className="dim small eq-help">Drag a point. Scroll or pinch for Q. Double-click empty space to add a band, or a point to flatten it.</p>
    </div>
  );
}
