/** Automation curves: one definition of "the value at this tick", used by playback, export and the Playlist drawing. */
export interface CurvePoint { tick: number; value: number; curve: number }

/** Shape of the way out of a point: 0 is a straight line, + starts slowly, − starts quickly. */
const bend = (t: number, curve: number) => Math.pow(t, Math.pow(4, curve));

export function automationValueAt(points: readonly CurvePoint[], tick: number): number {
  if (!points.length) return 0;
  if (tick <= points[0]!.tick) return points[0]!.value;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    if (tick >= b.tick) continue;
    return a.value + (b.value - a.value) * bend((tick - a.tick) / (b.tick - a.tick), a.curve);
  }
  return points[points.length - 1]!.value;
}

export interface AutomationMove { tick: number; value: number; rampTicks: number }

/** The curve between two ticks as short straight moves ("from `tick`, arrive at `value` after `rampTicks`"). */
export function automationMoves(raw: readonly CurvePoint[], fromTick: number, toTick: number, stepTicks = 12): AutomationMove[] {
  const points = [...raw].sort((a, b) => a.tick - b.tick);
  if (!points.length || points[0]!.tick > toTick) return [];
  const start = Math.max(fromTick, points[0]!.tick);
  const out: AutomationMove[] = [{ tick: start, value: automationValueAt(points, start), rampTicks: 0 }];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const end = Math.min(b.tick, toTick);
    if (b.value === a.value) continue;
    // one tick after the opening jump: two changes on the same tick would cancel each other
    for (let t = Math.max(a.tick, start + 1); t < end; t = Math.min(end, t + stepTicks)) {
      const to = Math.min(end, t + stepTicks);
      out.push({ tick: t, value: to >= b.tick ? b.value : automationValueAt(points, to), rampTicks: to - t });
    }
  }
  return out;
}

/** Add a point, replacing one on the same tick. Returns the list in time order. */
export function withPoint(points: readonly CurvePoint[], p: CurvePoint): CurvePoint[] {
  return [...points.filter((x) => x.tick !== p.tick), p].sort((a, b) => a.tick - b.tick);
}
