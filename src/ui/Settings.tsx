/** The ⚙ button, and the look of the studio (theme, accent, size) as it is remembered. The window itself is in SettingsWindow.tsx,
 *  fetched when it is first opened. */
import { useEffect, useState } from "react";
import { useStudio } from "../state/store";
import { Icon } from "./shell/Icons";
import { later } from "./shell/later";
import { Portal } from "./shell/Portal";

const SettingsWindow = later<{ initial: Pane; onClose: () => void }>(() => import("./SettingsWindow").then((m) => m.SettingsWindow));

export const KEY = "pf_ui_prefs";
export const THEMES: { id: string; name: string; blurb: string; swatch: string }[] = [
  { id: "midnight", name: "Midnight", blurb: "Deep blue-black, the signature look", swatch: "linear-gradient(135deg, #0b0d16, #1a1f33)" },
  { id: "graphite", name: "Graphite", blurb: "Neutral studio grey", swatch: "linear-gradient(135deg, #111113, #2a2a2f)" },
  { id: "obsidian", name: "Obsidian", blurb: "True black, for OLED and dark rooms", swatch: "linear-gradient(135deg, #000, #141414)" },
  { id: "aurora", name: "Aurora", blurb: "Teal night with northern-light glow", swatch: "linear-gradient(135deg, #04100f, #10283a)" },
  { id: "dusk", name: "Dusk", blurb: "Warm plum, like a late session", swatch: "linear-gradient(135deg, #120a12, #2b1630)" },
];

export interface UiPrefs { accent: string; scale: number; reducedMotion: boolean; compact: boolean; theme: string; glass: boolean }
const asked = (what: string) => { try { return matchMedia(`(prefers-reduced-${what}: reduce)`).matches; } catch { return false; } };
/** until you choose here, what your computer is set to counts */
export const DEFAULTS: UiPrefs = { accent: "#ff6a3d", scale: 1, reducedMotion: asked("motion"), compact: false, theme: "midnight", glass: !asked("transparency") };

function hexToSoft(hex: string): string {
  return `${hex}33`; // 20% alpha for the "-soft" glow variables
}

/** Apply prefs to CSS variables + document. Called on load and on every change. */
export function applyUiPrefs(p: UiPrefs): void {
  const root = document.documentElement;
  root.style.setProperty("--ember", p.accent);
  root.style.setProperty("--ember-soft", hexToSoft(p.accent));
  root.dataset.theme = THEMES.some((t) => t.id === p.theme) ? p.theme : "midnight";
  root.classList.toggle("no-glass", !p.glass);
}

export function loadUiPrefs(): UiPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...DEFAULTS, ...JSON.parse(raw) } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

/** Call once at startup: restores saved accent/scale/motion before first paint of controls. */
export function initUiPrefs(): void {
  const p = loadUiPrefs();
  applyUiPrefs(p);
  const s = useStudio.getState();
  if (p.scale !== 1) s.setUiScale(p.scale);
  if (p.reducedMotion) s.setFlags({ reducedMotion: true });
}

export type Pane = "appearance" | "workspace" | "visuals" | "midi" | "data" | "access" | "about";
export function SettingsButton() {
  const [open, setOpen] = useState<Pane | null>(null);
  useEffect(() => {
    const h = (e: Event) => setOpen(((e as CustomEvent).detail as Pane) || "appearance");
    window.addEventListener("pf-settings", h);
    return () => window.removeEventListener("pf-settings", h);
  }, []);
  return (
    <>
      <button className="tbtn" title="Settings" aria-label="Settings" onClick={() => setOpen("appearance")}><Icon name="settings" size={15} /></button>
      {open && <Portal><SettingsWindow initial={open} onClose={() => setOpen(null)} /></Portal>}
    </>
  );
}
