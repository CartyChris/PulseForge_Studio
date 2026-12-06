/**
 * Press-and-hold = right-click on touch screens.
 *
 * iOS Safari never fires `contextmenu` for a long press on ordinary elements, so every
 * right-click feature (step velocity/timing, clip menu, effect bypass, send removal) was
 * unreachable on iPhone. A held, still finger now dispatches a `contextmenu` event at the
 * touch point; the click that follows the release is swallowed so the tap action
 * (e.g. toggling a step) doesn't also run.
 */

export const LONG_PRESS_MS = 480;
export const LONG_PRESS_SLOP_PX = 10;

/** True if a finger that went down at a and is now at b still counts as "held still". */
export function withinSlop(a: { x: number; y: number }, b: { x: number; y: number }, slop = LONG_PRESS_SLOP_PX): boolean {
  return Math.hypot(b.x - a.x, b.y - a.y) <= slop;
}

/** Elements where a long press should stay native (text editing, sliders, links). */
function nativeTarget(el: Element | null): boolean {
  return !!el?.closest("input, textarea, select, [contenteditable='true'], a[href], .no-longpress");
}

export function installLongPress(doc: Document = document): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let start = { x: 0, y: 0 };
  let pointerId = -1;
  let fired = false;

  const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };

  const swallowNextClick = () => {
    const kill = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
    doc.addEventListener("click", kill, { capture: true, once: true });
    // if no click comes (e.g. finger moved off), drop the trap shortly after
    setTimeout(() => doc.removeEventListener("click", kill, { capture: true }), 600);
  };

  const onDown = (e: PointerEvent) => {
    if (e.pointerType !== "touch" || !e.isPrimary) return;
    const target = e.target as Element | null;
    if (!target || nativeTarget(target)) return;
    cancel();
    fired = false;
    pointerId = e.pointerId;
    start = { x: e.clientX, y: e.clientY };
    const { clientX, clientY, screenX, screenY } = e;
    timer = setTimeout(() => {
      timer = null;
      fired = true;
      const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, composed: true, clientX, clientY, screenX, screenY, button: 2, buttons: 2 });
      target.dispatchEvent(ev);
      (navigator as Navigator & { vibrate?: (ms: number) => boolean }).vibrate?.(12);
    }, LONG_PRESS_MS);
  };
  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== pointerId || !timer) return;
    if (!withinSlop(start, { x: e.clientX, y: e.clientY })) cancel();
  };
  const onUp = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    cancel();
    if (fired) { fired = false; swallowNextClick(); }
  };
  // a real contextmenu (Android Chrome fires one) wins: don't fire ours too
  const onNativeMenu = (e: Event) => { if (e.isTrusted) cancel(); };

  doc.addEventListener("pointerdown", onDown, { capture: true, passive: true });
  doc.addEventListener("pointermove", onMove, { capture: true, passive: true });
  doc.addEventListener("pointerup", onUp, { capture: true, passive: true });
  doc.addEventListener("pointercancel", onUp, { capture: true, passive: true });
  doc.addEventListener("contextmenu", onNativeMenu, { capture: true });
  return () => {
    cancel();
    doc.removeEventListener("pointerdown", onDown, { capture: true });
    doc.removeEventListener("pointermove", onMove, { capture: true });
    doc.removeEventListener("pointerup", onUp, { capture: true });
    doc.removeEventListener("pointercancel", onUp, { capture: true });
    doc.removeEventListener("contextmenu", onNativeMenu, { capture: true });
  };
}
