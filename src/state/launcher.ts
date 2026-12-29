/** The Live page's hands: starting and stopping slots, what follows them, the keys and pads that do the same, and
 *  writing a performance into the Song. What was played is read from the engine's own log, so the Song gets the very ticks. */
import { create } from "zustand";
import type { LiveGrid, Project } from "../../shared/project";
import { followUp, gridOf, quantizeTicks, sceneParts, takeEnd, writePerformance, type SlotRef, type WriteMode } from "../../shared/launcher";
import { secondsToTicks, ticksPerBar } from "../../shared/time";
import { engine } from "../engine/engine";
import type { LaunchTarget } from "./midi-map";
import { useStudio } from "./store";

interface LauncherState {
  performing: boolean;
  /** armed = the take begins with the next thing you start */
  rec: "off" | "armed" | "recording";
  mode: WriteMode;
  /** the scene the letter keys play from */
  cue: string | null;
  /** something was played that Capture can still write down */
  canCapture: boolean;
  /** picked up from a slot's menu, waiting for the slot to put it in */
  carry: { from: SlotRef; copy: boolean } | null;
}
export const useLauncher = create<LauncherState>(() => ({ performing: false, rec: "off", mode: "after", cue: null, canCapture: false, carry: null }));
const get = useLauncher.getState, set = useLauncher.setState;

const studio = useStudio.getState;
const grid = (): LiveGrid => gridOf(studio().project);
const bar = (): number => ticksPerBar(studio().project.timeSignature);
/** change the song's grid */
export const updateGrid = (fn: (g: LiveGrid, p: Project) => LiveGrid): void => studio().update((p) => { const g = gridOf(p), next = fn(g, p); return next === g ? p : { ...p, live: next }; });

let takeFrom = 0;
/** where the last performance stopped */
let endedAt = 0;
/** what was sounding when it did: Space starts it again */
let last: SlotRef[] = [];
let watching: ReturnType<typeof setInterval> | null = null;
/** how far ahead what follows a slot is lined up: a page in the background only wakes once a second */
const AHEAD_SEC = 2.5;

async function start(slots: SlotRef[], halts: string[] = [], at?: number): Promise<void> {
  const g = grid(), standing = !engine.playing;
  const parts = slots.flatMap(({ sceneId, columnId }) => {
    const column = g.columns.find((c) => c.id === columnId), patternId = g.scenes.find((s) => s.id === sceneId)?.slots[columnId];
    return column && patternId ? [{ trackId: columnId, patternId, channelIds: column.channelIds, slot: sceneId }] : [];
  });
  if (!parts.length && (standing || !engine.performing)) return;
  const playing = engine.launch(parts, halts, at === undefined ? { every: quantizeTicks(g.quantize, studio().project.timeSignature) } : { at });
  watching ??= setInterval(follow, 100);
  set({ performing: true, canCapture: true });
  const from = await playing;
  if (get().rec === "armed") { takeFrom = from; set({ rec: "recording" }); }
}
export const launchSlot = (at: SlotRef): void => { set({ cue: at.sceneId }); void start([at]); };
export function launchScene(sceneId: string): void {
  const { parts, halts } = sceneParts(grid(), sceneId);
  set({ cue: sceneId });
  void start(parts, halts);
}
export const stopColumns = (columnIds = grid().columns.map((c) => c.id)): void => { if (engine.playing) void start([], columnIds); };

/** Space on the Live page. false = there is nothing to start. */
export function toggleLive(): boolean {
  if (engine.playing) { engine.stop(); return true; }
  const g = grid(), again = last.filter((x) => g.scenes.find((s) => s.id === x.sceneId)?.slots[x.columnId]);
  const scene = g.scenes.find((s) => s.id === get().cue) ?? g.scenes[0];
  if (again.length) void start(again); else if (scene && Object.values(scene.slots).some(Boolean)) launchScene(scene.id); else return false;
  return true;
}
/** The play button and Space do what the page is for. true = the Live page took it. */
export const playOnLive = (): boolean => studio().tab === "live" && toggleLive();

/** line up what comes after slots that have played their bars */
function follow(): void {
  const { project } = studio(), g = grid();
  const now = engine.nextTick(1), ahead = secondsToTicks(AHEAD_SEC, project.bpm);
  for (const c of [...engine.launched]) {
    if (c.endTick !== null || !c.slot) continue;
    const at: SlotRef = { sceneId: c.slot, columnId: c.trackId }, rule = g.scenes.find((s) => s.id === c.slot)?.follow?.[c.trackId];
    if (!rule) continue;
    const due = c.startTick + rule.bars * bar();
    if (due - now > ahead) continue;
    const before = [...engine.launchLog].reverse().find((x) => x.trackId === c.trackId && x.slot && x.slot !== c.slot && x.startTick < c.startTick && x.endTick !== x.startTick);
    const next = followUp(g, at, before?.slot ?? null), when = due >= now ? due : engine.nextTick(bar()); // a rule set while it played: from the next bar
    if (next === "stop") engine.haltTrack(c.trackId, 1, when);
    else if (next) void start([{ sceneId: next, columnId: c.trackId }], [], when);
  }
}

