/** "Listening through: phone speaker": says on every page that what you hear isn't the plain mix. Also owns the X key (not on Melody)
 *  and the one-time warning when the audio can't keep up. */
import { useEffect } from "react";
import { engine } from "../../engine/engine";
import { masterMeter } from "../../engine/master-meter";
import { monitorWords, useMonitor } from "../../engine/monitor";
import { setReferencePlay, toggleReference, useReference } from "../../engine/reference";
import { keyIsTaken } from "../../keys";
import { useStudio } from "../../state/store";
import { Icon } from "../shell/Icons";
import { Portal } from "../shell/Portal";

let warned = false;

export function MonitorChip() {
  const words = monitorWords(useMonitor());
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "x" || useStudio.getState().tab === "piano-roll" /* X mutes notes there */ || document.querySelector(".modal-backdrop") || e.repeat || e.metaKey || e.ctrlKey || e.altKey || keyIsTaken(document.activeElement as HTMLElement | null, e.key)) return;
      void toggleReference();
    };
    window.addEventListener("keydown", key);
    masterMeter.onStruggling = () => {
      if (warned) return;
      warned = true;
      useStudio.getState().toast("Audio is struggling. Settings → Workspace → Playback can give it more time");
    };
    engine.onBroken = () => useStudio.getState().toast("Something in this song keeps breaking the sound, so playback stopped. Try switching off the last effect or sample you added", "error");
    return () => { window.removeEventListener("keydown", key); masterMeter.onStruggling = null; engine.onBroken = null; };
  }, []);
  if (!words) return null;
  return (
    <Portal>
      <button className="monitor-chip" onClick={() => { if (useReference.getState().alone) setReferencePlay({ alone: false }); useMonitor.getState().clear(); }} title="Back to the plain mix. Exports always use the plain mix." aria-label={`Listening through: ${words}. Back to normal`}>
        <Icon name="headphones" size={14} /><span>Listening through: <b>{words}</b></span><Icon name="close" size={13} />
      </button>
    </Portal>
  );
}
