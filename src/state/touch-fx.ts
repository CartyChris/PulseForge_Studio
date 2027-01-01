/** The touch effects pad: which effect, where the finger is, held or latched, and recording what you play with it. */
import { create } from "zustand";
import { engine } from "../engine/engine";
import { MAX_TAKE_SEC, TOUCH_MODES, type TouchMode } from "../engine/touch-fx";
import { assetFromChannelData } from "../audio/assets";
import type { AudioAsset } from "../../shared/project";
import { useStudio } from "./store";

interface TouchState {
  open: boolean;
  mode: TouchMode;
  /** 0..1 from the left and from the bottom */
  x: number;
  y: number;
  on: boolean;
  /** stays on when the finger leaves the pad */
  latch: boolean;
  ready: "no" | "loading" | "yes" | "unsupported";
  /** seconds recorded so far, or null */
  rec: number | null;
  saving: boolean;
  /** the last recording */
  take: AudioAsset | null;
}
const KEY = "pf_touch_fx";
const savedMode = (): TouchMode => { try { const m = localStorage.getItem(KEY); if (TOUCH_MODES.some((t) => t.id === m)) return m as TouchMode; } catch {} return "filter"; };

export const useTouchFx = create<TouchState>(() => ({ open: false, mode: savedMode(), x: 0.5, y: 0.5, on: false, latch: false, ready: "no", rec: null, saving: false, take: null }));
const get = useTouchFx.getState, set = useTouchFx.setState;

export async function openTouchFx(): Promise<void> {
  set({ open: true });
  if (get().ready === "yes" || get().ready === "loading") return;
  set({ ready: "loading" });
  await engine.init().catch(() => {});
  set({ ready: (await engine.touch.load()) ? "yes" : "unsupported" });
}
export function closeTouchFx(): void {
  letGo(true);
  if (get().rec !== null) void stopTake();
  set({ open: false, latch: false });
}
export const toggleTouchFx = (): void => { if (get().open) closeTouchFx(); else void openTouchFx(); };

export function touchDown(x: number, y: number): void {
  if (get().ready !== "yes") return;
  set({ on: true, x, y });
  engine.touch.press(get().mode, x, y);
}
export function touchMove(x: number, y: number): void {
  set({ x, y });
  if (get().on) engine.touch.move(x, y);
}
/** the finger left the pad; `all` also lets go of an effect that is held on */
export function letGo(all = false): void {
  if (!get().on || (get().latch && !all)) return;
  set({ on: false });
  engine.touch.release();
}
export function setTouchMode(mode: TouchMode): void {
  set({ mode });
  try { localStorage.setItem(KEY, mode); } catch {}
  if (get().on) engine.touch.press(mode, get().x, get().y);
}
export function setLatch(latch: boolean): void {
  set({ latch });
  if (!latch) letGo(true);
}

let counting: ReturnType<typeof setInterval> | null = null;
/** the song being recorded: a take belongs to it and to no other */
let source = "";
/** Record everything that leaves the master, effects included. Starts the music if it isn't running. */
export async function startTake(): Promise<void> {
  if (get().ready !== "yes" || get().rec !== null || get().saving) return;
  engine.touch.startTake();
  source = useStudio.getState().project.id;
  set({ rec: 0, take: null });
  counting = setInterval(() => { const sec = engine.touch.recordedSec; set({ rec: sec }); if (sec >= MAX_TAKE_SEC - 2) void stopTake(); }, 250);
  if (!engine.playing) await engine.play();
}
export async function stopTake(): Promise<void> {
  if (get().rec === null) return;
  if (counting) { clearInterval(counting); counting = null; }
  set({ rec: null, saving: true });
  const studio = useStudio.getState(), from = source;
  try {
    const sound = await engine.touch.stopTake();
    if (!sound.length || !sound.some((c) => c.some((v) => Math.abs(v) > 1e-4))) { studio.toast("Nothing was playing, so there is nothing to keep"); return; }
    const many = studio.project.assets.filter((a) => a.name.startsWith("Performance ")).length;
    const take = await assetFromChannelData(`Performance ${many + 1}`, sound, engine.status().sampleRate, "render", { tags: ["performance"] });
    const now = useStudio.getState();
    if (now.project.id === from) now.addAsset(take);
    else now.toast(`You opened another song, so ${take.name} isn't in either one. Save WAV keeps it`, "info");
    set({ take });
  } catch (e) {
    studio.toast(`The recording could not be kept: ${e instanceof Error ? e.message : e}`, "error");
  } finally { set({ saving: false }); }
}
// another song opened: what was recorded so far ends here
useStudio.subscribe((s, was) => { if (s.project.id !== was.project.id && get().rec !== null) void stopTake(); });
