/**
 * Central studio state (Zustand): project + selection + UI + undo/redo.
 * Every project mutation goes through update()/dispatch(); the engine is synced
 * on each change and autosave runs on a debounce.
 */
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { Project, AudioAsset } from "../../shared/project";
import { createEmptyProject, newId } from "../../shared/project";
import type { DawCommand } from "../../shared/commands";
import { applyCommand } from "./commands";
import { engine } from "../engine/engine";
import { claimProject, OpenElsewhereError, saveProject, pushRecent } from "../storage/projects";
import { recordVersion, type VersionMeta } from "../storage/versions";
import { removedCount, stepLabel } from "../../shared/project-diff";
import { ensureProjectAssetsLoaded } from "../audio/assets";
import { continuesGesture, endGesture } from "./undo-gesture";
import { requestPersistentStorage } from "../storage/backup";
import { plainError } from "./plain-error";

export type Tab =
  | "home" | "producer" | "connections" | "library"
  | "channel-rack" | "piano-roll" | "playlist" | "audio-editor" | "mixer"
  | "instrument" | "ai-assistant" | "sound-lab" | "recording" | "resources" | "visualizer" | "live";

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
/** After the next reload, open on this page instead of Home (once). */
export const reopenOn = (tab: Tab): void => { try { sessionStorage.setItem("pf_reopen", tab); } catch {} };
function loadTab(): Tab {
  try {
    const tab = sessionStorage.getItem("pf_reopen");
    sessionStorage.removeItem("pf_reopen");
    if (tab) return tab as Tab;
  } catch {}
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
  /** `label` names what is about to happen ("Auto-mix"): the version history keeps the song as it was right before it */
  dispatchMany(cmds: DawCommand[], label?: string): boolean;
  undo(): void;
  redo(): void;
  /** go to any step of the undo history: 0 = the oldest, undoStack.length = where you are now */
  jumpTo(step: number): void;
  /** this song was opened in another tab after this one: nothing can be edited or saved here until you choose */
  openElsewhere: boolean;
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

/** This tab, for "who may save this song". */
const TAB = newId("tab");
const channel = typeof window !== "undefined" && typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("pulseforge-open-songs") : null;
if (channel) channel.onmessage = (e: MessageEvent<{ id?: string; tab?: string; freed?: boolean }>) => {
  const s = useStudio.getState();
  if (!s.projectLoaded || e.data?.id !== s.project.id || e.data.tab === TAB) return;
  if (!e.data.freed) return loseSong();
  if (!s.openElsewhere) return;
  void claimProject(s.project.id, TAB).catch(() => {});
  useStudio.setState({ openElsewhere: false });
  if (s.dirty) scheduleAutosave(useStudio.getState);
};
/** A tab that only looked at a song (opening a link starts on your last one) gives it back when it leaves it, so the tab you work in isn't locked for nothing. */
function giveBack(s: StudioState): void {
  if (s.projectLoaded && !s.openElsewhere && !s.dirty && !s.undoStack.length && !s.redoStack.length) channel?.postMessage({ id: s.project.id, tab: TAB, freed: true });
}
if (typeof window !== "undefined") window.addEventListener("pagehide", () => giveBack(useStudio.getState()));

/** The song now belongs to another tab. What this tab had goes into the version history, never over the other tab's work. */
function loseSong(): void {
  const s = useStudio.getState();
  if (s.openElsewhere) return;
  if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null; }
  useStudio.setState({ openElsewhere: true });
  if (s.dirty) void recordVersion(s.project, { kind: "before", label: "Edits from another tab" }).catch(() => {});
}

