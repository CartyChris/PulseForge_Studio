/** Command palette (⌘K): fuzzy-ish command search over studio actions. */
import { useEffect, useMemo, useRef, useState } from "react";
import { useStudio, type Tab, LEVELS, levelRank } from "../state/store";
import type { InstrumentRef } from "../../shared/project";
import { NAV } from "./shell/NavRail";
import { GENRES, GENRE_IDS } from "../../shared/producer";
import { useModels } from "../ai/models";
import { useProducer } from "../ai/useProducer";
import { engine } from "../engine/engine";
import { playOnLive } from "../state/launcher";
import { capture, setTyping, toggleRecording, useLive } from "../state/live";
import { backUpEverything, restoreFromBackup } from "./backup-actions";
import { openPanel } from "./SafetyHost";
import { useEscape } from "./shell/escape";
import { toggleLoop } from "../keyboard";
import { toggleTouchFx } from "../state/touch-fx";
import { DRUM_KITS } from "../engine/kits";
import { INSTRUMENT_PRESETS } from "../engine/instruments";
import { listProjects, type ProjectListEntry } from "../storage/projects";
import { openProjectById } from "./pages/Home";
import { COLORS } from "./beat/StepRow";

interface Command { name: string; kbd: string; /** searched, not shown */ also?: string; /** what kind of thing it is, for sounds and songs */ tag?: string; run: () => unknown }
const SHOWN = 12;
/** other words people look for, by page */
const ALSO: Partial<Record<Tab, string>> = {
  "channel-rack": "groove library beat brain kit fill hats rolls steps swing feel choke", "piano-roll": "piano roll chords progressions quantize scale key 808 slide",
  instrument: "synth forge macros filter preset surprise", playlist: "arrangement playlist blueprint sections automation loop", live: "clip launcher scenes slots jam pads",
  mixer: "master loudness lufs check my mix auto-mix eq compressor reverb delay reference sidechain a/b", "audio-editor": "chop screw slice stretch pulsetune autotune", library: "kits presets samples browser",
};
/** Any of the built-in sounds as a new part: melodic ones open on Melody, drums on Beat. */
function addSound(name: string, instrument: InstrumentRef): void {
  const { project: p, dispatch, select, setTab, toast } = useStudio.getState();
  dispatch({ type: "createChannel", name, color: COLORS[p.channels.length % COLORS.length], instrument });
  const made = useStudio.getState().project.channels.at(-1);
  if (!made || made.name !== name) return;
  select({ channelId: made.id });
  setTab(instrument.type === "synth" ? "piano-roll" : "channel-rack");
  toast(`${name} added. ⌘Z takes it away`, "success");
}
const SOUNDS: Command[] = [
  ...INSTRUMENT_PRESETS.map((p) => ({ name: `Add ${p.name}`, kbd: "", also: `${p.category} instrument sound`, tag: p.category, run: () => addSound(p.name, { type: "synth", synthId: p.engineId, presetId: p.id, params: p.params }) })),
  ...DRUM_KITS.flatMap((k) => k.sounds.map((s) => ({ name: `Add ${s.name}, ${k.name}`, kbd: "", also: `${s.role} drum sound`, tag: "Drums", run: () => addSound(s.name, { type: "drum-sound", kitId: k.id, soundId: s.id }) }))),
];

const project = (what: string) => () => window.dispatchEvent(new CustomEvent("pf-project", { detail: what }));

