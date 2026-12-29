/**
 * Central studio state (Zustand): project + selection + UI + undo/redo.
 * Every project mutation goes through update()/dispatch(); the engine is synced
 * on each change and autosave runs on a debounce.
 */
import { create } from "zustand";
import type { Project, AudioAsset } from "../../shared/project";
import { createEmptyProject, newId } from "../../shared/project";
import type { DawCommand } from "../../shared/commands";
import { applyCommand } from "./commands";
import { engine } from "../engine/engine";
import { saveProject, pushRecent } from "../storage/projects";
import { continuesGesture, endGesture } from "./undo-gesture";
import { requestPersistentStorage } from "../storage/backup";

export type Tab =
  | "home" | "producer" | "connections" | "library"
  | "channel-rack" | "piano-roll" | "playlist" | "audio-editor" | "mixer"
  | "instrument" | "ai-assistant" | "sound-lab" | "recording" | "resources" | "visualizer";

/** Experience level — controls how much of the studio is visible at once (never what it can do). */
export type Level = "beginner" | "intermediate" | "expert";
export const LEVELS: Level[] = ["beginner", "intermediate", "expert"];
export const levelRank = (l: Level) => LEVELS.indexOf(l);

function loadLevel(): Level {
  try {
    const v = localStorage.getItem("pf_level");
    if (v === "beginner" || v === "intermediate" || v === "expert") return v;
  } catch {}
  return "beginner";
}
/** AI features on/off — off turns the studio into a pure beat-making/production app (per device). */
function loadAi(): boolean {
  try { return localStorage.getItem("pf_ai") !== "0"; } catch { return true; }
}
function loadTab(): Tab {
  try { if (localStorage.getItem("pf_onboarded") === "1") return "home"; } catch {}
  return "home";
}

export interface Selection {
  patternId: string | null;
  channelId: string | null;
  clipIds: string[];
  noteIds: string[];
  mixerChannelId: string | null;
  assetId: string | null;
  trackId: string | null;
}

export interface Toast {
  id: string;
  text: string;
  kind: "info" | "error" | "success";
}

/** Piano-roll tools (see src/ui/roll/tools.tsx) */
export type PrTool = "pencil" | "select" | "paint" | "knife" | "mute" | "slide";

interface StudioState {
  project: Project;
  projectLoaded: boolean;
  dirty: boolean;
  lastSavedAt: string | null;
  undoStack: Project[];
  redoStack: Project[];
  tab: Tab;
  selection: Selection;
  playing: boolean;
  positionTicks: number;
  recording: boolean;
  micActive: boolean;
  cloudActive: boolean;
  aiBusy: boolean;
  snap: string;
  playMode: "pattern" | "song";
  /** active piano-roll tool — in the store so keyboard shortcuts can switch it */
  prTool: PrTool;
  toasts: Toast[];
  zoom: { playlist: number; pianoRoll: number; audio: number };
  uiScale: number;
  reducedMotion: boolean;
  paletteOpen: boolean;
  level: Level;
  /** true until the user has picked a level once (drives the welcome screen) */
  needsOnboarding: boolean;

  setLevel(level: Level): void;
  /** AI features on (AI Producer, AI Chat, Sound Lab, Connect, prompts) or off (pure production) */
  aiEnabled: boolean;
  setAiEnabled(on: boolean): void;
  finishOnboarding(level: Level): void;
  setProject(project: Project, opts?: { resetUndo?: boolean }): void;
  update(fn: (p: Project) => Project, opts?: { undoable?: boolean }): void;
  dispatch(cmd: DawCommand): void;
  dispatchMany(cmds: DawCommand[]): boolean;
  undo(): void;
  redo(): void;
  setTab(tab: Tab): void;
  select(patch: Partial<Selection>): void;
  toast(text: string, kind?: Toast["kind"]): void;
  dismissToast(id: string): void;
  setTransportState(playing: boolean, positionTicks: number): void;
  setFlags(patch: Partial<Pick<StudioState, "recording" | "micActive" | "cloudActive" | "aiBusy" | "paletteOpen" | "reducedMotion">>): void;
  setSnap(snap: string): void;
  setPlayMode(mode: "pattern" | "song"): void;
  setPrTool(tool: PrTool): void;
  /** push an explicit undo snapshot (for gestures applied via non-undoable updates) */
  pushUndo(prev: Project): void;
  setZoom(view: keyof StudioState["zoom"], value: number): void;
  setUiScale(scale: number): void;
  save(manual?: boolean): Promise<void>;
  addAsset(asset: AudioAsset): void;
}

