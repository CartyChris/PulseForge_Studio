/** Mouse, touch and keys on the step grid. Handlers are plain functions, so rows never redraw because a handler changed. */
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { useStudio } from "../../state/store";
import { trackLength } from "../../../shared/stepplay";
import { audition, copyRow, copySel, currentPattern, deleteSel, editRow, inSel, louder, moveRow, nudgeSel, oneStep, paintColumns, pasteAt, toggleStep } from "./actions";
import { paintSteps } from "../../../shared/patterntools";
import { useRack, type StepSel } from "./rack-store";

const rack = () => useRack.getState();
const cellOf = (target: EventTarget | null) => (target as Element | null)?.closest<HTMLElement>("[data-i]") ?? null;
const rowEl = (channelId: string) => document.querySelector<HTMLElement>(`.rack-row[data-ch="${CSS.escape(channelId)}"]`);

/** true while a stroke is going on: the view must not scroll under the hand */
export const stroke = { on: false };
/** the click that ends a press already acted on, and the menu event that belongs to a right-press we follow ourselves */
let clickDone = false, rightPress = false;

/** Column under x in a row, however far the pointer strays. */
function columnAt(grid: Element, x: number): number {
  const cells = grid.querySelectorAll("[data-i]");
  const a = cells[0]!.getBoundingClientRect();
  const pitch = cells.length > 1 ? cells[1]!.getBoundingClientRect().left - a.left : a.width;
  return Math.max(0, Math.min(cells.length - 1, Math.floor((x - a.left) / pitch)));
}
/** The channel whose row is at (or nearest to) y. */
function rowAt(y: number): string | null {
  let best: string | null = null, gap = Infinity;
  for (const el of document.querySelectorAll<HTMLElement>(".rack-row[data-ch]")) {
    const r = el.getBoundingClientRect(), d = Math.max(r.top - y, y - r.bottom, 0);
    if (d < gap) { gap = d; best = el.dataset.ch!; }
  }
  return best;
}
/** Follow one pointer until it lifts. */
export function follow(e: PointerEvent, move: (ev: globalThis.PointerEvent) => void, done?: (ev: globalThis.PointerEvent) => void): void {
  const id = e.pointerId;
  stroke.on = true;
  const onMove = (ev: globalThis.PointerEvent) => { if (ev.pointerId === id) move(ev); };
  const onUp = (ev: globalThis.PointerEvent) => {
    if (ev.pointerId !== id) return;
    stroke.on = false;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    done?.(ev);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
}

function openEditor(channelId: string, i: number, x: number, y: number, back: HTMLElement | null = null): void {
  const p = currentPattern();
  if (!p) return;
  const at = i % trackLength(p, channelId);
  const inside = inSel(rack().sel, channelId, at);
  if (!inside && !(p.steps[channelId] ?? []).some((s) => s.index === at)) toggleStep(channelId, at);
  if (!inside) rack().set({ sel: null });
  rack().set({ editor: { sel: inside ? rack().sel! : oneStep(channelId, at), x, y, back } });
}

export function gridPointerDown(e: PointerEvent<HTMLElement>): void {
  const cell = cellOf(e.target);
  const grid = e.currentTarget, channelId = grid.dataset.ch!;
  if (!cell || !e.isPrimary) return;
  const i = Number(cell.dataset.i);
  const { tool, sel } = rack();
  const selecting = e.button === 0 && (tool === "select" || e.shiftKey);
  if (e.pointerType === "touch" && !selecting) return; // a finger swipes the grid; its tap arrives as a click

  if (e.button === 2) { // right: still = the step editor, dragged = erase
    rightPress = true;
    let last = i, moved = false;
    follow(e, (ev) => {
      const at = columnAt(grid, ev.clientX);
      if (at === last) return;
      paintColumns(channelId, last, at, false);
      last = at; moved = true;
    }, (ev) => {
      setTimeout(() => { rightPress = false; }, 60);
      if (!moved && ev.type === "pointerup") openEditor(channelId, i, ev.clientX, ev.clientY);
    });
    return;
  }
  if (e.button !== 0 || (e.ctrlKey && !selecting)) return; // Ctrl-click is a right click on a Mac
  clickDone = true;
  const release = () => { setTimeout(() => { clickDone = false; }, 0); };

  if (selecting) {
    const p = currentPattern();
    if (!p) return;
    const from: StepSel = e.shiftKey && sel?.patternId === p.id ? { ...sel, chB: channelId, b: i } : { patternId: p.id, chA: channelId, chB: channelId, a: i, b: i };
    if (!e.shiftKey && inSel(sel, channelId, i) && sel!.a === sel!.b) { rack().set({ sel: null }); return release(); } // tap it again to let go
    rack().set({ sel: from });
    useStudio.getState().select({ channelId });
    follow(e, (ev) => {
      const next = { ...from, chB: rowAt(ev.clientY) ?? from.chB, b: columnAt(grid, ev.clientX) };
      const now = rack().sel;
      if (now?.b !== next.b || now.chB !== next.chB) rack().set({ sel: next });
    }, release);
    return;
  }
  if (e.altKey) return dragRow(e, channelId, true, release);

  if (sel) rack().set({ sel: null });
  const p = currentPattern();
  if (!p) return;
  const on = !(p.steps[channelId] ?? []).some((s) => s.index === i % trackLength(p, channelId));
  paintColumns(channelId, i, i, on);
  if (on) audition(channelId);
  let last = i;
  follow(e, (ev) => {
    const at = columnAt(grid, ev.clientX);
    if (at === last) return;
    paintColumns(channelId, last, at, on);
    last = at;
  }, release);
}

/** Drag a row onto another: put it there, or copy its steps there. `still` runs when it never moved. */
export function dragRow(e: PointerEvent, from: string, copy: boolean, done?: () => void, still?: () => void): void {
  const y0 = e.clientY;
  let to: string | null = null;
  follow(e, (ev) => {
    if (!to && Math.abs(ev.clientY - y0) < 6) return;
    const at = rowAt(ev.clientY) ?? from;
    if (at !== to) { to = at; rack().set({ drop: { from, to, copy } }); }
  }, (ev) => {
    rack().set({ drop: null });
    if (ev.type === "pointerup") {
      if (!to) still?.();
      else if (to !== from) (copy ? copyRow : moveRow)(from, to);
    }
    done?.();
  });
}

/** Taps, and clicks that no pointer made (a screen reader's "activate"). */
export function gridClick(e: MouseEvent<HTMLElement>): void {
  e.stopPropagation();
  const cell = cellOf(e.target);
  if (clickDone) { clickDone = false; return; }
  if (rack().tool === "select" && e.detail > 0) return; // the tap that ended a touch selection
  if (cell) toggleStep(e.currentTarget.dataset.ch!, Number(cell.dataset.i));
}
/** A mouse press must not take the keyboard: Space after a click still plays. */
export function gridMouseDown(e: MouseEvent<HTMLElement>): void {
  e.preventDefault();
  if (document.activeElement?.closest(".steps")) (document.activeElement as HTMLElement).blur();
}
export function gridContextMenu(e: MouseEvent<HTMLElement>): void {
  e.preventDefault();
  e.stopPropagation();
  const cell = cellOf(e.target);
  if (!cell || rightPress) return;
  const r = cell.getBoundingClientRect();
  const byKey = document.activeElement === cell;
  openEditor(e.currentTarget.dataset.ch!, Number(cell.dataset.i), byKey ? r.left : e.clientX, byKey ? r.bottom + 6 : e.clientY, byKey ? cell : null);
}

export function focusCell(channelId: string, i: number): void {
  rack().set({ focus: { ch: channelId, i } });
  rowEl(channelId)?.querySelector<HTMLElement>(`[data-i="${i}"]`)?.focus();
}
export function gridFocus(e: { target: EventTarget; currentTarget: HTMLElement }): void {
  const cell = cellOf(e.target), channelId = e.currentTarget.dataset.ch!;
  const f = rack().focus;
  if (cell && (f?.ch !== channelId || f.i !== Number(cell.dataset.i))) rack().set({ focus: { ch: channelId, i: Number(cell.dataset.i) } });
}

/** Keys that work on a selection, wherever it was made. */
function selectionKey(e: Pick<globalThis.KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">, sel: StepSel): boolean {
  const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
  if (mod && k === "c") copySel(sel);
  else if (mod && k === "x") { copySel(sel); deleteSel(sel); }
  else if (mod) return false;
  else if (k === "delete" || k === "backspace") deleteSel(sel);
  else if (e.altKey && (k === "arrowleft" || k === "arrowright")) nudgeSel(sel, k === "arrowright" ? 1 : -1);
  else return false;
  return true;
}

export function gridKeyDown(e: KeyboardEvent<HTMLElement>): void {
  const cell = cellOf(e.target), channelId = e.currentTarget.dataset.ch!;
  const p = currentPattern();
  if (!cell || !p) return;
  const i = Number(cell.dataset.i), len = p.lengthSteps;
  const at = i % trackLength(p, channelId);
  const { sel, clip } = rack();
  const target = inSel(sel, channelId, i) ? sel! : oneStep(channelId, at);
  const mod = e.metaKey || e.ctrlKey;
  const took = (() => {
    if (e.key === "Enter" || e.key === " ") { if (!e.repeat) toggleStep(channelId, i); return true; }
    if (e.key === "Escape" && sel) { rack().set({ sel: null }); return true; }
    if (selectionKey(e, target)) {
      if (e.altKey && target !== sel) { rack().set({ sel: null }); const to = i + (e.key === "ArrowRight" ? 1 : -1); if (to >= 0 && to < len) focusCell(channelId, to); }
      return true;
    }
    if (mod && e.key.toLowerCase() === "v" && clip) { pasteAt(channelId, i); return true; }
    if (mod || e.altKey) return false;
    if (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "_") { louder(target, e.key === "+" || e.key === "=" ? 0.05 : -0.05); return true; }
    const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1], Home: [-len, 0], End: [len, 0] }[e.key];
    if (!move) return false;
    const ids = useStudio.getState().project.channels.map((c) => c.id);
    const ch = ids[Math.max(0, Math.min(ids.length - 1, ids.indexOf(channelId) + move[1]!))]!;
    const to = Math.max(0, Math.min(len - 1, i + move[0]!));
    if (e.shiftKey) rack().set({ sel: sel?.patternId === p.id && inSel(sel, channelId, i) ? { ...sel, chB: ch, b: to } : { patternId: p.id, chA: channelId, a: i, chB: ch, b: to } });
    focusCell(ch, to);
    return true;
  })();
  if (took) { e.preventDefault(); e.stopPropagation(); }
}

/** The same keys while nothing in the grid has focus: a selection made with the mouse. Returns true if it was ours. */
export function rackKey(e: globalThis.KeyboardEvent): boolean {
  const { sel, clip, editor } = rack();
  if (editor || !sel || sel.patternId !== currentPattern()?.id) return false;
  if (e.key === "Escape") { rack().set({ sel: null }); return true; }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "v" && clip) { pasteAt(sel.chA, Math.min(sel.a, sel.b)); return true; }
  return !window.getSelection()?.toString() && selectionKey(e, sel);
}

/** Wipe a row's steps, keeping any parked past a short row's end. */
export const clearRow = (channelId: string): void => editRow(channelId, (steps, len) => paintSteps(steps, Array.from({ length: len }, (_, i) => i), false));