const AUTO_VERSION_MS = 5 * 60_000;
/** the last version of the open song, so the timed ones come only after five minutes of work */
let lastVersion = { id: "", at: 0 };
/** Keep the song as it is right now in its version history. Never gets in the way: a failure is only reported when asked for. */
export function keepVersion(kind: VersionMeta["kind"], label = "", project = useStudio.getState().project): Promise<VersionMeta> {
  lastVersion = { id: project.id, at: Date.now() };
  return recordVersion(project, { kind, label });
}
/** Call right before something sweeping replaces what's there. */
export function beforeSweep(what: string): void {
  if (useStudio.getState().projectLoaded) void keepVersion("before", `Before ${what}`).catch(() => {});
}
let sweptAt = 0;
/** Edits that take away several things at once get a version too, whoever makes them; a run of them counts once. */
function guardSweep(prev: Project, next: Project, label?: string): void {
  if (!label && (Date.now() - sweptAt < 30_000 || removedCount(prev, next) < 4)) return;
  sweptAt = Date.now();
  void keepVersion("before", `Before ${label ?? "a big change"}`, prev).catch(() => {});
}
let saidLocked = 0;
/** true (and says why, once in a while) when this tab may not change the song */
function locked(): boolean {
  const s = useStudio.getState();
  if (!s.openElsewhere) return false;
  if (Date.now() - saidLocked > 6000) { saidLocked = Date.now(); s.toast("This song is open in another tab, so it can't be changed here. Use the bar at the top to choose", "error"); }
  return true;
}
/** Going back to a song state that has sounds this one doesn't: they may have to be read from disk again. */
function applyState(prev: Project, next: Project): void {
  engine.applyProject(next);
  const had = new Set(prev.assets.map((a) => a.id));
  if (next.assets.some((a) => !had.has(a.id))) void ensureProjectAssetsLoaded(next).then(() => { const now = useStudio.getState().project; if (now === next) engine.applyProject(now); }).catch(() => {});
}