const MAX_UNDO = 80;
let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
let persistAsked = false;

export const useStudio = create<StudioState>((set, get) => ({
  project: createEmptyProject(),
  projectLoaded: false,
  dirty: false,
  lastSavedAt: null,
  undoStack: [],
  redoStack: [],
  tab: loadTab(),
  selection: { patternId: null, channelId: null, clipIds: [], noteIds: [], mixerChannelId: null, assetId: null, trackId: null },
  playing: false,
  positionTicks: 0,
  recording: false,
  micActive: false,
  cloudActive: false,
  aiBusy: false,
  snap: "step",
  playMode: "pattern",
  prTool: "pencil",
  toasts: [],
  zoom: { playlist: 0.12, pianoRoll: 1.5, audio: 1 },
  uiScale: 1,
  reducedMotion: false,
  paletteOpen: false,
  level: loadLevel(),
  aiEnabled: loadAi(),
  needsOnboarding: (() => { try { return localStorage.getItem("pf_onboarded") !== "1"; } catch { return false; } })(),

  setLevel(level) {
    try { localStorage.setItem("pf_level", level); } catch {}
    set({ level });
  },
  setAiEnabled(on) {
    try { localStorage.setItem("pf_ai", on ? "1" : "0"); } catch {}
    set({ aiEnabled: on });
  },
  finishOnboarding(level) {
    try { localStorage.setItem("pf_level", level); localStorage.setItem("pf_onboarded", "1"); } catch {}
    set({ level, needsOnboarding: false });
  },

  setProject(project, opts) {
    // leaving a song with edits newer than its last autosave: write them before it is replaced
    const prev = get();
    if (prev.dirty && prev.projectLoaded && prev.project.id !== project.id) {
      void saveProject(prev.project, { autosave: true })
        .catch(() => get().toast(`The last edits to "${prev.project.name}" could not be saved`, "error"));
    }
    if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null; }
    endGesture();
    void pushRecent(project.id).catch(() => {}); // the app reopens on the song you last had open
    set({
      project,
      projectLoaded: true,
      dirty: false,
      ...(opts?.resetUndo !== false ? { undoStack: [], redoStack: [] } : {}),
      selection: {
        patternId: project.patterns[0]?.id ?? null,
        channelId: project.channels[0]?.id ?? null,
        clipIds: [], noteIds: [],
        mixerChannelId: project.mixer.channels[0]?.id ?? null,
        assetId: null,
        trackId: project.tracks[0]?.id ?? null,
      },
    });
    engine.applyProject(project);
    engine.setPlayContext(get().playMode, project.patterns[0]?.id ?? null);
  },

  update(fn, opts) {
    const { project, undoStack } = get();
    const next = fn(project);
    if (next === project) return;
    set({
      project: next,
      dirty: true,
      ...(opts?.undoable !== false && !continuesGesture()
        ? { undoStack: [...undoStack.slice(-MAX_UNDO + 1), project], redoStack: [] }
        : {}),
    });
    engine.applyProject(next);
    scheduleAutosave(get);
  },

  dispatch(cmd) {
    try {
      get().update((p) => applyCommand(p, cmd));
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  dispatchMany(cmds) {
    const { project, undoStack } = get();
    try {
      let next = project;
      for (const cmd of cmds) next = applyCommand(next, cmd);
      set({ project: next, dirty: true, undoStack: [...undoStack.slice(-MAX_UNDO + 1), project], redoStack: [] });
      engine.applyProject(next);
      scheduleAutosave(get);
      return true;
    } catch (e) {
      get().toast(`Edit plan failed, nothing was applied: ${e}`, "error");
      return false;
    }
  },

  undo() {
    const { undoStack, redoStack, project } = get();
    const prev = undoStack[undoStack.length - 1];
    if (!prev) return;
    endGesture();
    set({ project: prev, undoStack: undoStack.slice(0, -1), redoStack: [...redoStack, project].slice(-MAX_UNDO), dirty: true });
    engine.applyProject(prev);
    scheduleAutosave(get);
  },
  redo() {
    const { undoStack, redoStack, project } = get();
    const next = redoStack[redoStack.length - 1];
    if (!next) return;
    endGesture();
    set({ project: next, redoStack: redoStack.slice(0, -1), undoStack: [...undoStack, project].slice(-MAX_UNDO), dirty: true });
    engine.applyProject(next);
    scheduleAutosave(get);
  },

  setTab: (tab) => set({ tab }),
  select(patch) {
    const selection = { ...get().selection, ...patch };
    set({ selection });
    engine.setPlayContext(get().playMode, selection.patternId);
  },
  setPlayMode(mode) {
    set({ playMode: mode });
    engine.setPlayContext(mode, get().selection.patternId);
  },
  setPrTool: (prTool) => set({ prTool }),
  pushUndo(prev) {
    if (continuesGesture()) return;
    set({ undoStack: [...get().undoStack.slice(-MAX_UNDO + 1), prev], redoStack: [], dirty: true });
    scheduleAutosave(get);
  },

  toast(text, kind = "info") {
    const id = newId("toast");
    set({ toasts: [...get().toasts.slice(-4), { id, text: text.slice(0, 300), kind }] });
    setTimeout(() => get().dismissToast(id), kind === "error" ? 8000 : 4000);
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),

  setTransportState: (playing, positionTicks) => set({ playing, positionTicks }),
  setFlags: (patch) => set(patch),
  setSnap: (snap) => set({ snap }),
  setZoom: (view, value) => set({ zoom: { ...get().zoom, [view]: value } }),
  setUiScale: (uiScale) => set({ uiScale }),

  async save(manual = false) {
    const { project } = get();
    try {
      const saved = await saveProject(project);
      // edits made while the save was writing must survive it: keep them, still unsaved, for the autosave
      const now = get().project;
      if (now === project) set({ project: saved, dirty: false, lastSavedAt: saved.modifiedAt });
      else if (now.id === project.id) set({ lastSavedAt: saved.modifiedAt });
      if (manual) {
        get().toast("Project saved", "success");
        // the first deliberate save asks the browser to keep our storage (no-op on desktop / if granted)
        if (!persistAsked) { persistAsked = true; void requestPersistentStorage(); }
      }
    } catch (e) {
      get().toast(`Save failed: ${e}`, "error");
    }
  },

  addAsset(asset) {
    get().update((p) => ({ ...p, assets: [...p.assets, asset] }));
  },
}));

let autosaveGet: (() => StudioState) | null = null;
let autosaveFailing = false;
function scheduleAutosave(get: () => StudioState, delayMs = 4000) {
  autosaveGet = get;
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => void flushAutosave(), delayMs);
}

