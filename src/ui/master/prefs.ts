/** Master panel choices, remembered on this device. */
import { create } from "zustand";
import { TARGETS, type TargetId } from "../../engine/mix-check";

interface MasterPrefs { open: boolean; target: TargetId; custom: number }
const KEY = "pf_master_panel";

function load(): MasterPrefs {
  const fresh: MasterPrefs = { open: typeof window !== "undefined" && window.innerWidth > 760 && window.innerHeight >= 1000, // on a laptop it would push the faders off the screen
    target: "streaming", custom: -11 };
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<MasterPrefs>;
    return {
      open: typeof v.open === "boolean" ? v.open : fresh.open,
      target: v.target === "custom" || (typeof v.target === "string" && Object.hasOwn(TARGETS, v.target)) ? v.target : fresh.target,
      custom: typeof v.custom === "number" && v.custom >= -30 && v.custom <= -4 ? v.custom : fresh.custom,
    };
  } catch { return fresh; }
}

export const useMasterPrefs = create<MasterPrefs & { set(p: Partial<MasterPrefs>): void }>((set, get) => ({
  ...load(),
  set(p) {
    set(p);
    const { open, target, custom } = get();
    try { localStorage.setItem(KEY, JSON.stringify({ open, target, custom })); } catch { /* private mode */ }
  },
}));
export const targetLufs = (p: Pick<MasterPrefs, "target" | "custom">): number => (p.target === "custom" ? p.custom : TARGETS[p.target].lufs);