export const useStudio = create<StudioState>((set, get) => ({
  project: createEmptyProject(),
  projectLoaded: false,
  dirty: false,
  lastSavedAt: null,
  undoStack: [],
  redoStack: [],
  openElsewhere: false,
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
    if (prev.project.id !== project.id) giveBack(prev);
    if (prev.dirty && prev.projectLoaded && !prev.openElsewhere && prev.project.id !== project.id) {
      void saveProject(prev.project, { autosave: true, tab: TAB, change: lastChange(prev) })
        .catch(() => get().toast(`The last edits to "${prev.project.name}" could not be saved`, "error"));
    }
    if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null; }
    endGesture();
    void pushRecent(project.id).catch(() => {}); // the app reopens on the song you last had open
    void claimProject(project.id, TAB).catch(() => {});
    channel?.postMessage({ id: project.id, tab: TAB });
    unsavedSince = 0;
    if (lastVersion.id !== project.id) lastVersion = { id: project.id, at: Date.now() };
    set({
      project,
      projectLoaded: true,
      dirty: false,
      openElsewhere: false,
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
    if (next === project || locked()) return;
    if (opts?.undoable !== false) guardSweep(project, next);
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

  dispatchMany(cmds, label) {
    const { project, undoStack } = get();
    if (locked()) return false;
    try {
      let next = project;
      for (const cmd of cmds) next = applyCommand(next, cmd);
      guardSweep(project, next, label);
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
    if (!prev || locked()) return;
    endGesture();
    set({ project: prev, undoStack: undoStack.slice(0, -1), redoStack: [...redoStack, project].slice(-MAX_UNDO), dirty: true });
    applyState(project, prev);
    scheduleAutosave(get);
  },
  redo() {
    const { undoStack, redoStack, project } = get();
    const next = redoStack[redoStack.length - 1];
    if (!next || locked()) return;
    endGesture();
    set({ project: next, redoStack: redoStack.slice(0, -1), undoStack: [...undoStack, project].slice(-MAX_UNDO), dirty: true });
    applyState(project, next);
    scheduleAutosave(get);
  },
  jumpTo(step) {
    const { undoStack, redoStack, project } = get();
    const all = [...undoStack, project, ...[...redoStack].reverse()];
    const next = all[step];
    if (!next || next === project || locked()) return;
    endGesture();
    set({ project: next, undoStack: all.slice(0, step), redoStack: all.slice(step + 1).reverse(), dirty: true });
    applyState(project, next);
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
    if (get().openElsewhere || continuesGesture()) return;
    set({ undoStack: [...get().undoStack.slice(-MAX_UNDO + 1), prev], redoStack: [], dirty: true });
    scheduleAutosave(get);
  },

  toast(text, kind = "info") {
    const id = newId("toast");
    set({ toasts: [...get().toasts.slice(-4), { id, text: (kind === "error" ? plainError(text) : text).slice(0, 300), kind }] });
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
    if (get().openElsewhere) { if (manual) locked(); return; }
    try {
      const saved = await saveProject(project, { tab: TAB, change: lastChange(get()) });
      if (manual) void keepVersion("saved", "", project).catch(() => {});
      // edits made while the save was writing must survive it: keep them, still unsaved, for the autosave
      const now = get().project;
      if (now === project) {
        if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null; }
        unsavedSince = 0;
        autosaveFailing = false;
        set({ project: saved, dirty: false, lastSavedAt: saved.modifiedAt });
      }
      else if (now.id === project.id) set({ lastSavedAt: saved.modifiedAt });
      if (manual) {
        get().toast("Project saved", "success");
        // the first deliberate save asks the browser to keep our storage (no-op on desktop / if granted)
        if (!persistAsked) { persistAsked = true; void requestPersistentStorage(); }
      }
    } catch (e) {
      if (e instanceof OpenElsewhereError) { if (get().project.id === project.id) { loseSong(); if (manual) locked(); } return; }
      get().toast(`Save failed: ${e}`, "error");
    }
  },

  addAsset(asset) {
    get().update((p) => ({ ...p, assets: [...p.assets, asset] }));
  },
}));

/** Only these fields of the studio: `const { project, toast } = useStudio(pickFields("project", "toast"))`. A component that takes the
 *  whole store redraws for every notice, cloud light and playhead start, on every page, whether or not it shows them. */
export function pickFields<K extends keyof StudioState>(...keys: K[]): (s: StudioState) => Pick<StudioState, K> {
  // keys are literals at each call, so the order of hooks never changes
  return useShallow((s: StudioState) => { const out = {} as Pick<StudioState, K>; for (const k of keys) out[k] = s[k]; return out; });
}

let autosaveGet: (() => StudioState) | null = null;
let autosaveFailing = false;
/** when the oldest edit that isn't autosaved yet was made */
let unsavedSince = 0;
const lastChange = (s: StudioState): string | undefined => { const prev = s.undoStack[s.undoStack.length - 1]; return prev ? stepLabel(prev, s.project) : undefined; };
function scheduleAutosave(get: () => StudioState, delayMs = 4000) {
  autosaveGet = get;
  if (autosaveTimer) clearTimeout(autosaveTimer);
  // editing without a pause must not put the autosave off forever
  unsavedSince ||= Date.now();
  if (delayMs === 4000) delayMs = Math.max(0, Math.min(4000, unsavedSince + 10_000 - Date.now()));
  autosaveTimer = setTimeout(() => void flushAutosave(), delayMs);
}

let writing = 0;
/** Edits newer than the last autosave exist, or are still being written (closing now could lose up to ~4 s of work). */
export function isAutosavePending(): boolean {
  return autosaveTimer !== null || writing > 0;
}

/** Before something else takes the place of the open song: write its last edits. false = they can't be saved, and the person would rather stay. */
export async function keepBeforeLeaving(): Promise<boolean> {
  await flushAutosave();
  return !autosaveFailing || confirm(`The latest edits to "${useStudio.getState().project.name}" can't be saved: this device may be out of storage. Leave the song anyway and lose them?`);
}

/** Write the pending autosave now (tab hidden / window closing). */
export async function flushAutosave(): Promise<void> {
  if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null; }
  const s = autosaveGet?.();
  if (!s || !s.dirty || !s.projectLoaded || s.openElsewhere) return;
  unsavedSince = 0;
  writing++;
  try {
    await saveProject(s.project, { autosave: true, tab: TAB, change: lastChange(s) });
    autosaveFailing = false;
    if (Date.now() - lastVersion.at >= AUTO_VERSION_MS) void keepVersion("auto", "", s.project).catch(() => {});
  } catch (e) {
    if (e instanceof OpenElsewhereError) { if (useStudio.getState().project.id === s.project.id) loseSong(); return; }
    // say it once, then keep trying: "autosaves" in the status bar must stay true
    if (!autosaveFailing) s.toast("Autosave isn't working: this device may be out of storage. Use Project menu → Back Up All Projects to keep your work", "error");
    autosaveFailing = true;
    if (autosaveGet && !autosaveTimer) scheduleAutosave(autosaveGet, 15_000);
  } finally { writing--; }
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
