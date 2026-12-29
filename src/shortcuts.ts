/** Every keyboard shortcut in one table: the help sheet is drawn from it, and shortcuts.test.ts fails when two of
 *  them want the same key on the same page. The keys themselves are handled in keyboard.ts, the pages and state/live.ts. */
import type { Tab } from "./state/store";

export interface Shortcut {
  /** as printed */
  keys: string;
  what: string;
  /** the presses it takes. "selection:" = only with something selected, "grid:" = only while the grid has the focus:
   *  those come before the plain key, which then does nothing */
  takes: string[];
  /** pages where this key means something else */
  not?: Tab[];
}
export interface ShortcutGroup { name: string; pages: Tab[] | "all" | "typing"; list: Shortcut[] }

const s = (keys: string, what: string, takes: string[], not?: Tab[]): Shortcut => ({ keys, what, takes, not });
const copyPaste = (what: string) => s("⌘C / ⌘V", `Copy ${what}, paste at the playhead`, ["mod+c", "mod+v"]);

export const SHORTCUTS: ShortcutGroup[] = [
  { name: "Everywhere", pages: "all", list: [
    s("Space", "Play / pause", ["space"]), s("Home", "Back to the start", ["home"]),
    s("← / →", "Move the playhead by a beat", ["left", "right"], ["visualizer", "live"]),
    s("L", "Loop region on / off", ["l"]), s("M", "Metronome", ["m"]),
    s("R", "Record (on Melody with a keyboard on: record notes)", ["r"], ["live"]), s("N", "Typing keyboard on / off", ["n"]),
    s("X", "Your song / the reference track", ["x"], ["piano-roll"]),
    s("⌘Z / ⌘⇧Z", "Undo / redo", ["mod+z", "mod+shift+z"]), s("⌘S", "Save now", ["mod+s"]),
    s("⌘K", "Search every action", ["mod+k"]), s("⌥1 … ⌥9", "Jump to a section", Array.from({ length: 9 }, (_, i) => `alt+${i + 1}`)),
    s("Esc", "Close what is open on top, or let go of the selection", ["escape"]), s("?", "This help", ["?"]),
  ] },
  { name: "Typing keyboard on (these win over every other letter)", pages: "typing", list: [
    s("A W S E D … ;", "Play notes, or pads on a drum", ["a", "w", "s", "e", "d", "f", "t", "g", "y", "h", "u", "j", "k", "o", "l", "p", ";"]),
    s("Z / X", "Octave down / up", ["z", "x"]), s("C / V", "Softer / louder", ["c", "v"]),
  ] },
  { name: "Beat", pages: ["channel-rack"], list: [
    s("1 … 8", "Play the pads", ["1", "2", "3", "4", "5", "6", "7", "8"]),
    s("← → ↑ ↓", "Move through the grid (Tab to it first)", ["grid:left", "grid:right", "grid:up", "grid:down"]),
    s("Enter", "Step on / off", ["grid:enter"]), s("+ / −", "Louder / softer step", ["grid:+", "grid:-"]),
    s("⇧ arrows", "Select steps", ["grid:shift+left", "grid:shift+right", "grid:shift+up", "grid:shift+down"]),
    s("⌥← / ⌥→", "Nudge the timing of selected steps", ["selection:alt+left", "selection:alt+right"]),
    s("⌘C / ⌘X / ⌘V", "Copy, cut, paste steps", ["selection:mod+c", "selection:mod+x", "selection:mod+v"]), s("Delete", "Clear the selected steps", ["selection:delete"]),
  ] },
  { name: "Melody", pages: ["piano-roll"], list: [
    s("P / B", "Pencil / select", ["p", "b"]), s("D · K · X · S", "Paint · knife · mute · slide", ["d", "k", "x", "s"]),
    s("Q / ⇧Q", "Quantize / with settings", ["q", "shift+q"]), s("G", "Glue touching notes", ["g"]),
    s("F / ⇧F", "Fit the pattern / the selection", ["f", "shift+f"]), s("+ / −", "Zoom", ["+", "-"]),
    s("← → ↑ ↓", "Move the selected notes", ["selection:left", "selection:right", "selection:up", "selection:down"]), s("⇧↑ / ⇧↓", "Selected notes an octave up / down", ["selection:shift+up", "selection:shift+down"]),
    s("⌘A", "Select all notes", ["mod+a"]), s("⌘D", "Duplicate", ["mod+d"]), copyPaste("notes"), s("Delete", "Delete the selected notes", ["selection:delete"]),
    s("Enter on the grid", "Add or pick up a note; arrows move, ⇧← ⇧→ resize", ["grid:enter", "grid:left", "grid:right", "grid:up", "grid:down"]),
    s(". / ⌫", "Rest / step back, while step input is on", [".", "backspace"]),
  ] },
  { name: "Live", pages: ["live"], list: [
    s("1 … 9", "Start a scene", ["1", "2", "3", "4", "5", "6", "7", "8", "9"]), s("0", "Stop every column", ["0"]),
    s("Q W E R T Y U I", "Start that column in the marked scene", [..."qwertyui"]), s("⇧Q … ⇧I", "Stop that column", [..."qwertyui"].map((k) => `shift+${k}`)),
    s("↑ / ↓", "Mark the scene above / below", ["up", "down"]),
  ] },
  { name: "Song", pages: ["playlist"], list: [
    s("B / S", "Select / split tool", ["b", "s"]), s("+ / −", "Zoom", ["+", "-"]), s(", / .", "Previous / next marker or section", [",", "."]), s("← / →", "Nudge the selected clips", ["selection:left", "selection:right"]),
    s("⌘A", "Select all clips", ["mod+a"]), s("⌘D", "Duplicate", ["mod+d"]), copyPaste("clips"), s("Delete", "Delete the selected clips", ["selection:delete"]),
  ] },
  { name: "Sample", pages: ["audio-editor"], list: [s("+ / −", "Zoom", ["+", "-"])] },
  { name: "Visualizer", pages: ["visualizer"], list: [
    s("← / →", "Previous / next scene", ["left", "right"]), s("F · H · A", "Full screen · hide the controls · auto scenes", ["f", "h", "a"]), s("1 … 8", "Play the pads", ["1", "2", "3", "4", "5", "6", "7", "8"]),
  ] },
];

/** Keys that would do two things on this page. */
export function clashes(page: Tab): string[] {
  const seen = new Map<string, string>(), out: string[] = [];
  for (const g of SHORTCUTS) {
    if (g.pages !== "all" && !(g.pages !== "typing" && g.pages.includes(page))) continue;
    for (const x of g.list) if (!x.not?.includes(page)) for (const key of x.takes) {
      if (seen.has(key)) out.push(`${key}: ${seen.get(key)} / ${x.what}`);
      seen.set(key, x.what);
    }
  }
  return out;
}