/** Edits newer than the last autosave exist (closing now could lose up to ~4 s of work). */
export function isAutosavePending(): boolean {
  return autosaveTimer !== null;
}

/** Write the pending autosave now (tab hidden / window closing). */
export async function flushAutosave(): Promise<void> {
  if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null; }
  const s = autosaveGet?.();
  if (!s || !s.dirty || !s.projectLoaded) return;
  try {
    await saveProject(s.project, { autosave: true });
    autosaveFailing = false;
  } catch {
    // say it once, then keep trying: "autosaves" in the status bar must stay true
    if (!autosaveFailing) s.toast("Autosave isn't working: this device may be out of storage. Use Project menu → Back Up All Projects to keep your work", "error");
    autosaveFailing = true;
    if (autosaveGet && !autosaveTimer) scheduleAutosave(autosaveGet, 15_000);
  }
}

/**
 * Playhead position lives in its OWN tiny store so 60fps updates never re-render
 * the whole studio — only components that subscribe to it (playhead lines,
 * position display, step highlight) update per frame.
 */
export const usePlayhead = create<{ ticks: number; playing: boolean }>(() => ({ ticks: 0, playing: false }));

let rafStarted = false;
export function startTransportLoop(): void {
  if (rafStarted) return;
  rafStarted = true;
  const tick = () => {
    const pos = engine.positionTicks;
    const ph = usePlayhead.getState();
    if (ph.playing !== engine.playing || Math.abs(ph.ticks - pos) > 0.5) {
      usePlayhead.setState({ ticks: pos, playing: engine.playing });
    }
    const s = useStudio.getState();
    if (s.playing !== engine.playing) s.setTransportState(engine.playing, pos);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
