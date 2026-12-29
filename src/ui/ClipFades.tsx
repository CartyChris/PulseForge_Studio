/** The Song page's fades: two handles on an audio clip, and the crossfade of clips that overlap. */
import type { Clip, Project } from "../../shared/project";
import { clamp } from "../../shared/time";
import { useStudio } from "../state/store";

type Side = "fadeInTicks" | "fadeOutTicks";
const setFade = (id: string, side: Side, ticks: number) => useStudio.getState().update((p) => ({
  ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, [side]: clamp(Math.round(ticks), 0, c.lengthTicks - c[side === "fadeInTicks" ? "fadeOutTicks" : "fadeInTicks"]) } : c)),
}));

export function FadeHandles({ clip, pxPerTick, snapTo }: { clip: Clip; pxPerTick: number; snapTo(tick: number): number }) {
  const width = clip.lengthTicks * pxPerTick;
  if (width < 40) return null;
  const handle = (side: Side, name: string) => {
    const dir = side === "fadeInTicks" ? 1 : -1, ticks = clip[side];
    return (
      <button key={side} className="pl-fade" aria-label={`${name}: ${Math.round((ticks / 96) * 100) / 100} beats. Arrow keys change it`} title={`Drag to ${name.toLowerCase()}`}
        style={{ [dir > 0 ? "left" : "right"]: clamp(ticks * pxPerTick - 7, 0, width - 16) }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          const el = e.currentTarget, from = e.clientX;
          el.setPointerCapture(e.pointerId);
          const move = (m: PointerEvent) => { const t = ticks + (dir * (m.clientX - from)) / pxPerTick; setFade(clip.id, side, Math.abs(t) * pxPerTick < 4 ? 0 : m.altKey ? t : snapTo(t)); };
          const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up); };
          el.addEventListener("pointermove", move); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
        }}
        onDoubleClick={(e) => { e.stopPropagation(); setFade(clip.id, side, 0); }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault(); e.stopPropagation();
          setFade(clip.id, side, ticks + (e.key === "ArrowRight" ? 24 : -24) * dir);
        }} />
    );
  };
  return <>{handle("fadeInTicks", "Fade in")}{handle("fadeOutTicks", "Fade out")}</>;
}

/** The audio clip on the same track that this one runs into, or that runs into it. */
export function overlapOf(p: Project, clip: Clip): { first: Clip; second: Clip; ticks: number } | null {
  if (clip.kind !== "audio") return null;
  for (const other of p.clips) {
    if (other.id === clip.id || other.trackId !== clip.trackId || other.kind !== "audio") continue;
    const [first, second] = other.startTick < clip.startTick ? [other, clip] : [clip, other], ticks = first.startTick + first.lengthTicks - second.startTick;
    if (ticks > 0 && second.startTick > first.startTick && ticks < second.lengthTicks) return { first, second, ticks };
  }
  return null;
}
export function crossfade(p: Project, clip: Clip): Project {
  const o = overlapOf(p, clip);
  if (!o) return p;
  return { ...p, clips: p.clips.map((c) => (c.id === o.first.id ? { ...c, fadeOutTicks: o.ticks, fadeInTicks: Math.min(c.fadeInTicks, c.lengthTicks - o.ticks) } : c.id === o.second.id ? { ...c, fadeInTicks: o.ticks, fadeOutTicks: Math.min(c.fadeOutTicks, c.lengthTicks - o.ticks) } : c)) };
}
/** the marker or section start before or after a tick */
export function nextMark(p: Project, tick: number, dir: 1 | -1): number | null {
  const marks = [...new Set([...p.markers.map((m) => m.tick), ...p.sections.map((s) => s.startTick)])].sort((a, b) => a - b);
  return (dir > 0 ? marks.find((t) => t > tick + 1) : marks.reverse().find((t) => t < tick - 48)) ?? null; // just past a mark, back means the one before it
}
