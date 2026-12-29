/** Esc closes whatever was opened last: every window, menu and popup over the studio registers here while it is on
 *  screen. One listener that hears the key before the page's own shortcuts, so nothing underneath reacts to it. */
import { useLayoutEffect, useRef } from "react";

const open: Array<{ current: () => void }> = [];

function onKey(e: KeyboardEvent): void {
  if (e.key !== "Escape" || e.isComposing) return;
  // a number box with something typed in it takes the first Esc to put the old number back
  if ((e.target as Element | null)?.closest?.("[data-own-esc]")) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  open[open.length - 1]?.current();
}

export function useEscape(close: () => void, active = true): void {
  const latest = useRef(close);
  latest.current = close;
  useLayoutEffect(() => { // not useEffect: that runs a moment after the window can be seen, and an Esc in between was lost
    if (!active) return;
    if (!open.length) window.addEventListener("keydown", onKey, true);
    open.push(latest);
    return () => {
      open.splice(open.indexOf(latest), 1);
      if (!open.length) window.removeEventListener("keydown", onKey, true);
    };
  }, [active]);
}
