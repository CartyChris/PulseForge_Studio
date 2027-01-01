/** The way into the touch effects pad; the pad itself (TouchFx.tsx) is fetched when it is first opened. */
import { toggleTouchFx, useTouchFx } from "../../state/touch-fx";
import { Icon } from "../shell/Icons";
import { later } from "../shell/later";

const TouchFxPanel = later<{ onClose?: () => void }>(() => import("./TouchFx").then((m) => m.TouchFxPanel));

export function TouchFxHost() {
  return useTouchFx((s) => s.open) ? <TouchFxPanel onClose={toggleTouchFx} /> : null;
}

export function TouchFxButton() {
  const open = useTouchFx((s) => s.open);
  return (
    <button className={`btn small ${open ? "on primary" : ""}`} aria-pressed={open} onClick={toggleTouchFx}
      title="Touch effects: filter, stutter, echo, tape stop and more on the whole beat, played with a finger or the mouse">
      <Icon name="sliders" size={13} /> Touch FX</button>
  );
}
