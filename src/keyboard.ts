/** Global keyboard shortcuts. Never fires while typing in inputs/textareas. */
import { useStudio, usePlayhead } from "./state/store";
import { keyIsTaken } from "./keys";
export { keyIsTaken };
import { engine } from "./engine/engine";
import { launcherKey, playOnLive } from "./state/launcher";
import { installLivePlay, setTyping, toggleRecording, useLive } from "./state/live";
import { newId, type Clip, type Note } from "../shared/project";
import { ticksPerBar, TICKS_PER_STEP } from "../shared/time";

/** ⌘C / ⌘V: notes (into any pattern or channel) or clips, pasted at the playhead. */
let copied: { notes: Note[] } | { clips: Clip[] } | null = null;

function copySelection(): boolean {
  const s = useStudio.getState();
  if (s.tab === "playlist" && s.selection.clipIds.length) copied = { clips: s.project.clips.filter((c) => s.selection.clipIds.includes(c.id)) };
  else if (s.tab === "piano-roll" && s.selection.noteIds.length) {
    const all = s.project.patterns.find((p) => p.id === s.selection.patternId)?.notes[s.selection.channelId ?? ""] ?? [];
    copied = { notes: all.filter((n) => s.selection.noteIds.includes(n.id)) };
  } else return false;
  const n = "notes" in copied ? copied.notes.length : copied.clips.length;
  s.toast(`Copied ${n} ${"notes" in copied ? "note" : "clip"}${n === 1 ? "" : "s"}: ⌘V pastes at the playhead`);
  return true;
}

function paste(): boolean {
  const s = useStudio.getState();
  const at = Math.round(usePlayhead.getState().ticks / TICKS_PER_STEP) * TICKS_PER_STEP;
  if (copied && "clips" in copied && s.tab === "playlist" && copied.clips.length) {
    const first = Math.min(...copied.clips.map((c) => c.startTick));
    const tracks = new Set(s.project.tracks.map((t) => t.id));
    const clips = copied.clips.filter((c) => tracks.has(c.trackId)).map((c) => ({ ...c, id: newId("clip"), startTick: c.startTick - first + at }));
    s.update((p) => ({ ...p, clips: [...p.clips, ...clips] }));
    s.select({ clipIds: clips.map((c) => c.id) });
    return true;
  }
  const { patternId, channelId } = s.selection;
  const pat = s.project.patterns.find((p) => p.id === patternId);
  if (copied && "notes" in copied && s.tab === "piano-roll" && pat && channelId && copied.notes.length) {
    const first = Math.floor(Math.min(...copied.notes.map((n) => n.startTick)) / TICKS_PER_STEP) * TICKS_PER_STEP; // keeps a swung first note swung
    const start = at % (pat.lengthSteps * TICKS_PER_STEP);
    const notes = copied.notes.map((n) => ({ ...n, id: newId("n"), startTick: n.startTick - first + start }));
    s.update((p) => ({ ...p, patterns: p.patterns.map((x) => (x.id === pat.id ? { ...x, notes: { ...x.notes, [channelId]: [...(x.notes[channelId] ?? []), ...notes] } } : x)) }));
    s.select({ noteIds: notes.map((n) => n.id) });
    return true;
  }
  return false;
}

/** A button reached with Tab takes Space for itself, as everywhere else. One you clicked keeps the focus too, but there Space means play. */
let tabbed = false;
const byTab = (e: Event) => { tabbed = e.type === "keydown" ? tabbed || (e as KeyboardEvent).key === "Tab" : false; };
const spaceIsForIt = (el: Element | null): boolean => tabbed && !!el?.closest("button, a[href], summary, select, [role=button], [role=menuitem], [role=listitem]");

/** The loop region on or off (the first four bars when none is set). It only plays in Song mode. */
export function toggleLoop(): void {
  const s = useStudio.getState();
  s.update((p) => ({ ...p, loop: p.loop.enabled ? { ...p.loop, enabled: false } : p.loop.endTick > p.loop.startTick ? { ...p.loop, enabled: true } : { enabled: true, startTick: 0, endTick: ticksPerBar(p.timeSignature) * 4 } }));
  const on = useStudio.getState().project.loop.enabled;
  if (on && useStudio.getState().playMode === "pattern") useStudio.getState().setPlayMode("song");
  s.toast(on ? "Loop on (Song mode)" : "Loop off");
}

