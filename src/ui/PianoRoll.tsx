/** Piano Roll: draw, paint, cut, mute and slide notes; chord names along the top; velocity, pan and chance lanes.
 * The canvas is the size of the window onto the song, not of the song: only notes on screen are drawn (src/ui/roll/draw.ts).
 * A drag or a preview lives in a draft here and is written to the project once, so each edit is one undo step. */
import { HumButton } from "./HumButton";
import { LiveRecControls, StepCursor } from "./live/LiveRec";
import { NoteBrainButtons } from "./BeatBrain";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStudio, pickFields, usePlayhead, type PrTool } from "../state/store";
import type { Note, Project } from "../../shared/project";
import { newId } from "../../shared/project";
import { SCALES, CHORD_SHAPES, NOTE_NAMES, snapTicks, ticksPerBar, ticksPerBeat, TICKS_PER_STEP, clamp, type SnapValue } from "../../shared/time";
import { engine } from "../engine/engine";
import { getHost } from "../host/adapter";
import { parseMidi } from "../midi";
import { keyIsTaken } from "../keys";
import { ShowAt, MoreTools, useLevel } from "./shell/Level";
import { flam, roll, snapToScale, harmonize, retrograde, scaleLength, removeOverlaps } from "../../shared/notetools";
import { chordSpans, KEY_LABELS, speakMidi, spellMidi, type ChordSpan } from "../../shared/chord-name";
import { addSevenths, mirrorInKey, openVoicing, scaleRung, transpose, transposeInKey, voiceLead } from "../../shared/harmony";
import { cutNote, glue, knifeCuts, legato, quantize, splitAt, timeScale, toggleMuted, type Lane } from "../../shared/rolltools";
import { drawLane, drawRoll } from "./roll/draw";
import { canSlide, fitView, followScroll, KEYS_W, MAX_PPT, MAX_ROW, MIN_PPT, MIN_ROW, notesInBox, paintedCells, rowIndex, rowsFor, STRIP_H, type Fold, type View } from "./roll/geometry";
import { TOOLS, ToolIcon, toolCursor } from "./roll/tools";
import { LanePane } from "./roll/LanePane";
import { ChordStrip } from "./roll/ChordStrip";
import { EditMenu, EditPanel, type EditGroup } from "./roll/EditMenu";
import { applyPanel, editTargets, newPanel, type Panel, type PanelKind } from "./roll/panels";

type Point = { tick: number; row: number };
type Drag = { x0: number; y0: number; moved: boolean; before: string[] } & (
  | { kind: "move"; orig: Note[]; ids: Set<string>; grab: Note; at: Point; said: number; made: boolean }
  | { kind: "resize"; orig: Note[]; ids: Set<string>; grab: Note }
  | { kind: "box"; a: Point; b: Point; keep: string[] }
  | { kind: "paint"; orig: Note[]; cells: Map<number, Note[]>; last: { cell: number; row: number }; origin: number; stride: number }
  | { kind: "knife"; a: Point; b: Point }
  | { kind: "mute"; muted: boolean }
  | { kind: "erase" }
  | { kind: "keys"; pitch: number });

/** The moving line: its own tiny component, so playing never redraws the note canvas. */
function PianoRollPlayhead({ pxPerTick, patternTicks, height, view }: { pxPerTick: number; patternTicks: number; height: number; view: React.RefObject<View> }) {
  const x = usePlayhead((s) => (s.playing ? (s.ticks % patternTicks) * pxPerTick : -1));
  return x < 0 || x < (view.current?.scrollX ?? 0) ? null : <div className="playhead" style={{ left: x, height }} />;
}

