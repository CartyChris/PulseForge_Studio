/** The piano roll's tools: icon, key, mouse cursor. */
import type { ReactNode } from "react";
import type { PrTool } from "../../state/store";

export const TOOLS: Array<{ id: PrTool; label: string; key: string; tip: string; path: string; /** hot spot of the mouse cursor */ at: [number, number] }> = [
  { id: "pencil", label: "Pencil", key: "P", tip: "Click to add a note, drag to move, drag its right edge to change the length", path: "M3 17l1-4L14 3l3 3L7 16l-4 1zM12 5l3 3", at: [3, 17] },
  { id: "select", label: "Select", key: "B", tip: "Drag a box around notes. ⇧ adds to the selection", path: "M3 3h4M10 3h3M17 3v4M17 10v3M17 17h-4M10 17H7M3 17v-4M3 10V7", at: [10, 10] },
  { id: "paint", label: "Paint", key: "D", tip: "Drag to lay down a row of notes on the grid", path: "M17 3L9 11M9 11c-3-1-5 1-5 3 0 1-1 2-2 2 4 2 9 1 9-3 0-1-1-2-2-2z", at: [3, 16] },
  { id: "knife", label: "Knife", key: "K", tip: "Click a note or drag a line across notes to cut them", path: "M3 17L15 3c2 2 2 5 0 7l-4 3M3 17l5-1 3-3-3-3", at: [3, 17] },
  { id: "mute", label: "Mute", key: "X", tip: "Click or drag over notes to silence them, again to bring them back", path: "M3 8h3l4-4v12l-4-4H3zM13 8l4 4M17 8l-4 4", at: [10, 10] },
  { id: "slide", label: "Slide", key: "S", tip: "Draw a slide note: the notes already sounding glide to its pitch", path: "M3 15c5 0 5-10 14-10M17 5l-4-2M17 5l-3 3", at: [3, 15] },
];

export function ToolIcon({ path }: { path: string }): ReactNode {
  return <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>;
}

/** A mouse cursor drawn like the tool's button (white with a dark edge, so it shows on any note). */
export function toolCursor(id: PrTool): string {
  const t = TOOLS.find((x) => x.id === id)!;
  if (id === "select") return "default";
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='22' height='22' viewBox='0 0 20 20' fill='none' stroke-linecap='round' stroke-linejoin='round'><path d='${t.path}' stroke='black' stroke-width='4'/><path d='${t.path}' stroke='white' stroke-width='1.8'/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${t.at[0]} ${t.at[1]}, crosshair`;
}