export function CommandPalette() {
  const studio = useStudio();
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const [songs, setSongs] = useState<ProjectListEntry[]>([]);

  useEffect(() => {
    inputRef.current?.focus();
    listProjects().then((l) => setSongs(l.filter((p) => !p.autosave)), () => {});
  }, []);

  const commands = useMemo((): Command[] => {
    // every section — choosing one from a lower level switches up so it's visible
    const tabs = NAV.map((n) => [n.tab, n.label, n.min] as const);
    return [
      ...tabs.filter(([tab]) => studio.aiEnabled || !NAV.find((n) => n.tab === tab)?.ai).map(([tab, name, min]) => ({ name: `Go to ${name}`, kbd: "", also: `${NAV.find((n) => n.tab === tab)!.hint} ${ALSO[tab] ?? ""}`, run: () => { if (levelRank(studio.level) < levelRank(min)) studio.setLevel(min); studio.setTab(tab as Tab); } })),
      ...(studio.aiEnabled ? [{ name: "Choose the AI and model (Ollama, on-device, Claude…)", kbd: "", run: () => useModels.getState().setOpen(true) }] : []),
      { name: studio.aiEnabled ? "Turn AI features off (pure production mode)" : "Turn AI features on", kbd: "", run: () => studio.setAiEnabled(!studio.aiEnabled) },
      ...(!studio.aiEnabled ? [] : GENRE_IDS).map((g) => ({ name: `Produce a ${GENRES[g].name} beat`, kbd: "", run: () => { studio.setTab("producer"); void useProducer.getState().start({ prompt: GENRES[g].name, overrides: { genre: g } }); } })),
      ...LEVELS.map((l) => ({ name: `Switch to ${l} mode`, kbd: "", run: () => studio.setLevel(l) })),
      { name: "Back up all projects (download one .pfbackup file)", kbd: "", run: () => void backUpEverything() },
      { name: "Restore projects from a backup", kbd: "", run: () => void restoreFromBackup() },
      { name: "Your data: storage, backups", kbd: "", run: () => window.dispatchEvent(new CustomEvent("pf-settings", { detail: "data" })) },
      { name: "Show help & shortcuts", kbd: "?", run: () => window.dispatchEvent(new CustomEvent("pf-cheatsheet")) },
      { name: "Play / Pause", kbd: "Space", run: () => { if (playOnLive()) return; if (engine.playing) engine.pause(); else void engine.play(); } },
      { name: "Stop", kbd: "", run: () => engine.stop() },
      { name: "New project…", kbd: "", run: project("new") },
      { name: "Open project…", kbd: "", run: project("open") },
      { name: "Rename this song", kbd: "", run: project("rename") },
      { name: "Export: WAV, MP3, FLAC, stems or MIDI", kbd: "", also: "download bounce render save audio", run: project("export") },
      { name: "Save project", kbd: "⌘S", run: () => studio.save(true) },
      { name: "Version history: go back to an earlier state of this song", kbd: "", run: () => openPanel("versions") },
      { name: "Undo history: jump to any step", kbd: "", run: () => openPanel("undo") },
      { name: "Share this song as a link", kbd: "", run: () => openPanel("share") },
      { name: "Undo", kbd: "⌘Z", run: () => studio.undo() },
      { name: "Redo", kbd: "⌘⇧Z", run: () => studio.redo() },
      { name: "Toggle metronome", kbd: "M", run: () => studio.update((p) => ({ ...p, metronome: !p.metronome })) },
      { name: "Typing keyboard on / off (play notes with your computer keyboard)", kbd: "N", run: () => setTyping(!useLive.getState().typing) },
      { name: "Touch effects: filter, stutter, echo, tape stop on the whole beat", kbd: "", also: "performance xy pad kaoss beat repeat live fx crush gate", run: toggleTouchFx },
      { name: "Record notes into Melody", kbd: "", run: () => { studio.setTab("piano-roll"); toggleRecording(); } },
      { name: "Capture what I just played", kbd: "", run: () => { studio.setTab("piano-roll"); capture(); } },
      { name: "Keyboard & MIDI settings", kbd: "", run: () => window.dispatchEvent(new CustomEvent("pf-settings", { detail: "midi" })) },
      { name: "Toggle loop region", kbd: "L", run: toggleLoop },
      { name: "New pattern", kbd: "", run: () => studio.dispatch({ type: "createPattern", name: `Pattern ${studio.project.patterns.length + 1}`, lengthSteps: 16 }) },
      { name: "Toggle reduced motion", kbd: "", run: () => studio.setFlags({ reducedMotion: !studio.reducedMotion }) },
      { name: "Customize workspace (choose which sections you see)", kbd: "", run: () => window.dispatchEvent(new CustomEvent("pf-settings", { detail: "workspace" })) },
      { name: "Appearance: themes, accent colour, glass", kbd: "", run: () => window.dispatchEvent(new CustomEvent("pf-settings", { detail: "appearance" })) },
      { name: "Visual settings: top-bar display, ambient glow, Home backdrop", kbd: "", run: () => window.dispatchEvent(new CustomEvent("pf-settings", { detail: "visuals" })) },
      { name: "Open the Visualizer (song-aware light show)", kbd: "", run: () => studio.setTab("visualizer") },
      { name: "Interface scale 100%", kbd: "", run: () => studio.setUiScale(1) },
      { name: "Interface scale 90% (compact laptop)", kbd: "", run: () => studio.setUiScale(0.9) },
      { name: "Interface scale 110%", kbd: "", run: () => studio.setUiScale(1.1) },
      { name: "Full-screen studio mode", kbd: "", run: () => document.documentElement.requestFullscreen?.() },
      { name: "Exit full-screen", kbd: "", run: () => document.exitFullscreen?.().catch(() => {}) },
    ];
  }, [studio]);

  // every word you typed, in any order; a match in the name comes before one in what it is about
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (text: string) => words.every((w) => text.toLowerCase().includes(w));
  const found = commands.filter((c) => has(`${c.name} ${c.also ?? ""}`));
  const actions = [...found.filter((c) => has(c.name)), ...found.filter((c) => !has(c.name))];
  // from two letters on, your songs and every built-in sound too. They never push an action out of sight
  const more: Command[] = q.trim().length < 2 ? [] : [
    ...songs.filter((p) => p.id !== studio.project.id && has(`open ${p.name}`)).map((p) => ({ name: `Open “${p.name}”`, kbd: "", tag: `${p.bpm} BPM`, run: () => { void openProjectById(p.id); studio.setTab("playlist"); } })),
    ...SOUNDS.filter((c) => has(c.name)), ...SOUNDS.filter((c) => !has(c.name) && has(`${c.name} ${c.also}`)),
  ];
  const room = Math.max(SHOWN - actions.length, Math.min(more.length, 6)), filtered = [...actions.slice(0, SHOWN - Math.min(room, more.length)), ...more.slice(0, room)];

  const close = () => studio.setFlags({ paletteOpen: false });
  useEscape(close);

  return (
    <>
      <div className="modal-backdrop" style={{ background: "rgba(5,7,12,0.4)" }} onMouseDown={close} />
      <div className="palette" role="dialog" aria-label="Command palette">
        <input
          ref={inputRef}
          placeholder="Search actions, sounds and songs…" aria-label="Search every action"
          value={q}
          onChange={(e) => { setQ(e.target.value); setIdx(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") setIdx((i) => Math.min(filtered.length - 1, i + 1));
            else if (e.key === "ArrowUp") setIdx((i) => Math.max(0, i - 1));
            else if (e.key === "Enter" && filtered[idx]) { e.preventDefault(); const c = filtered[idx]!; close(); c.run(); }
          }}
        />
        <div className="results" role="listbox" aria-label="Actions">
          {filtered.map((c, i) => (
            <div key={`${i} ${c.name}`} role="option" aria-selected={i === idx} className={`result ${i === idx ? "active" : ""}`} ref={i === idx ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined} onClick={() => { close(); c.run(); }}>
              <span>{c.name}</span>
              {c.tag && <span className="tag">{c.tag}</span>}{c.kbd && <span className="kbd">{c.kbd}</span>}
            </div>
          ))}
          {!filtered.length && <div className="result dim">Nothing by that name. Try a page, like “mix”, or a job, like “export”.</div>}
        </div>
      </div>
    </>
  );
}