export function installKeyboardShortcuts(): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (keyIsTaken(document.activeElement as HTMLElement | null, e.key)) return;
    const s = useStudio.getState();
    const mod = e.metaKey || e.ctrlKey;
    // under an open window only Space, ?, undo and the like get through: Delete must not eat clips you cannot see
    if (!mod && e.code !== "Space" && e.key !== "?" && document.querySelector(".modal-backdrop")) return;

    if (s.tab === "live" && !mod && !e.altKey && launcherKey(e)) return;
    if (e.code === "Space") {
      if (!mod && spaceIsForIt(document.activeElement)) return;
      e.preventDefault();
      if (playOnLive()) return;
      if (engine.playing) engine.pause();
      else engine.play();
    } else if (e.key === "Escape") {
      s.select({ clipIds: [], noteIds: [] }); // an open window takes the key first: ui/shell/escape.ts
    } else if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) s.redo();
      else s.undo();
    } else if (mod && e.key.toLowerCase() === "s") {
      e.preventDefault();
      s.save(true); // Save As lives in the project menu; ⌘⇧S also saves (browser can't re-prompt path)
    } else if (mod && e.key.toLowerCase() === "k") {
      e.preventDefault();
      s.setFlags({ paletteOpen: !s.paletteOpen });
    } else if (mod && e.key.toLowerCase() === "a") {
      e.preventDefault();
      if (s.tab === "playlist") s.select({ clipIds: s.project.clips.map((c) => c.id) });
      else if (s.tab === "piano-roll" && s.selection.patternId && s.selection.channelId) {
        const pat = s.project.patterns.find((p) => p.id === s.selection.patternId);
        s.select({ noteIds: (pat?.notes[s.selection.channelId] ?? []).map((n) => n.id) });
      }
    } else if (mod && e.key.toLowerCase() === "c") {
      if (!window.getSelection()?.toString() && copySelection()) e.preventDefault(); // selected text still copies as text
    } else if (mod && e.key.toLowerCase() === "v") {
      if (paste()) e.preventDefault();
    } else if (mod && e.key.toLowerCase() === "d") {
      e.preventDefault();
      if (s.tab === "playlist" && s.selection.clipIds.length) {
        const clips = s.project.clips.filter((c) => s.selection.clipIds.includes(c.id));
        const copies = clips.map((c) => ({ ...c, id: newId("clip"), startTick: c.startTick + c.lengthTicks }));
        s.update((p) => ({ ...p, clips: [...p.clips, ...copies] }));
        s.select({ clipIds: copies.map((c) => c.id) });
      } else if (s.tab === "piano-roll" && s.selection.patternId && s.selection.channelId) {
        const { patternId, channelId, noteIds } = s.selection;
        const pat = s.project.patterns.find((p) => p.id === patternId);
        const all = pat?.notes[channelId] ?? [];
        const src = noteIds.length ? all.filter((n) => noteIds.includes(n.id)) : all;
        if (src.length) {
          const span = Math.max(...src.map((n) => n.startTick + n.lengthTicks)) - Math.min(...src.map((n) => n.startTick));
          const copies = src.map((n) => ({ ...n, id: newId("n"), startTick: n.startTick + Math.max(span, 24) }));
          s.update((p) => ({
            ...p,
            patterns: p.patterns.map((x) => (x.id === patternId ? { ...x, notes: { ...x.notes, [channelId]: [...all, ...copies] } } : x)),
          }));
          s.select({ noteIds: copies.map((n) => n.id) });
        }
      }
    } else if (!mod && (e.key.toLowerCase() === "p" || e.key.toLowerCase() === "b") && s.tab === "piano-roll") {
      s.setPrTool(e.key.toLowerCase() === "p" ? "pencil" : "select");
    } else if (e.key === "Delete" || e.key === "Backspace") {
      if (s.tab === "playlist" && s.selection.clipIds.length) {
        s.update((p) => ({ ...p, clips: p.clips.filter((c) => !s.selection.clipIds.includes(c.id)) }));
        s.select({ clipIds: [] });
      } else if (s.tab === "piano-roll" && s.selection.noteIds.length && s.selection.patternId && s.selection.channelId) {
        const { patternId, channelId, noteIds } = s.selection;
        s.dispatch({ type: "removeNotes", patternId, channelId, noteIds });
        s.select({ noteIds: [] });
      }
    } else if (e.key === "?" && !mod) {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent("pf-cheatsheet"));
    } else if (e.key.toLowerCase() === "n" && !mod && !e.altKey && !e.repeat) {
      setTyping(!useLive.getState().typing);
    } else if (e.key.toLowerCase() === "r" && !mod) {
      if (s.tab === "piano-roll" && (useLive.getState().typing || useLive.getState().midiStatus === "on")) toggleRecording();
      else s.setTab("recording");
    } else if (e.key.toLowerCase() === "m" && !mod) {
      s.update((p) => ({ ...p, metronome: !p.metronome }));
    } else if (e.key.toLowerCase() === "l" && !mod) {
      toggleLoop();
    } else if (e.key === "Home" && !mod) {
      engine.seek(0);
    } else if ((e.key === "+" || e.key === "=") && !mod) {
      const view = s.tab === "piano-roll" ? "pianoRoll" : s.tab === "audio-editor" ? "audio" : "playlist";
      s.setZoom(view, Math.min(view === "playlist" ? 1.2 : 8, s.zoom[view] * 1.25));
    } else if (e.key === "-" && !mod) {
      const view = s.tab === "piano-roll" ? "pianoRoll" : s.tab === "audio-editor" ? "audio" : "playlist";
      s.setZoom(view, Math.max(view === "playlist" ? 0.02 : 0.15, s.zoom[view] / 1.25));
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const dir = e.key === "ArrowRight" ? 1 : -1;
      if (s.tab === "playlist" && s.selection.clipIds.length) {
        e.preventDefault();
        s.update((p) => ({
          ...p,
          clips: p.clips.map((c) => (s.selection.clipIds.includes(c.id) ? { ...c, startTick: Math.max(0, c.startTick + dir * 24) } : c)),
        }));
      } else if (s.tab === "piano-roll" && s.selection.noteIds.length && s.selection.patternId && s.selection.channelId) {
        e.preventDefault();
        const { patternId, channelId, noteIds } = s.selection;
        s.update((p) => ({
          ...p,
          patterns: p.patterns.map((x) => (x.id === patternId
            ? { ...x, notes: { ...x.notes, [channelId]: (x.notes[channelId] ?? []).map((n) => (noteIds.includes(n.id) ? { ...n, startTick: Math.max(0, n.startTick + dir * 24) } : n)) } }
            : x)),
        }));
      } else if (!mod && !e.altKey && s.tab !== "visualizer" && s.tab !== "live") { // there they change the scene
        engine.seek(Math.max(0, usePlayhead.getState().ticks + dir * 96));
      }
    } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && s.tab === "piano-roll" && s.selection.noteIds.length && s.selection.patternId && s.selection.channelId) {
      e.preventDefault();
      const dp = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 12 : 1); // shift = octave
      const { patternId, channelId, noteIds } = s.selection;
      s.update((p) => ({
        ...p,
        patterns: p.patterns.map((x) => (x.id === patternId
          ? { ...x, notes: { ...x.notes, [channelId]: (x.notes[channelId] ?? []).map((n) => (noteIds.includes(n.id) ? { ...n, pitch: Math.max(0, Math.min(127, n.pitch + dp)) } : n)) } }
          : x)),
      }));
    }
  };
  const uninstallLive = installLivePlay(); // while the typing keyboard is on, its letters are notes and never get here
  window.addEventListener("keydown", byTab, true);
  window.addEventListener("pointerdown", byTab, true);
  window.addEventListener("keydown", onKey);
  return () => { uninstallLive(); window.removeEventListener("keydown", byTab, true); window.removeEventListener("pointerdown", byTab, true); window.removeEventListener("keydown", onKey); };
}
