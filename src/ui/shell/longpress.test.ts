import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { installLongPress, withinSlop, LONG_PRESS_MS } from "./longpress";

// Minimal DOM stand-ins on Node's EventTarget: enough to drive the real listeners.
class FakeEl extends EventTarget { closest() { return null; } }
class FakeMouseEvent extends Event {
  clientX: number; clientY: number; button: number;
  constructor(type: string, init: MouseEventInit = {}) { super(type, init); this.clientX = init.clientX ?? 0; this.clientY = init.clientY ?? 0; this.button = init.button ?? 0; }
}
function pe(type: string, target: EventTarget, x: number, y: number, pointerType = "touch") {
  const e = new Event(type, { bubbles: true, cancelable: true }) as Event & Record<string, unknown>;
  Object.assign(e, { pointerType, isPrimary: true, pointerId: 1, clientX: x, clientY: y, screenX: x, screenY: y });
  Object.defineProperty(e, "target", { value: target });
  return e;
}

describe("long-press → contextmenu (touch)", () => {
  beforeAll(() => { (globalThis as Record<string, unknown>).MouseEvent = FakeMouseEvent; });
  afterEach(() => { vi.useRealTimers(); });

  function rig() {
    vi.useFakeTimers();
    const doc = new EventTarget() as unknown as Document;
    const el = new FakeEl();
    const menus: FakeMouseEvent[] = [];
    el.addEventListener("contextmenu", (e) => menus.push(e as FakeMouseEvent));
    const stop = installLongPress(doc);
    const fire = (e: Event) => doc.dispatchEvent(e);
    return { doc, el, menus, stop, fire };
  }

  it("a held, still finger opens the context menu at the touch point", () => {
    const { el, menus, fire, stop } = rig();
    fire(pe("pointerdown", el, 100, 200));
    vi.advanceTimersByTime(LONG_PRESS_MS + 5);
    expect(menus.length).toBe(1);
    const m = menus[0]!;
    expect([m.clientX, m.clientY, m.button]).toEqual([100, 200, 2]);
    stop();
  });

  it("a quick tap does not (negative control)", () => {
    const { el, menus, fire, stop } = rig();
    fire(pe("pointerdown", el, 100, 200));
    vi.advanceTimersByTime(150);
    fire(pe("pointerup", el, 100, 200));
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(menus.length).toBe(0);
    stop();
  });

  it("dragging or scrolling cancels it", () => {
    const { el, menus, fire, stop } = rig();
    fire(pe("pointerdown", el, 100, 200));
    fire(pe("pointermove", el, 130, 200));
    vi.advanceTimersByTime(LONG_PRESS_MS + 5);
    expect(menus.length).toBe(0);
    stop();
  });

  it("mouse right-click paths are left alone", () => {
    const { el, menus, fire, stop } = rig();
    fire(pe("pointerdown", el, 100, 200, "mouse"));
    vi.advanceTimersByTime(LONG_PRESS_MS + 5);
    expect(menus.length).toBe(0);
    stop();
  });

  it("swallows the click that follows the release, but only that one", () => {
    const { doc, el, fire, stop } = rig();
    let clicks = 0;
    el.addEventListener("click", () => clicks++);
    fire(pe("pointerdown", el, 5, 5));
    vi.advanceTimersByTime(LONG_PRESS_MS + 5);
    fire(pe("pointerup", el, 5, 5));
    // a click dispatched at the document in capture is killed before reaching el's listener path
    const c1 = new Event("click", { bubbles: true, cancelable: true });
    doc.dispatchEvent(c1);
    expect(c1.defaultPrevented).toBe(true);
    const c2 = new Event("click", { bubbles: true, cancelable: true });
    doc.dispatchEvent(c2);
    expect(c2.defaultPrevented).toBe(false);
    expect(clicks).toBe(0);
    stop();
  });

  it("slop is measured as distance", () => {
    expect(withinSlop({ x: 0, y: 0 }, { x: 6, y: 7 })).toBe(true);
    expect(withinSlop({ x: 0, y: 0 }, { x: 8, y: 8 })).toBe(false);
  });
});
