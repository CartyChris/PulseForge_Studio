/** The whole pattern in a strip, for patterns longer than the window: shows where you are, click or drag to go there. */
import { memo, useEffect, useRef, type RefObject } from "react";
import type { Channel, Pattern } from "../../../shared/project";
import { TICKS_PER_STEP } from "../../../shared/time";
import { stepHits } from "../../../shared/stepplay";
import { usePlayhead } from "../../state/store";
import { follow } from "./grid-input";
import { useRack } from "./rack-store";

/** left edge and width of the steps you can see, in columns */
export function visibleColumns(rack: HTMLElement): { first: number; count: number; total: number; pitch: number; pinned: number } | null {
  const grid = rack.querySelector<HTMLElement>(".steps"), head = rack.querySelector<HTMLElement>(".rack-chan");
  const cells = grid?.querySelectorAll<HTMLElement>("[data-i]");
  if (!grid || !head || !cells?.length) return null;
  const a = cells[0]!.getBoundingClientRect(), z = cells[cells.length - 1]!.getBoundingClientRect(), box = rack.getBoundingClientRect(), h = head.getBoundingClientRect();
  const pitch = (z.left - a.left) / Math.max(1, cells.length - 1) || a.width;
  return { first: Math.max(0, (h.right - a.left) / pitch), count: Math.max(1, (box.right - h.right - 8) / pitch), total: cells.length, pitch, pinned: h.right - box.left };
}
/** Scroll so that `column` is the first one after the pinned names. */
export function showColumn(rack: HTMLElement, column: number): void {
  const v = visibleColumns(rack);
  if (v) rack.scrollLeft += (column - v.first) * v.pitch - 4;
}

const Dots = memo(function Dots({ pattern, channels }: { pattern: Pattern; channels: Channel[] }) {
  const rows = channels.filter((c) => pattern.steps[c.id]?.length);
  return (
    <svg viewBox={`0 0 ${pattern.lengthSteps} ${Math.max(1, rows.length)}`} preserveAspectRatio="none" aria-hidden>
      {rows.map((c, y) => <path key={c.id} fill={c.color} d={[...new Set(stepHits(pattern, c.id, 0, 0).map((h) => h.step))].map((x) => `M${x} ${y + 0.12}h.8v.76h-.8z`).join("")} />)}
    </svg>
  );
});

export function MiniMap({ pattern, channels, bar, rack }: { pattern: Pattern; channels: Channel[]; bar: number; rack: RefObject<HTMLDivElement | null> }) {
  const view = useRef<HTMLSpanElement>(null), head = useRef<HTMLSpanElement>(null), map = useRef<HTMLDivElement>(null);
  const followOn = useRack((s) => s.follow), setFollow = useRack((s) => s.setFollow);
  const len = pattern.lengthSteps;
  useEffect(() => {
    const el = rack.current;
    if (!el) return;
    const draw = () => {
      const v = visibleColumns(el);
      if (!v || !view.current) return;
      view.current.style.left = `${(v.first / len) * 100}%`;
      view.current.style.width = `${(Math.min(v.count, len - v.first) / len) * 100}%`;
      map.current?.setAttribute("aria-valuenow", String(Math.round(v.first) + 1));
    };
    draw();
    el.addEventListener("scroll", draw, { passive: true });
    const size = new ResizeObserver(draw);
    size.observe(el);
    const stop = usePlayhead.subscribe((s) => {
      if (!head.current) return;
      head.current.hidden = !s.playing;
      if (s.playing) head.current.style.transform = `translateX(${((s.ticks % (len * TICKS_PER_STEP)) / (len * TICKS_PER_STEP)) * 100}%)`; // as wide as the map: moving it costs no layout
    });
    return () => { el.removeEventListener("scroll", draw); size.disconnect(); stop(); };
  }, [len, rack]);
  const go = (x: number) => {
    const el = rack.current, box = map.current?.getBoundingClientRect(), v = el && visibleColumns(el);
    if (el && box && v) showColumn(el, ((x - box.left) / box.width) * len - v.count / 2);
  };
  return (
    <div className="mini-map-row">
      <div ref={map} className="mini-map no-longpress" role="scrollbar" tabIndex={0} aria-label="Pattern overview: first step shown" aria-controls="rack-grid" aria-orientation="horizontal" aria-valuemin={1} aria-valuemax={len} aria-valuenow={1}
        onPointerDown={(e) => { if (e.button === 0) { go(e.clientX); follow(e, (ev) => go(ev.clientX)); } }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault(); e.stopPropagation();
          const el = rack.current, v = el && visibleColumns(el);
          if (el && v) showColumn(el, Math.round(v.first / bar + (e.key === "ArrowRight" ? 1 : -1)) * bar);
        }}>
        <Dots pattern={pattern} channels={channels} />
        {Array.from({ length: Math.ceil(len / bar) }, (_, b) => <span key={b} className="mm-bar" style={{ left: `${((b * bar) / len) * 100}%` }}>{b + 1}</span>)}
        <span ref={view} className="mm-view" />
        <span ref={head} className="mm-head" hidden />
      </div>
      <button className={`btn small ${followOn ? "on" : ""}`} aria-pressed={followOn} title="Keep the playing step in view" onClick={() => setFollow(!followOn)}>Follow</button>
    </div>
  );
}
