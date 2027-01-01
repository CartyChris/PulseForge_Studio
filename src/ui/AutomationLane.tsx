/** Draw an automation clip in place: click adds a point, drag moves it, drag the line bends it, double-click removes. */
import { useRef, useState } from "react";
import { useStudio, pickFields } from "../state/store";
import type { Clip } from "../../shared/project";
import { automationValueAt, withPoint, type CurvePoint } from "../../shared/automation";
import { automationReadout } from "../state/automation-targets";
import { clamp } from "../../shared/time";

type Grab = { kind: "point"; points: CurvePoint[]; index: number; x?: number; y?: number } | { kind: "bend"; points: CurvePoint[]; index: number; y: number };

export function AutomationLane({ clip, width, height, color, snapTo }: { clip: Clip; width: number; height: number; color: string; snapTo: (tick: number) => number }) {
  const { project, update, select } = useStudio(pickFields("project", "update", "select"));
  const svg = useRef<SVGSVGElement>(null);
  const grab = useRef<Grab | null>(null);
  const lastTap = useRef({ index: -1, at: 0 }); // pointer events carry no click count
  const [readout, setReadout] = useState<{ x: number; y: number; text: string } | null>(null);
  const pts = clip.automationPoints;
  const x = (tick: number) => ((tick - clip.offsetTicks) / clip.lengthTicks) * width;
  const y = (v: number) => 4 + (1 - v) * (height - 8);
  const commit = (automationPoints: CurvePoint[]) => update((p) => ({ ...p, clips: p.clips.map((c) => (c.id === clip.id ? { ...c, automationPoints } : c)) }));

  const at = (e: React.PointerEvent) => {
    const r = svg.current!.getBoundingClientRect(); // measured, so it stays right at any UI zoom
    return {
      tick: clip.offsetTicks + clamp((e.clientX - r.left) / r.width, 0, 1) * clip.lengthTicks,
      value: clamp(1 - ((e.clientY - r.top) / r.height * height - 4) / (height - 8), 0, 1),
      px: r.width / clip.lengthTicks,
    };
  };
  const show = (tick: number, value: number) => setReadout({ x: x(tick), y: y(value), text: automationReadout(project, clip.automationTarget!, value) });

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    select({ clipIds: [clip.id], trackId: clip.trackId });
    const { tick, value, px } = at(e);
    const reach = (e.pointerType === "touch" ? 18 : 9) / px;
    const near = pts.reduce((best, p, i) => (Math.abs(p.tick - tick) < Math.abs((pts[best]?.tick ?? Infinity) - tick) ? i : best), 0);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (pts[near] && Math.abs(pts[near]!.tick - tick) <= reach) {
      const again = lastTap.current.index === near && e.timeStamp - lastTap.current.at < 350;
      lastTap.current = { index: near, at: e.timeStamp };
      if (again) { if (pts.length > 1) commit(pts.filter((_, i) => i !== near)); setReadout(null); return; }
      grab.current = { kind: "point", points: pts, index: near, x: e.clientX, y: e.clientY }; // it moves once the finger really travels
      return show(pts[near]!.tick, pts[near]!.value);
    }
    const before = pts.filter((p) => p.tick < tick).length - 1;
    const onLine = before >= 0 && before < pts.length - 1 && Math.abs(automationValueAt(pts, tick) - value) * height < (e.pointerType === "touch" ? 14 : 7);
    if (onLine && pts[before]!.value !== pts[before + 1]!.value) { grab.current = { kind: "bend", points: pts, index: before, y: e.clientY }; return; }
    const snapped = Math.round(clamp(snapTo(clip.startTick + tick - clip.offsetTicks) - clip.startTick, 0, clip.lengthTicks) + clip.offsetTicks);
    const points = withPoint(pts, { tick: snapped, value, curve: 0 });
    commit(points);
    grab.current = { kind: "point", points, index: points.findIndex((p) => p.tick === snapped) };
    show(snapped, value);
  };

  const move = (e: React.PointerEvent) => {
    const g = grab.current;
    if (!g) return;
    e.stopPropagation();
    if (g.kind === "bend") {
      const a = g.points[g.index]!, b = g.points[g.index + 1]!;
      const curve = clamp(a.curve + ((e.clientY - g.y) / 60) * (b.value > a.value ? 1 : -1), -1, 1);
      return commit(g.points.map((p, i) => (i === g.index ? { ...p, curve } : p)));
    }
    if (g.x !== undefined) {
      if (Math.hypot(e.clientX - g.x, e.clientY - (g.y ?? 0)) < (e.pointerType === "touch" ? 8 : 3)) return; // a tap's jitter
      g.x = undefined;
    }
    const { tick, value } = at(e);
    const lo = g.index > 0 ? g.points[g.index - 1]!.tick + 1 : 0;
    const hi = g.index < g.points.length - 1 ? g.points[g.index + 1]!.tick - 1 : clip.offsetTicks + clip.lengthTicks;
    const to = Math.round(clamp(snapTo(clip.startTick + tick - clip.offsetTicks) - clip.startTick + clip.offsetTicks, lo, Math.max(lo, hi)));
    commit(g.points.map((p, i) => (i === g.index ? { ...p, tick: to, value } : p)));
    show(to, value);
  };
  const up = () => { grab.current = null; setReadout(null); };

  const dense = pts.length > 2 && width / pts.length < 14; // a drawn curve with a point every few pixels: dots, not a string of beads
  const steps = Math.max(2, Math.min(200, Math.round(width / 4)));
  const line = Array.from({ length: steps + 1 }, (_, i) => `${((i / steps) * width).toFixed(1)},${y(automationValueAt(pts, clip.offsetTicks + (i / steps) * clip.lengthTicks)).toFixed(1)}`);
  return (
    <svg ref={svg} width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="auto-lane"
      style={{ position: "absolute", left: 0, top: 0, touchAction: "none", cursor: "crosshair" }}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDoubleClick={(e) => e.stopPropagation()}>
      <polygon points={`0,${height} ${line.join(" ")} ${width},${height}`} fill={color} opacity={0.16} />
      <polyline points={line.join(" ")} fill="none" stroke={color} strokeWidth={2} />
      {pts.map((p, i) => (x(p.tick) < -1 || x(p.tick) > width + 1 ? null : <circle key={i} cx={x(p.tick)} cy={y(p.value)} r={dense ? 1.6 : 4.5} fill="var(--bg0)" stroke={color} strokeWidth={2} />))}
      {readout && <text x={clamp(readout.x + 8, 2, Math.max(2, width - 54))} y={clamp(readout.y - 7, 10, height - 3)} fill="var(--text)" fontSize={10} style={{ pointerEvents: "none" }}>{readout.text}</text>}
    </svg>
  );
}