// ── into the Song ───────────────────────────────────────────────────────────────────────────
function write(from: number, to: number, what: string): void {
  const s = studio(), r = writePerformance(s.project, grid().columns, engine.launchLog, from, to, get().mode);
  if (!r.clips.length) return s.toast("Nothing was playing, so the Song is as it was");
  s.update(() => r.project);
  const first = Math.floor(r.at / bar()) + 1, n = Math.ceil((to - from) / bar());
  s.toast(`${what}: ${r.clips.length} clip${r.clips.length === 1 ? "" : "s"} in the Song, bar${n === 1 ? "" : "s"} ${first}${n === 1 ? "" : ` to ${first + n - 1}`}. ⌘Z takes it back`, "success");
}
/** Record into Song: arm, or end the take at the end of this bar. */
export function toggleTake(): void {
  const { rec } = get();
  if (rec === "armed") set({ rec: "off" });
  else if (rec === "recording") finishTake(engine.heardTick);
  else if (engine.performing && engine.playing) { takeFrom = engine.nextTick(bar()); set({ rec: "recording" }); } else set({ rec: "armed" });
}
function finishTake(heard: number): void {
  set({ rec: "off" });
  const to = takeEnd(heard, studio().project.timeSignature);
  if (to <= takeFrom) return studio().toast("Stopped before the take began, so nothing was written");
  write(takeFrom, to, "Recorded");
}
/** the last eight bars, though nobody pressed record */
export function captureLive(bars = 8): void {
  const sig = studio().project.timeSignature;
  const to = engine.performing ? Math.max(bar(), Math.floor(engine.heardTick / bar()) * bar()) : takeEnd(endedAt, sig);
  const began = Math.min(to, ...engine.launchLog.filter((c) => c.endTick !== c.startTick).map((c) => c.startTick));
  write(Math.max(to - bars * bar(), Math.floor(began / bar()) * bar()), to, "Captured");
}

engine.onSetEnd = (heard) => {
  if (watching) clearInterval(watching);
  watching = null;
  endedAt = heard;
  last = engine.launchLog.flatMap((c) => (c.slot && c.startTick <= heard && (c.endTick === null || c.endTick > heard) ? [{ sceneId: c.slot, columnId: c.trackId }] : []));
  set({ performing: false });
  if (get().rec === "recording") finishTake(heard);
};
useStudio.subscribe((s, was) => {
  if (s.project.id === was.project.id) return;
  last = [];
  set({ rec: "off", cue: null, canCapture: false, carry: null }); // before the stop: another song's take must not land here
  if (engine.performing) engine.stop();
});

// ── keys and pads ───────────────────────────────────────────────────────────────────────────
export const COLUMN_KEYS = "qwertyui";
export function moveCue(by: number): void {
  const { scenes } = grid(), i = scenes.findIndex((s) => s.id === get().cue);
  if (scenes.length) set({ cue: scenes[Math.max(0, Math.min(scenes.length - 1, (i < 0 ? 0 : i) + by))]!.id });
}
/** true = the key belongs to the Live page */
export function launcherKey(e: Pick<KeyboardEvent, "code" | "key" | "shiftKey" | "repeat" | "preventDefault">): boolean {
  const g = grid(), digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1], column = /^[a-z]$/i.test(e.key) ? COLUMN_KEYS.indexOf(e.key.toLowerCase()) : -1;
  if (digit !== undefined && !e.shiftKey) {
    if (e.repeat) return true;
    if (digit === "0") stopColumns(); else { const s = g.scenes[Number(digit) - 1]; if (s) launchScene(s.id); }
  } else if (column >= 0) {
    const c = g.columns[column], scene = g.scenes.find((s) => s.id === get().cue) ?? g.scenes[0];
    if (!c || e.repeat) return true;
    if (e.shiftKey) stopColumns([c.id]); else if (scene?.slots[c.id]) launchSlot({ sceneId: scene.id, columnId: c.id });
  } else if (e.key === "ArrowUp" || e.key === "ArrowDown") moveCue(e.key === "ArrowUp" ? -1 : 1);
  else return false;
  e.preventDefault();
  return true;
}
/** a pad or button on a MIDI controller: it goes by place, so it works in every song */
export function launchByPlace(t: LaunchTarget): void {
  const g = grid(), scene = g.scenes[t.scene], column = g.columns[t.column];
  if (t.what === "scene") { if (scene) launchScene(scene.id); }
  else if (t.what === "stop") { if (column) stopColumns([column.id]); }
  else if (t.what === "stop-all") stopColumns();
  else if (scene && column) launchSlot({ sceneId: scene.id, columnId: column.id });
}
