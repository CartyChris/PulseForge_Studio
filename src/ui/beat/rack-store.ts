/** What the rack is showing and holding, apart from the song itself: selected steps, tool, graph lane, clipboard. */
import { create } from "zustand";
import type { Channel, Step } from "../../../shared/project";
import type { LaneId } from "../../../shared/steplanes";

/** A block of steps: two corners, in any order. */
export interface StepSel { patternId: string; chA: string; chB: string; a: number; b: number }
export interface StepClip { width: number; rows: Step[][] }

const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };

interface RackState {
  sel: StepSel | null;
  tool: "draw" | "select";
  lane: LaneId;
  /** null = never touched: open from Intermediate up */
  graph: boolean | null;
  follow: boolean;
  clip: StepClip | null;
  /** the one step Tab lands on */
  focus: { ch: string; i: number } | null;
  editor: { sel: StepSel; x: number; y: number; back: HTMLElement | null } | null;
  /** row being dragged (`from`) and where it would go; `copy` = its steps, else the row itself */
  drop: { from: string; to: string; copy: boolean } | null;
  set(patch: Partial<Pick<RackState, "sel" | "tool" | "clip" | "focus" | "editor" | "drop">>): void;
  setLane(lane: LaneId): void;
  setGraph(on: boolean): void;
  setFollow(on: boolean): void;
}

export const useRack = create<RackState>((set) => ({
  sel: null, tool: "draw", clip: null, focus: null, editor: null, drop: null,
  lane: (read("pf_rack_lane") as LaneId | null) ?? "velocity",
  graph: read("pf_rack_graph") === null ? null : read("pf_rack_graph") === "1",
  follow: read("pf_rack_follow") !== "0",
  set: (patch) => set(patch),
  setLane: (lane) => { write("pf_rack_lane", lane); set({ lane }); },
  setGraph: (graph) => { write("pf_rack_graph", graph ? "1" : "0"); set({ graph }); },
  setFollow: (follow) => { write("pf_rack_follow", follow ? "1" : "0"); set({ follow }); },
}));

/** Rows a selection covers, top to bottom. */
export function selRows(sel: StepSel, channels: readonly Pick<Channel, "id">[]): string[] {
  const a = channels.findIndex((c) => c.id === sel.chA), b = channels.findIndex((c) => c.id === sel.chB);
  return a < 0 || b < 0 ? [] : channels.slice(Math.min(a, b), Math.max(a, b) + 1).map((c) => c.id);
}
export const selSpan = (sel: StepSel): [number, number] => [Math.min(sel.a, sel.b), Math.max(sel.a, sel.b)];

/** How many times a row has drawn itself, so a test can show that one edit redraws one row. */
export const renderCount = { rows: 0 };