/** where each part was last scrolled to, so switching patterns and back loses nothing (this session) */
const remembered = new Map<string, { x: number; pitch: number }>();
const rgbOf = (hex: string): [number, number, number] => {
  const v = parseInt(/^#([0-9a-f]{6})$/i.exec(hex)?.[1] ?? "8a93a6", 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
};
const readFlag = (k: string, d: boolean) => { try { return (localStorage.getItem(k) ?? (d ? "1" : "0")) === "1"; } catch { return d; } };
const writeFlag = (k: string, v: boolean) => { try { localStorage.setItem(k, v ? "1" : "0"); } catch {} };
const NO_NOTES: Note[] = [];

export function PianoRoll() {
  const { project, selection, select, update, dispatch, zoom, setZoom, snap, toast, prTool, setPrTool: setTool } = useStudio(pickFields("project", "selection", "select", "update", "dispatch", "zoom", "setZoom", "snap", "toast", "prTool", "setPrTool"));
  const level = useLevel();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const velRef = useRef<HTMLCanvasElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 }); // the scroll area without its scroll bars
  const [ghost, setGhost] = useState(true);
  const [ghostPattern, setGhostPattern] = useState("");
  const [noteLen, setNoteLen] = useState(TICKS_PER_STEP * 2);
  const [chord, setChord] = useState<string>("none");
  const [lane, setLane] = useState<Lane>("velocity");
  const [rowH, setRowH] = useState(14);
  const [fold, setFold] = useState<Fold>("all");
  const [locked, setLocked] = useState(() => readFlag("pf_roll_lock", false));
  const [follow, setFollow] = useState(() => readFlag("pf_roll_follow", true));
  const [panel, setPanel] = useState<Panel | null>(null);
  const [cursor, setCursor] = useState<{ tick: number; pitch: number } | null>(null);
  const [spoken, setSpoken] = useState("");

  const pattern = project.patterns.find((p) => p.id === selection.patternId) ?? project.patterns[0];
  const channel = project.channels.find((c) => c.id === selection.channelId) ?? project.channels[0];
  const pxPerTick = clamp(zoom.pianoRoll, MIN_PPT, MAX_PPT);
  const slides = canSlide(channel);
  const tool: PrTool = prTool === "slide" && !slides ? "pencil" : prTool;

  const stored = (pattern && channel ? pattern.notes[channel.id] : undefined) ?? NO_NOTES;
  const patternTicks = (pattern?.lengthSteps ?? 16) * TICKS_PER_STEP;
  const sig = project.timeSignature;
  const bar = ticksPerBar(sig), beat = ticksPerBeat(sig);
  const rootPc = Math.max(0, NOTE_NAMES.indexOf(project.key as (typeof NOTE_NAMES)[number]));
  const scalePcs = SCALES[project.scale] ?? SCALES.minor!;
  const grid = snapTicks(snap as SnapValue, sig);
  const snapT = (t: number) => (snap === "none" ? Math.round(t) : Math.round(t / grid) * grid);
  const nudgeTicks = grid > 1 ? grid : 6;
  const selectedSet = useMemo(() => new Set(selection.noteIds), [selection.noteIds]);

  // an open edit panel shows (and plays) its result without writing it
  const preview = useMemo(() => (panel ? editTargets(stored, selectedSet, (t) => applyPanel(panel, t, bar)) : null), [panel, stored, selectedSet, bar]);
  const notes = preview?.notes ?? stored;

  // folding follows the saved notes, so rows never jump under the pointer in the middle of a drag
  const rows = useMemo(() => rowsFor(fold, notes, rootPc, scalePcs), [fold, notes, rootPc, scalePcs]);
  const rowOf = useMemo(() => rowIndex(rows), [rows]);
  const spans = useMemo(() => chordSpans(notes, project.key, project.scale), [notes, project.key, project.scale]);

  const ghosts = useMemo(() => {
    if (!pattern || !channel) return [];
    const pitched = project.channels.filter((c) => c.instrument.type !== "drum-sound" && c.instrument.type !== "drum-kit");
    const from = (p: typeof pattern, skip: string | null, outline: boolean) => pitched.filter((c) => c.id !== skip && p.notes[c.id]?.length).map((c) => ({ notes: p.notes[c.id]!, rgb: rgbOf(c.color), outline }));
    const other = project.patterns.find((p) => p.id === ghostPattern && p.id !== pattern.id);
    return [...(ghost ? from(pattern, channel.id, false) : []), ...(other ? from(other, null, true) : [])];
  }, [project.channels, project.patterns, pattern, channel, ghost, ghostPattern]);

  const gridW = Math.max(size.w - KEYS_W, patternTicks * pxPerTick + 24);
  const gridH = Math.max(size.h - STRIP_H, rows.length * rowH);

  // ---------- drawing: once per frame at most, from the latest values ----------
  const view = useRef<View>({ pxPerTick, rowH, scrollX: 0, scrollY: 0, w: 0, h: 0 });
  view.current = { ...view.current, pxPerTick, rowH, w: Math.max(0, size.w - KEYS_W), h: Math.max(0, size.h - STRIP_H) };
  const drag = useRef<Drag | null>(null);
  const draft = useRef<Note[] | null>(null);
  const shown = () => draft.current ?? notes;
  const paint = () => {
    const canvas = canvasRef.current, laneCanvas = velRef.current;
    if (!canvas || !pattern || !view.current.w) return;
    const d = drag.current;
    const scene = {
      view: view.current, rows, rowOf, notes: shown(), selected: new Set(useStudio.getState().selection.noteIds), ghosts, patternTicks, sig, grid,
      key: project.key, scaleName: project.scale, rootPc, scale: scalePcs, locked,
      box: d?.kind === "box" && d.moved ? { a: d.a, b: d.b } : null, knife: d?.kind === "knife" ? { a: d.a, b: d.b } : null, cursor,
    };
    const t = performance.now();
    canvas.dataset.drawn = String(drawRoll(canvas, scene));
    if (laneCanvas) drawLane(laneCanvas, scene, lane);
    canvas.dataset.ms = (performance.now() - t).toFixed(1); // for e2e/roll.spec.ts
  };
  const paintRef = useRef(paint);
  paintRef.current = paint;
  const frame = useRef(0);
  const redraw = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(() => { frame.current = 0; paintRef.current(); });
  }, []);
  useEffect(redraw); // any change of state may show
  useEffect(() => () => { cancelAnimationFrame(frame.current); frame.current = 0; }, []);

  // ---------- size, zoom, scroll ----------
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** after a zoom, this moment and row must sit at this place in the note area */
  const pin = useRef<{ tick: number; row: number; x: number; y: number } | null>(null);
  const zoomed = useRef({ pxPerTick, rowH });
  const scrollTo = (x: number, y: number) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollLeft = x;
    el.scrollTop = y;
    view.current.scrollX = el.scrollLeft;
    view.current.scrollY = el.scrollTop;
    redraw();
  };
  const pinAt = (x: number, y: number) => {
    const v = view.current, z = zoomed.current;
    return { tick: (v.scrollX + x) / z.pxPerTick, row: (v.scrollY + y) / z.rowH, x, y };
  };
  const zoomTo = (ppt: number, rh: number, at: { tick: number; row: number; x: number; y: number }) => {
    const p = clamp(ppt, MIN_PPT, MAX_PPT), r = clamp(rh, MIN_ROW, MAX_ROW);
    pin.current = at;
    if (p === pxPerTick && r === rowH) { pin.current = null; return scrollTo(at.tick * p - at.x, at.row * r - at.y); }
    setZoom("pianoRoll", p);
    setRowH(r);
  };
  useLayoutEffect(() => {
    const z = zoomed.current;
    if (z.pxPerTick === pxPerTick && z.rowH === rowH) return;
    const at = pin.current ?? pinAt(view.current.w / 2, view.current.h / 2); // zoom keys and buttons: around the middle
    pin.current = null;
    zoomed.current = { pxPerTick, rowH };
    scrollTo(at.tick * pxPerTick - at.x, at.row * rowH - at.y);
  }, [pxPerTick, rowH]);

  // a part opens where you left it, or on its notes
  const place = `${pattern?.id}|${channel?.id}`;
  const placeRef = useRef("");
  useLayoutEffect(() => {
    if (!size.h) return;
    placeRef.current = place;
    const v = view.current, seen = remembered.get(place);
    const pitches = stored.map((n) => n.pitch);
    const lo = Math.min(...pitches), hi = Math.max(...pitches);
    // all of them when they fit, otherwise wherever the part begins
    const home = !pitches.length ? 60 : (hi - lo + 3) * rowH <= v.h ? Math.round((lo + hi) / 2) : stored.reduce((a, n) => (n.startTick < a.startTick ? n : a)).pitch;
    const pitch = seen?.pitch ?? home;
    const first = stored.length ? Math.min(...stored.map((n) => n.startTick)) * pxPerTick : 0;
    let row = rowOf(pitch);
    if (row < 0) row = rows.findIndex((p) => p <= pitch);
    scrollTo(seen?.x ?? (first > v.w * 0.8 ? first - 40 : 0), (Math.max(0, row) + 0.5) * rowH - v.h / 2);
  }, [place, fold, size.h > 0]); // only when switching parts or folding, not on every edit

  const onScroll = () => {
    const el = scrollRef.current!;
    const v = view.current;
    v.scrollX = el.scrollLeft;
    v.scrollY = el.scrollTop;
    const mid = rows[clamp(Math.floor((v.scrollY + v.h / 2) / rowH), 0, rows.length - 1)];
    if (mid !== undefined && placeRef.current === place) remembered.set(place, { x: v.scrollX, pitch: mid });
    redraw();
  };

  useEffect(() => {
    if (!follow) return;
    let prev = 0;
    return usePlayhead.subscribe((s) => {
      if (!s.playing || drag.current) return;
      const x = (s.ticks % patternTicks) * view.current.pxPerTick;
      const to = followScroll(prev, x, view.current.scrollX, view.current.w);
      prev = x;
      if (to !== null && scrollRef.current) scrollRef.current.scrollLeft = to;
    });
  }, [follow, patternTicks]);

  const fit = (toSelection: boolean) => {
    const picked = toSelection ? stored.filter((n) => selectedSet.has(n.id)) : [];
    const v = view.current;
    const f = fitView(picked.length ? picked : stored, rowOf, rows.length, patternTicks, v.w, v.h, !picked.length);
    zoomTo(f.pxPerTick, f.rowH, { tick: f.scrollX / f.pxPerTick, row: f.scrollY / f.rowH, x: 0, y: 0 });
  };

  // ⌘/Ctrl + wheel (and a trackpad pinch) zooms around the pointer; with ⇧ or ⌥, or over the keys, it zooms the rows
  const wheel = useRef<(e: WheelEvent) => void>(() => {});
  wheel.current = (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const r = canvasRef.current!.getBoundingClientRect();
    const x = e.clientX - r.left - KEYS_W, y = e.clientY - r.top;
    const f = Math.exp(-clamp(e.deltaY || e.deltaX, -120, 120) * 0.004);
    const at = pinAt(clamp(x, 0, view.current.w), clamp(y, 0, view.current.h));
    if (e.shiftKey || e.altKey || x < 0) zoomTo(pxPerTick, rowH * f, at);
    else zoomTo(pxPerTick * f, rowH, at);
  };
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const h = (e: WheelEvent) => wheel.current(e);
    el.addEventListener("wheel", h, { passive: false });
    return () => el.removeEventListener("wheel", h);
  }, []);

  // ---------- writing ----------
  const withNotes = (p: Project, next: Note[]): Project => ({
    ...p,
    patterns: p.patterns.map((x) => (x.id === pattern?.id && channel ? { ...x, notes: { ...x.notes, [channel.id]: next } } : x)),
  });
  const setNotes = (next: Note[]) => { if (pattern && channel) update((p) => withNotes(p, next)); };

  // let the panel's result be heard while it plays; the project itself stays untouched
  useEffect(() => {
    if (!preview) return;
    const t = setTimeout(() => engine.applyProject(withNotes(useStudio.getState().project, preview.notes)), 80);
    return () => clearTimeout(t);
  }, [preview]);
  const previewing = !!panel;
  useEffect(() => (previewing ? () => engine.applyProject(useStudio.getState().project) : undefined), [previewing]);
  useEffect(() => setPanel(null), [place]);

  const touches = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dx: number; dy: number; ppt: number; rowH: number; tick: number; row: number } | null>(null);
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});

  const drums = channel?.instrument.type === "drum-sound" || channel?.instrument.type === "drum-kit";
  /** keep to the song's key while Stay in key is on */
  const keyed = (list: Note[]) => (locked && !drums ? snapToScale(list, rootPc, scalePcs) : list);

  if (!pattern || !channel) {
    return <div className="rack"><p className="dim">Add a channel on the Beat page first. Then its notes are drawn here.</p></div>;
  }

  const hear = (pitches: number[], sec = 0.35) => { for (const p of pitches.slice(0, 8)) void engine.auditionNote(channel.id, p, sec, 0.8); };
  const where = (tick: number) => {
    const inBeat = Math.round((tick % beat) / TICKS_PER_STEP);
    return `bar ${Math.floor(tick / bar) + 1} beat ${Math.floor((tick % bar) / beat) + 1}${inBeat ? ` step ${inBeat + 1}` : ""}`;
  };
  const speak = (n: { pitch: number; startTick: number }) => `${speakMidi(n.pitch, project.key, project.scale)}, ${where(n.startTick)}`;

  // ---------- pointer ----------
  const pointAt = (e: { clientX: number; clientY: number }): Point & { x: number; y: number } => {
    const r = canvasRef.current!.getBoundingClientRect(), v = view.current;
    const x = e.clientX - r.left, y = e.clientY - r.top;
    return { x, y, tick: (x - KEYS_W + v.scrollX) / v.pxPerTick, row: (y + v.scrollY) / v.rowH };
  };
  const pitchAtRow = (row: number) => rows[clamp(Math.floor(row), 0, rows.length - 1)]!;
  const noteAt = (p: Point): { note: Note; onEdge: boolean } | null => {
    const pitch = rows[Math.floor(p.row)];
    const list = shown();
    for (let i = list.length - 1; i >= 0; i--) {
      const n = list[i]!;
      if (n.pitch !== pitch || p.tick < n.startTick || p.tick > n.startTick + n.lengthTicks) continue;
      const w = n.lengthTicks * pxPerTick;
      // generous FL-style tail grab: up to 12px but never more than a third of the note
      return { note: n, onEdge: (n.startTick + n.lengthTicks - p.tick) * pxPerTick < Math.min(12, Math.max(5, w / 3)) };
    }
    return null;
  };
  /** the note (or stamped chord) the tools add at a place */
  const make = (tick: number, pitch: number, slide = false): Note[] => {
    const shape = chord !== "none" && !slide ? CHORD_SHAPES[chord] ?? [0] : [0];
    const made = shape.map((iv): Note => ({
      id: newId("n"), pitch: clamp(pitch + iv, 0, 127), startTick: tick, lengthTicks: noteLen, velocity: 0.8, pan: 0, probability: 1, ...(slide ? { slide: true } : {}),
    }));
    const seen = new Set<number>(); // two chord tones can land on one scale note
    return keyed(made).filter((n) => !seen.has(n.pitch) && seen.add(n.pitch));
  };

  const cancelDrag = () => {
    const d = drag.current;
    drag.current = null;
    draft.current = null;
    if (d && d.kind !== "keys") select({ noteIds: d.before });
    redraw();
  };
  const spread = () => {
    const [a, b] = [...touches.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
    const r = canvasRef.current!.getBoundingClientRect();
    return { dx: Math.abs(a.x - b.x), dy: Math.abs(a.y - b.y), x: (a.x + b.x) / 2 - r.left - KEYS_W, y: (a.y + b.y) / 2 - r.top };
  };

  /** select while dragging, only when it changes */
  const pick = (ids: string[]) => { if (ids.join() !== useStudio.getState().selection.noteIds.join()) select({ noteIds: ids }); };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 1) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    if (e.pointerType === "touch") {
      if (e.isPrimary) touches.current.clear();
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.current.size === 2) { // two fingers move and zoom the view; whatever the first one began is dropped
        cancelDrag();
        const s = spread(), at = pinAt(s.x, s.y);
        pinch.current = { dx: s.dx, dy: s.dy, ppt: pxPerTick, rowH, tick: at.tick, row: at.row };
      }
      if (touches.current.size > 1) return;
    }
    setCursor(null);
    if (panel) setPanel(null); // editing by hand leaves the settings panel without applying it
    const p = pointAt(e);
    const base = { x0: e.clientX, y0: e.clientY, moved: false, before: selection.noteIds };
    if (p.x < KEYS_W) {
      const pitch = pitchAtRow(p.row);
      drag.current = { ...base, kind: "keys", pitch };
      return hear([pitch], 0.4);
    }
    const hit = noteAt(p);
    if (e.button === 2) {
      drag.current = { ...base, kind: "erase" };
      if (hit) draft.current = stored.filter((n) => n.id !== hit.note.id);
      return redraw();
    }
    if (tool === "knife") { drag.current = { ...base, kind: "knife", a: p, b: p }; return redraw(); }
    if (tool === "mute") {
      const muted = !hit?.note.muted;
      drag.current = { ...base, kind: "mute", muted };
      if (hit) draft.current = toggleOne(stored, hit.note.id, muted);
      return redraw();
    }
    const more = e.shiftKey || e.metaKey || e.ctrlKey;
    if (hit) {
      if (more && !hit.onEdge) { // add to or take from the selection
        select({ noteIds: selectedSet.has(hit.note.id) ? selection.noteIds.filter((i) => i !== hit.note.id) : [...selection.noteIds, hit.note.id] });
        return;
      }
      let ids = selectedSet.has(hit.note.id) ? selection.noteIds : [hit.note.id];
      let orig = stored, grab = hit.note;
      if (e.altKey && !hit.onEdge) { // alt-drag moves a copy and leaves the original
        const copies = stored.filter((n) => ids.includes(n.id)).map((n) => ({ ...n, id: newId("n"), from: n.id }));
        grab = copies.find((c) => c.from === hit.note.id) ?? grab;
        orig = [...stored, ...copies.map(({ from: _from, ...n }) => n)];
        ids = copies.map((c) => c.id);
        draft.current = orig;
      }
      select({ noteIds: ids });
      setSpoken(speak(hit.note));
      drag.current = hit.onEdge ? { ...base, kind: "resize", orig, ids: new Set(ids), grab } : { ...base, kind: "move", orig, ids: new Set(ids), grab, at: p, said: grab.pitch, made: false };
      return redraw();
    }
    if (tool === "select" || e.metaKey || e.ctrlKey) {
      drag.current = { ...base, kind: "box", a: p, b: p, keep: more ? selection.noteIds : [] };
      return;
    }
    const pitch = pitchAtRow(p.row);
    const stride = Math.max(grid, noteLen);
    const tick = Math.max(0, tool === "paint" ? Math.floor(p.tick / (snap === "none" ? 1 : grid)) * (snap === "none" ? 1 : grid) : snapT(p.tick));
    if (tick >= patternTicks) return toast(`That is past the end of ${pattern.name}. Make the pattern longer on the Beat page to use it`);
    const made = make(tick, pitch, tool === "slide");
    draft.current = [...stored, ...made];
    select({ noteIds: made.map((n) => n.id) });
    if (tool !== "slide") hear(made.map((n) => n.pitch), 0.3);
    setSpoken(`Added ${speak(made[0]!)}`);
    drag.current = tool === "paint"
      ? { ...base, kind: "paint", orig: stored, cells: new Map([[0, made]]), last: { cell: 0, row: Math.floor(p.row) }, origin: tick, stride }
      : { ...base, kind: "move", orig: draft.current, ids: new Set(made.map((n) => n.id)), grab: made[0]!, at: p, said: made[0]!.pitch, made: true };
    redraw();
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (touches.current.has(e.pointerId)) touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const z = pinch.current;
    if (z) {
      if (touches.current.size < 2) return;
      const s = spread();
      // a sideways spread zooms time, an up-and-down spread zooms the rows
      zoomTo(z.dx > 50 ? z.ppt * (Math.max(20, s.dx) / z.dx) : pxPerTick, z.dy > 50 ? z.rowH * (Math.max(20, s.dy) / z.dy) : rowH, { tick: z.tick, row: z.row, x: s.x, y: s.y });
      return;
    }
    const d = drag.current;
    if (!d) {
      const p = pointAt(e), hit = p.x < KEYS_W ? null : noteAt(p);
      const free = tool === "knife" || tool === "mute";
      e.currentTarget.style.cursor = p.x < KEYS_W ? "pointer" : hit && !free ? (hit.onEdge ? "ew-resize" : "grab") : toolCursor(tool);
      return;
    }
    if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 3) return; // a shaky click is still a click
    d.moved = true;
    const el = scrollRef.current!, r = canvasRef.current!.getBoundingClientRect();
    if (d.kind !== "keys") { // dragging past an edge pulls the view along
      const px = e.clientX > r.right ? 14 : e.clientX < r.left + KEYS_W - 8 ? -14 : 0, py = e.clientY > r.bottom ? 10 : e.clientY < r.top ? -10 : 0;
      if (px || py) { el.scrollLeft += px; el.scrollTop += py; view.current.scrollX = el.scrollLeft; view.current.scrollY = el.scrollTop; }
    }
    const p = pointAt(e);
    if (d.kind === "keys") {
      const pitch = pitchAtRow(p.row);
      if (pitch !== d.pitch) { d.pitch = pitch; hear([pitch], 0.3); }
      return;
    }
    if (d.kind === "box") {
      d.b = p;
      pick([...new Set([...d.keep, ...notesInBox(stored, rowOf, d.a, p).map((n) => n.id)])]);
    } else if (d.kind === "knife") d.b = p;
    else if (d.kind === "erase" || d.kind === "mute") {
      const hit = noteAt(p);
      if (hit) draft.current = d.kind === "erase" ? shown().filter((n) => n.id !== hit.note.id) : toggleOne(shown(), hit.note.id, d.muted);
    } else if (d.kind === "paint") {
      const cell = Math.floor((p.tick - d.origin) / d.stride), row = Math.floor(p.row);
      if (cell === d.last.cell && row === d.last.row) return;
      for (const c of paintedCells(d.last, { cell, row })) {
        const tick = d.origin + c.cell * d.stride;
        if (tick < 0 || tick >= patternTicks) continue;
        const made = make(tick, pitchAtRow(c.row));
        // painting over notes already there changes nothing
        const free = made.filter((m) => !d.orig.some((n) => n.pitch === m.pitch && n.startTick < tick + m.lengthTicks && n.startTick + n.lengthTicks > tick));
        const fresh = d.cells.get(c.cell)?.[0]?.pitch !== free[0]?.pitch;
        d.cells.set(c.cell, free);
        if (fresh && free.length) hear(free.map((n) => n.pitch), 0.15);
      }
      d.last = { cell, row };
      const all = [...d.cells.values()].flat();
      draft.current = [...d.orig, ...all];
      pick(all.map((n) => n.id));
    } else if (d.kind === "resize") {
      const len = Math.max(Math.min(grid, 6), snapT(p.tick) - d.grab.startTick, 1);
      const by = len / d.grab.lengthTicks;
      draft.current = d.orig.map((n) => (d.ids.has(n.id) ? { ...n, lengthTicks: Math.max(1, Math.round(n.lengthTicks * by)) } : n));
    } else {
      const moving = d.orig.filter((n) => d.ids.has(n.id));
      const dt = Math.max(snapT(p.tick) - snapT(d.at.tick), -Math.min(...moving.map((n) => n.startTick)));
      const from = pitchAtRow(d.at.row), to = pitchAtRow(p.row);
      let up: Note[];
      if (from === to) up = moving;
      else if ((locked || fold === "scale") && !drums) up = keyed(transposeInKey(moving, scaleRung(to, rootPc, scalePcs).rung - scaleRung(from, rootPc, scalePcs).rung, rootPc, scalePcs));
      else up = transpose(moving, clamp(to - from, -Math.min(...moving.map((n) => n.pitch)), 127 - Math.max(...moving.map((n) => n.pitch))));
      const at = new Map(up.map((n) => [n.id, { ...n, startTick: n.startTick + dt }]));
      draft.current = d.orig.map((n) => at.get(n.id) ?? n);
      const now = at.get(d.grab.id)!;
      if (now.pitch !== d.said) { d.said = now.pitch; hear([now.pitch], 0.2); }
    }
    redraw();
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    touches.current.delete(e.pointerId);
    if (pinch.current) { if (!touches.current.size) pinch.current = null; return; }
    const d = drag.current, next = draft.current;
    drag.current = null;
    draft.current = null;
    redraw();
    if (!d || d.kind === "keys") return;
    if (d.kind === "box") {
      if (!d.moved) select({ noteIds: d.keep });
      const n = useStudio.getState().selection.noteIds.length;
      return setSpoken(n ? `${n} notes selected` : "Nothing selected");
    }
    if (d.kind === "knife") {
      const cuts = knifeCuts(stored, d.a, d.b, (n) => rowOf(n.pitch), snapT);
      if (!cuts.size) return;
      setNotes(stored.flatMap((n) => (cuts.has(n.id) ? cutNote(n, [cuts.get(n.id)!]) : [n])));
      return setSpoken(`Cut ${cuts.size} note${cuts.size === 1 ? "" : "s"}`);
    }
    if (!next || next === stored) return;
    // pressing a note without moving it is not an edit
    if (d.kind === "move" && !d.made && !d.moved) return next.length === stored.length ? undefined : select({ noteIds: d.before });
    setNotes(next);
    if (d.kind === "move" && d.moved) setSpoken(speak(next.find((n) => n.id === d.grab.id)!));
  };

  // ---------- edits ----------
  /** Change the selection (or everything when nothing is selected) in one undo step. */
  const transform = (fn: (sel: Note[]) => Note[]) => {
    if (!stored.length) return toast("Add some notes first");
    const out = editTargets(stored, selectedSet, fn);
    if (sameNotes(out.notes, stored)) return toast("Nothing to change there");
    setNotes(out.notes);
    if (out.ids) select({ noteIds: out.ids });
    const past = out.notes.some((n) => n.startTick >= patternTicks) && !stored.some((n) => n.startTick >= patternTicks);
    if (past) toast(`Some notes are now past the end of ${pattern.name} and won't play. Make the pattern longer on the Beat page`);
  };
  const openPanel = (kind: PanelKind) => () => {
    if (!stored.length) return toast("Add some notes first");
    const sel = stored.filter((n) => selectedSet.has(n.id));
    setPanel(newPanel(kind, grid, sel.length ? sel : stored));
  };
  const applyOpenPanel = () => {
    if (!preview) return;
    const { notes: next, ids } = preview;
    setPanel(null);
    if (sameNotes(next, stored)) return;
    setNotes(next);
    if (ids) select({ noteIds: ids });
  };
  const inKeySteps = (n: number) => () => transform((s) => transposeInKey(s, n, rootPc, scalePcs));
  const semis = (n: number) => () => transform((s) => transpose(s, n));

  const actions = {
    quantize: () => transform((s) => quantize(s, { grid: grid >= 6 ? grid : TICKS_PER_STEP, strength: 1 })),
    glue: () => transform((s) => glue(s)),
    splitPlayhead: () => {
      const at = Math.round(usePlayhead.getState().ticks % patternTicks);
      const sel = stored.filter((n) => selectedSet.has(n.id));
      if (!(sel.length ? sel : stored).some((n) => at > n.startTick && at < n.startTick + n.lengthTicks)) return toast("Move the playhead over a note first, or use the Knife (K)");
      transform((s) => splitAt(s, at));
    },
    arpeggiate: () => transform((s) => {
      // spread simultaneous notes into a rising arpeggio within their length
      const groups = new Map<number, Note[]>();
      for (const n of s) groups.set(n.startTick, [...(groups.get(n.startTick) ?? []), n]);
      return [...groups.values()].flatMap((g) => {
        if (g.length < 2) return g;
        const up = [...g].sort((a, b) => a.pitch - b.pitch);
        const len = Math.max(6, Math.round(up[0]!.lengthTicks / up.length));
        return up.map((n, i) => ({ ...n, startTick: n.startTick + i * len, lengthTicks: len }));
      });
    }),
    duplicate: () => {
      const sel = stored.filter((n) => selectedSet.has(n.id));
      const src = sel.length ? sel : stored;
      if (!src.length) return;
      const span = Math.max(...src.map((n) => n.startTick + n.lengthTicks)) - Math.min(...src.map((n) => n.startTick));
      const offset = Math.max(span, grid);
      const copies = src.map((n) => ({ ...n, id: newId("n"), startTick: n.startTick + offset }));
      setNotes([...stored, ...copies]);
      select({ noteIds: copies.map((n) => n.id) });
    },
    importMidi: async () => {
      const files = await getHost().importFiles({ accept: [".mid", ".midi"], multiple: false });
      if (!files[0]) return;
      try {
        const parsed = parseMidi(files[0].data);
        if (!parsed.notes.length) return toast("MIDI file contained no notes", "error");
        dispatch({ type: "addNotes", patternId: pattern.id, channelId: channel.id, replace: false, notes: parsed.notes.map(({ id: _id, ...n }) => n) });
        if (parsed.bpm) toast(`Imported ${parsed.notes.length} notes (file tempo ${parsed.bpm} BPM)`, "success");
        else toast(`Imported ${parsed.notes.length} notes`, "success");
      } catch (e) {
        toast(`MIDI import failed: ${e}`, "error");
      }
    },
    exportMidi: async () => {
      const { notesToMidi } = await import("../midi");
      // muted notes stay behind, and a MIDI file has no slides: that note would sound on its own
      const data = notesToMidi(stored.filter((n) => !n.muted && !n.slide), project.bpm, `${pattern.name}-${channel.name}`);
      await getHost().exportFiles([{ name: `${pattern.name}-${channel.name}.mid`, mime: "audio/midi", data }]);
    },
  };

  const groups: EditGroup[] = [
    { name: "Notes", items: [
      { label: "Glue", keys: "G", tip: "Join notes of the same pitch that touch", run: actions.glue },
      { label: "Split at playhead", tip: "Cut the notes the playhead is on", run: actions.splitPlayhead },
      { label: "Split into parts…", tip: "Cut each note into 2, 3, 4, 6 or 8 equal pieces", run: openPanel("split") },
      { label: "Roll", tip: "Turn each note into four fast hits that get louder", run: () => transform((s) => roll(s, 4, "up")) },
      { label: "Flam", tip: "Add a quiet grace note before each note", run: () => transform((s) => flam(s)) },
      { label: "Mute / unmute", tip: "Keep the notes but don't play them", run: () => transform((s) => toggleMuted(s, new Set(s.map((n) => n.id)))) },
      { label: "Thin out…", tip: "Take away the weakest notes, off-beats first", run: openPanel("thin") },
      { label: "Duplicate", keys: "⌘D", tip: "Copy to right after", run: actions.duplicate },
    ] },
    { name: "Timing", items: [
      { label: "Quantize…", keys: "⇧Q", tip: "Pull notes to a grid: how strongly, with swing, starts or ends", run: openPanel("quantize") },
      { label: "Humanize…", tip: "Small timing and loudness wobble, like hands", run: openPanel("humanize") },
      { label: "Legato", tip: "Stretch each note to the next one", run: () => transform(legato) },
      { label: "Staccato", tip: "Half the length", run: () => transform((s) => scaleLength(s, 0.5)) },
      { label: "Fix overlaps", tip: "Trim notes that run into the same pitch", run: () => transform(removeOverlaps) },
      { label: "Double speed", tip: "Everything twice as fast", run: () => transform((s) => timeScale(s, 0.5, selectedSet.size ? undefined : 0)) },
      { label: "Half speed", tip: "Everything half as fast", run: () => transform((s) => timeScale(s, 2, selectedSet.size ? undefined : 0)) },
      { label: "Reverse", tip: "Play it backwards", run: () => transform(retrograde) },
    ] },
    { name: "Pitch", items: [
      { label: "Up a scale step", tip: `Next note of ${project.key} ${project.scale}`, run: inKeySteps(1) },
      { label: "Down a scale step", tip: `Previous note of ${project.key} ${project.scale}`, run: inKeySteps(-1) },
      { label: "Up a semitone", keys: "↑", tip: "One key up", run: semis(1) },
      { label: "Down a semitone", keys: "↓", tip: "One key down", run: semis(-1) },
      { label: "Mirror in key", tip: "Turn the tune upside down around its first note", run: () => transform((s) => mirrorInKey(s, rootPc, scalePcs)) },
      { label: "Snap to key", tip: `Move every note into ${project.key} ${project.scale}`, run: () => transform((s) => snapToScale(s, rootPc, scalePcs)) },
      { label: "Limit range…", tip: "Fold notes by octaves into a range", run: openPanel("range") },
    ] },
    { name: "Chords", items: [
      { label: "Voice lead", tip: "Choose each chord's inversion so the hands move least", run: () => transform(voiceLead) },
      { label: "Open voicing", tip: "Spread close chords wide", run: () => transform(openVoicing) },
      { label: "Add 7ths", tip: "Give plain chords the 7th that belongs to the key", run: () => transform((s) => addSevenths(s, rootPc, scalePcs)) },
      { label: "Strum…", tip: "Low to high, high to low, or tighten a loose one", run: openPanel("strum") },
      { label: "Chop to rhythm…", tip: "Replay held chords on a rhythm", run: openPanel("chop") },
      { label: "Arpeggiate", tip: "Play each chord's notes one after another", run: actions.arpeggiate },
      { label: "Harmonize", tip: "Add a second line a third above", run: () => transform((s) => harmonize(s, scalePcs.includes(4) ? 4 : 3)) },
    ] },
    { name: "Loudness", items: [{ label: "Shape velocity…", tip: "Louder, softer, ramp, even out, random", run: openPanel("velocity") }] },
    { name: "File", items: [
      { label: "Import MIDI", tip: "Add the notes of a .mid file", run: () => void actions.importMidi() },
      { label: "Export MIDI", tip: "Save this part as a .mid file", run: () => (stored.length ? void actions.exportMidi() : toast("Add some notes first")) },
    ] },
  ];

  // ---------- keyboard ----------
  keys.current = (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || keyIsTaken(document.activeElement as HTMLElement | null, e.key) || document.querySelector(".modal-backdrop")) return;
    if (drag.current) return;
    const k = e.key.toLowerCase();
    const t = TOOLS.find((x) => x.key.toLowerCase() === k && !["pencil", "select"].includes(x.id)); // P and B: src/keyboard.ts
    if (t && !e.shiftKey) { if (t.id !== "slide" || slides) setTool(t.id); }
    else if (k === "q") { if (e.shiftKey) openPanel("quantize")(); else actions.quantize(); }
    else if (k === "g" && !e.shiftKey) actions.glue();
    else if (k === "f") fit(e.shiftKey);
  };
  /** the grid itself: a cursor moved by the arrows, Enter to add or pick up a note */
  const onGridKey = (e: React.KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const arrow = ARROWS[e.key];
    if (!arrow && e.key !== "Enter" && e.key !== "Delete" && e.key !== "Backspace") return;
    const [dx, dy] = arrow ?? [0, 0];
    const picked = stored.filter((n) => selectedSet.has(n.id));
    if (picked.length && (arrow || e.key !== "Enter")) {
      if (!arrow) return; // Delete: the studio's own shortcut
      e.preventDefault();
      e.stopPropagation();
      let next: Note[];
      if (dx && e.shiftKey) next = picked.map((n) => ({ ...n, lengthTicks: Math.max(Math.min(6, n.lengthTicks), n.lengthTicks + dx * nudgeTicks) }));
      else if (dx) { const by = Math.max(dx * nudgeTicks, -Math.min(...picked.map((n) => n.startTick))); next = picked.map((n) => ({ ...n, startTick: n.startTick + by })); }
      else next = e.shiftKey ? transpose(picked, -12 * dy) : (locked || fold === "scale") && !drums ? transposeInKey(picked, -dy, rootPc, scalePcs) : transpose(picked, -dy);
      const at = new Map(next.map((n) => [n.id, n]));
      setNotes(stored.map((n) => at.get(n.id) ?? n));
      const n = next[0]!;
      if (cursor) setCursor({ tick: n.startTick, pitch: n.pitch });
      reveal(n.startTick, n.pitch);
      if (dy) hear(next.map((x) => x.pitch), 0.2);
      return setSpoken(dx && e.shiftKey ? `${speakMidi(n.pitch, project.key, project.scale)}, length ${+(n.lengthTicks / beat).toFixed(2)} beats` : speak(n));
    }
    const at = cursor ?? { tick: Math.floor((view.current.scrollX + view.current.w * 0.1) / pxPerTick / beat) * beat, pitch: pitchAtRow((view.current.scrollY + view.current.h / 2) / rowH) };
    const under = [...stored].reverse().find((n) => n.pitch === at.pitch && at.tick >= n.startTick && at.tick < n.startTick + n.lengthTicks);
    if (!arrow) {
      if (e.key !== "Enter") { if (!under) return; e.preventDefault(); e.stopPropagation(); setNotes(stored.filter((n) => n !== under)); return setSpoken(`Deleted ${speak(under)}`); }
      e.preventDefault();
      e.stopPropagation();
      if (picked.length) { select({ noteIds: [] }); setCursor(at); return setSpoken("Let go"); }
      if (under) { select({ noteIds: [under.id] }); setCursor(at); return setSpoken(`Picked up ${speak(under)}. Arrows move it, shift and arrows change its length`); }
      const made = make(at.tick, at.pitch, tool === "slide");
      setNotes([...stored, ...made]);
      hear(made.map((n) => n.pitch), 0.3);
      setCursor(at);
      return setSpoken(`Added ${speak(made[0]!)}`);
    }
    e.preventDefault();
    e.stopPropagation();
    const row = clamp(rowOf(at.pitch) + dy * (e.shiftKey ? 7 : 1), 0, rows.length - 1);
    const to = cursor ? { tick: clamp(at.tick + dx * nudgeTicks * (e.shiftKey ? 4 : 1), 0, patternTicks - nudgeTicks), pitch: rows[row]! } : at; // the first press only shows it
    setCursor(to);
    reveal(to.tick, to.pitch);
    const there = stored.some((n) => n.pitch === to.pitch && to.tick >= n.startTick && to.tick < n.startTick + n.lengthTicks);
    setSpoken(`${speak({ pitch: to.pitch, startTick: to.tick })}${there ? ", note" : ""}`);
  };
  const reveal = (tick: number, pitch: number) => {
    const v = view.current, x = tick * pxPerTick, y = rowOf(pitch) * rowH;
    scrollTo(x < v.scrollX || x > v.scrollX + v.w - 30 ? x - v.w / 3 : v.scrollX, y < v.scrollY || y + rowH > v.scrollY + v.h ? y - v.h / 2 : v.scrollY);
  };

  const chosen = stored.reduce((n, x) => n + (selectedSet.has(x.id) ? 1 : 0), 0);
  const scope = chosen ? `${chosen} selected note${chosen === 1 ? "" : "s"}` : "all notes in this part";
  const offered = TOOLS.filter((t) => t.id !== "slide" || slides);
  const toolButtons = (list: typeof TOOLS) => (
    <div className="seg roll-tools" role="radiogroup" aria-label="Tool">
      {list.map((t) => (
        <button key={t.id} role="radio" aria-checked={tool === t.id} aria-label={t.label} className={tool === t.id ? "on" : ""} title={`${t.label} (${t.key}): ${t.tip}`} onClick={() => setTool(t.id)}><ToolIcon path={t.path} /></button>
      ))}
    </div>
  );
  const basic = (id: PrTool) => id === "pencil" || id === "select" || level !== "beginner";

  return (
    <div className="piano-roll">
      <KeyListener handler={keys} escape={() => !!drag.current && (cancelDrag(), true)} />
      <div className="pr-toolbar">
        <select className="sel" value={channel.id} onChange={(e) => select({ channelId: e.target.value, noteIds: [] })} aria-label="Channel">
          {project.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select className="sel" value={pattern.id} onChange={(e) => select({ patternId: e.target.value, noteIds: [] })} aria-label="Pattern"
          title="Pattern (♪ = has notes for this part)">
          {project.patterns.map((p) => <option key={p.id} value={p.id}>{(p.notes[channel.id]?.length ?? 0) > 0 ? "♪ " : ""}{p.name}</option>)}
        </select>
        {toolButtons(offered.filter((t) => basic(t.id)))}
        <select className="sel" title="New note length" aria-label="New note length" value={noteLen} onChange={(e) => setNoteLen(Number(e.target.value))}>
          {[[12, "1/32"], [24, "1/16"], [32, "1/8 triplet"], [48, "1/8"], [72, "1/8 dotted"], [96, "1/4"], [192, "1/2"], [384, "1 bar"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select className="sel" title="Key" aria-label="Key" value={project.key} onChange={(e) => update((p) => ({ ...p, key: e.target.value }))}>
          {KEY_LABELS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select className="sel" title="Scale" aria-label="Scale" value={project.scale} onChange={(e) => update((p) => ({ ...p, scale: e.target.value }))}>
          {Object.keys(SCALES).map((s) => <option key={s}>{s}</option>)}
        </select>
        <button className={`btn small ${locked ? "on" : ""}`} aria-pressed={locked} title={`Notes you draw or drag land on ${project.key} ${project.scale}; the other rows are shaded`}
          onClick={() => { setLocked(!locked); writeFlag("pf_roll_lock", !locked); }}>Stay in key</button>
        <NoteBrainButtons channelId={channel.id} patternId={pattern.id} />
        <HumButton channelId={channel.id} patternId={pattern.id} />
        <button className="btn small" onClick={actions.quantize} title="Pull notes onto the grid (Q). Strength, swing and triplets: ⇧Q">Quantize</button>
        <ShowAt min="intermediate">
        <EditMenu groups={groups} count={stored.length} scope={scope} />
        </ShowAt>
        <MoreTools>
        {level === "beginner" && toolButtons(offered.filter((t) => !basic(t.id)))}
        {level === "beginner" && <EditMenu groups={groups} count={stored.length} scope={scope} />}
        <select className="sel" title="What a click draws" aria-label="Chord stamp" value={chord} onChange={(e) => setChord(e.target.value)}>
          <option value="none">Single note</option>
          {Object.keys(CHORD_SHAPES).map((c) => <option key={c} value={c}>{c} chord</option>)}
        </select>
        <button className="btn small" onClick={actions.duplicate} title="Duplicate selection (⌘D)">Dup</button>
        <button className="btn small" onClick={semis(12)} title="Octave up (⇧↑)">+8va</button>
        <button className="btn small" onClick={semis(-12)} title="Octave down (⇧↓)">-8va</button>
        <select className="sel" title="Which rows to show" aria-label="Rows" value={fold} onChange={(e) => setFold(e.target.value as Fold)}>
          <option value="all">All rows</option><option value="scale">Rows in key</option><option value="used">Rows with notes</option>
        </select>
        <label className="row small dim" title="Show the other parts' notes faintly, in their channel's colour"><input type="checkbox" checked={ghost} onChange={(e) => setGhost(e.target.checked)} />ghosts</label>
        {project.patterns.length > 1 && (
          <select className="sel roll-short" title="Also show another pattern's notes, as outlines" aria-label="Also show pattern" value={ghostPattern} onChange={(e) => setGhostPattern(e.target.value)}>
            <option value="">Also show…</option>
            {project.patterns.filter((p) => p.id !== pattern.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        <label className="row small dim" title="Turn the page when the playhead runs off screen"><input type="checkbox" checked={follow} onChange={(e) => { setFollow(e.target.checked); writeFlag("pf_roll_follow", e.target.checked); }} />follow</label>
        </MoreTools>
        <div className="spacer" />
        <button className="btn small" title="Fit the whole pattern on screen (F). Just the selection: ⇧F" onClick={() => fit(false)}>Fit</button>
        <button className="btn small" title="Zoom out (-)" onClick={() => setZoom("pianoRoll", Math.max(MIN_PPT, pxPerTick / 1.3))}>−</button>
        <button className="btn small" title="Zoom in (+)" onClick={() => setZoom("pianoRoll", Math.min(MAX_PPT, pxPerTick * 1.3))}>+</button>
        <LiveRecControls />
      </div>

      <div className="pr-body" ref={scrollRef} onScroll={onScroll}>
        <div className="roll-content" style={{ width: KEYS_W + gridW, height: STRIP_H + gridH }}>
          <ChordStrip spans={spans} pxPerTick={pxPerTick} patternTicks={patternTicks} sig={sig} grid={grid} songKey={project.key} rootPc={rootPc} scaleName={project.scale}
            onSelect={(s: ChordSpan) => { select({ noteIds: s.noteIds }); setSpoken(`${s.label}: ${s.pitches.map((p) => spellMidi(p, project.key, project.scale)).join(" ")}`); }}
            onMove={(s, ticks) => {
              const ids = new Set(s.noteIds);
              const by = Math.max(ticks, -Math.min(...stored.filter((n) => ids.has(n.id)).map((n) => n.startTick)));
              setNotes(stored.map((n) => (ids.has(n.id) ? { ...n, startTick: n.startTick + by } : n)));
              select({ noteIds: s.noteIds });
            }}
            onStamp={(tick, length, pitches) => {
              const made = pitches.map((pitch): Note => ({ id: newId("n"), pitch, startTick: tick, lengthTicks: length, velocity: 0.75, pan: 0, probability: 1 }));
              setNotes([...stored, ...made]);
              select({ noteIds: made.map((n) => n.id) });
            }}
            onHear={(p) => hear(p, 0.7)} />
          <canvas
            ref={canvasRef}
            className="pr-canvas roll-canvas"
            style={{ top: STRIP_H, cursor: toolCursor(tool) }}
            data-tool={tool}
            data-row-h={rowH}
            tabIndex={0}
            role="application"
            aria-label={`Piano roll: ${channel.name}, ${pattern.name}, ${stored.length} notes. Arrow keys move the cursor, Enter adds or picks up a note, shift with left and right changes its length, Delete removes it.`}
            onKeyDown={onGridKey}
            onBlur={() => setCursor(null)}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={(e) => { touches.current.delete(e.pointerId); if (!touches.current.size) pinch.current = null; cancelDrag(); }}
            onContextMenu={(e) => {
              e.preventDefault();
              // a mouse right-click already deleted on pointerup; this is the touch long-press
              if (e.nativeEvent.isTrusted && touches.current.size !== 1) return;
              const p = pointAt(e);
              cancelDrag();
              const hit = noteAt(p);
              if (hit) { setNotes(stored.filter((n) => n.id !== hit.note.id)); setSpoken(`Deleted ${speak(hit.note)}`); }
            }}
          />
          {/* moving marks, in the note area's own coordinates */}
          <div className="roll-over" style={{ left: KEYS_W, top: STRIP_H }}>
            <PianoRollPlayhead pxPerTick={pxPerTick} patternTicks={patternTicks} height={gridH} view={view} />
            <StepCursor pxPerTick={pxPerTick} patternTicks={patternTicks} height={gridH} />
          </div>
        </div>
      </div>
      <div className="sr-only" role="status" aria-live="polite">{spoken}</div>

      <LanePane canvasRef={velRef} lane={lane} setLane={setLane} notes={stored} selected={selection.noteIds}
        tickAt={(clientX) => (clientX - velRef.current!.getBoundingClientRect().left + view.current.scrollX) / view.current.pxPerTick}
        reach={Math.max(9 / pxPerTick, Math.min(grid / 2, 24 / pxPerTick))}
        preview={(n) => { draft.current = n; redraw(); }} commit={setNotes} />
      {panel && <EditPanel panel={panel} set={setPanel} scope={scope} songKey={project.key} scaleName={project.scale} onApply={applyOpenPanel} onCancel={() => setPanel(null)} />}
    </div>
  );
}

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** the same notes, in whatever order */
function sameNotes(a: Note[], b: Note[]): boolean {
  if (a.length !== b.length) return false;
  const was = new Map(b.map((n) => [n.id, n]));
  return a.every((n) => { const m = was.get(n.id); return !!m && (m === n || JSON.stringify(m) === JSON.stringify(n)); });
}
const toggleOne = (notes: Note[], id: string, muted: boolean): Note[] => notes.map((n) => (n.id === id ? { ...n, muted } : n));

/** Single-key shortcuts, alive only while the roll is on screen. Esc in the middle of a drag drops the drag before anything else hears it. */
function KeyListener({ handler, escape }: { handler: React.RefObject<(e: KeyboardEvent) => void>; escape: () => boolean }) {
  const esc = useRef(escape);
  esc.current = escape;
  useEffect(() => {
    const h = (e: KeyboardEvent) => handler.current?.(e);
    const first = (e: KeyboardEvent) => { if (e.key === "Escape" && esc.current()) e.stopImmediatePropagation(); };
    window.addEventListener("keydown", first, true);
    window.addEventListener("keydown", h);
    return () => { window.removeEventListener("keydown", first, true); window.removeEventListener("keydown", h); };
  }, [handler]);
  return null;
}
