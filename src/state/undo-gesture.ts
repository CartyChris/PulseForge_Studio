/**
 * One gesture, one undo. A slider drag or a paint stroke fires dozens of edits; without this each was
 * its own undo step, so a single long drag could push every earlier edit out of the history.
 *
 * Merged: edits made while the same pointer stays down, and edits from the same slider that follow
 * each other closely (arrow keys, or a touch drag the browser has taken over).
 */
const PAUSE_MS = 800;
let press: object | null = null;
let slider: { el: EventTarget; at: number } | null = null;
let last: { by: unknown; at: number } = { by: null, at: 0 };

export const pressStart = (): void => { press = {}; };
export const pressEnd = (): void => { press = null; };
export const sliderInput = (el: EventTarget, now = Date.now()): void => { slider = { el, at: now }; };

if (typeof window !== "undefined") {
  const on = (type: string, fn: (e: Event) => void) => window.addEventListener(type, fn, { capture: true, passive: true });
  on("pointerdown", pressStart);
  on("pointerup", pressEnd);
  on("pointercancel", pressEnd);
  on("input", (e) => { if ((e.target as HTMLInputElement | null)?.type === "range") sliderInput(e.target!); });
}

/** Call for every undoable edit: true = it continues the gesture whose starting point is already on the undo stack. */
export function continuesGesture(now = Date.now()): boolean {
  const by = press ?? (slider && now - slider.at < 100 ? slider.el : null);
  const same = by !== null && by === last.by && (by === press || now - last.at < PAUSE_MS);
  last = { by, at: now };
  return same;
}

/** After an undo, redo or project switch the next edit always starts its own step. */
export const endGesture = (): void => { last = { by: null, at: 0 }; };
