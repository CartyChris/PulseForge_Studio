/**
 * Playing the studio by hand: one path for the typing keyboard, MIDI controllers and pads, from "key down" to
 * sound, and into the pattern when recording, capturing or step-entering. Timing rules live in shared/live-record.ts.
 */
import { create } from "zustand";
import { newId, type Channel, type Pattern, type Project } from "../../shared/project";
import {
  captureWindow, HeldKeys, heardTick, pulledForward, restoreChannels, takeover, TYPING_KEYS, velocityOf, writePlayed,
  type InputGrid, type Played, type Quantize, type Takeover, type VelocityCurve,
} from "../../shared/live-record";
import { clamp, secondsToTicks, snapTicks, ticksToSeconds, TICKS_PER_STEP, type SnapValue } from "../../shared/time";
import { engine } from "../engine/engine";
import { keyIsTaken } from "../keys";
import { listenToMidi, midiSupported, type MidiDevice, type MidiMessage } from "../midi-input";
import { controlFor, isButton, loadLinks, sameTarget, saveLinks, targetName, type LearnTarget, type MidiLink } from "./midi-map";
import { launchByPlace, playOnLive } from "./launcher";
import { useStudio } from "./store";
import { sliderInput } from "./undo-gesture";

/** kept in this browser */
interface LivePrefs {
  octave: number;
  velocity: number;
  midi: boolean;
  /** "all" or a device id */
  device: string;
  /** 0 = every MIDI channel */
  channel: number;
  curve: VelocityCurve;
  fixedVelocity: number;
  midiOctave: number;
  pads: boolean;
  grid: InputGrid;
  strength: number;
  replace: boolean;
  /** extra latency to take off, for Bluetooth headphones and the like */
  offsetMs: number;
}
const DEFAULTS: LivePrefs = { octave: 4, velocity: 0.8, midi: false, device: "all", channel: 0, curve: "normal", fixedVelocity: 0.8, midiOctave: 0, pads: false, grid: "1/16", strength: 1, replace: false, offsetMs: 0 };
const PREFS_KEY = "pf_live";
function loadPrefs(): LivePrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(Object.entries(DEFAULTS).map(([k, d]) => [k, typeof raw[k] === typeof d ? raw[k] : d])) as unknown as LivePrefs;
  } catch { return DEFAULTS; }
}

interface LiveState extends LivePrefs {
  typing: boolean;
  midiStatus: "off" | "asking" | "on" | "refused" | "unsupported";
  devices: MidiDevice[];
  /** pitches sounding from your hands */
  sounding: number[];
  rec: "off" | "count-in" | "recording";
  /** something was played that Capture could keep */
  canCapture: boolean;
  step: boolean;
  stepTick: number;
  links: MidiLink[];
  /** the control waiting for a knob */
  learning: LearnTarget | null;
}
export const useLive = create<LiveState>(() => ({
  ...loadPrefs(), typing: false, midiStatus: "off", devices: [], sounding: [], rec: "off", canCapture: false, step: false, stepTick: 0, links: loadLinks(), learning: null,
}));
const get = useLive.getState, set = useLive.setState;

export function setLivePrefs(patch: Partial<LivePrefs>): void {
  if ("device" in patch || "channel" in patch || "pads" in patch) releaseEverything(); // the key-up may no longer get through
  set(patch);
  const s = get();
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, s[k as keyof LivePrefs]])))); } catch {}
}

// ── what is being played ─────────────────────────────────────────────────────────────────────
const studio = useStudio.getState;
const currentChannel = (s = studio()): Channel | undefined => s.project.channels.find((c) => c.id === s.selection.channelId) ?? s.project.channels[0];
const currentPattern = (s = studio()): Pattern | undefined => s.project.patterns.find((p) => p.id === s.selection.patternId) ?? s.project.patterns[0];
const quantize = (): Quantize => ({ grid: get().grid, strength: get().strength });

/** the Beat page's pads: drum sounds first, then sampler pads */
export const padChannels = (p: Project): Channel[] => [
  ...p.channels.filter((c) => c.instrument.type === "drum-sound"),
  ...p.channels.filter((c) => c.instrument.type === "sampler" && c.instrument.assetId),
].slice(0, 16);

const held = new HeldKeys();
let heldOn = ""; // the channel those notes are on
const open = new Map<number, Played>(); // notes not ended yet, by pitch
const keys = new Map<string, number>(); // physical key -> the pitch it started, so octave changes can't strand it
let past: Played[] = [];
let wheel = false; // bend or mod is away from rest

/** Where a hit made `late` seconds ago was heard in a loop of this length; null when nothing is playing.
 *  Below zero = before the beat a count-in leads to. */
export function playedTick(late: number, loopTicks: number): number | null {
  if (!engine.playing) return null;
  const { bpm } = studio().project;
  const latency = engine.outputLatency + late + get().offsetMs / 1000;
  const since = engine.audioTime - latency - engine.startedAt.time;
  if (since < 0) return engine.startedAt.tick + secondsToTicks(since, bpm);
  return heardTick(engine.positionTicks, latency + engine.lookAhead, bpm, loopTicks);
}
const patternTick = (late: number): number | null => (engine.playMode === "pattern" ? playedTick(late, (currentPattern()?.lengthSteps ?? 16) * TICKS_PER_STEP) : null);

/** How long ago an input event really happened: a busy page can hand it over late. */
export const lateness = (timeStamp: number): number => (timeStamp > 0 ? clamp((performance.now() - timeStamp) / 1000, 0, 0.25) : 0);

function startNote(channelId: string, pitch: number, velocity: number, late: number): void {
  if (heldOn && heldOn !== channelId) releaseEverything();
  heldOn = channelId;
  if (held.press(pitch)) endNote(pitch, late);
  const at = { startSec: engine.audioTime - late, tick: patternTick(late) }; // before starting the sound, which takes a moment
  engine.noteOn(channelId, pitch, velocity);
  open.set(pitch, { channelId, drum: false, pitch, velocity, endSec: 0, ...at });
  set({ sounding: held.sounding });
  if (stepping()) enterStep(channelId, pitch, velocity);
}
function endNote(pitch: number, late: number): void {
  engine.noteOff(heldOn, pitch);
  const p = open.get(pitch);
  open.delete(pitch);
  if (p) keep({ ...p, endSec: Math.max(p.startSec, engine.audioTime - late) });
}
function liftNote(pitch: number, late = 0): void {
  if (held.lift(pitch)) endNote(pitch, late);
  set({ sounding: held.sounding });
  if (!held.fingers) nextStep();
}

/** set by the Beat page while it is open: plays, lights and records the pad there. True = it recorded the hit. */
type PadHit = (ch: Channel, velocity: number, late: number) => boolean;
let beatPads: PadHit | null = null;
export const setBeatPads = (fn: PadHit | null): void => { beatPads = fn; };

function hitPad(ch: Channel, velocity: number, late: number): void {
  const sec = engine.audioTime - late;
  const p: Played = { channelId: ch.id, drum: true, pitch: 60, velocity, startSec: sec, endSec: sec, tick: patternTick(late) };
  if (beatPads) { if (!beatPads(ch, velocity, late)) keep(p); return; }
  engine.hitPad(ch.id, velocity);
  keep(p);
}

/** A finished note or hit: into the take when recording, else remembered for Capture. */
function keep(p: Played): void {
  if (take && p.tick !== null) return record(take, p);
  past = [...past.slice(-499), p];
  if (!get().canCapture) set({ canCapture: true });
}

export function releaseEverything(): void {
  for (const pitch of held.sounding) endNote(pitch, 0);
  held.clear();
  keys.clear();
  open.clear();
  if (wheel) { engine.bend(heldOn, 0); engine.mod(heldOn, 0); wheel = false; }
  engine.allNotesOff();
  heldOn = "";
  if (get().sounding.length) set({ sounding: [] });
  nextStep();
}

// ── recording into the pattern ───────────────────────────────────────────────────────────────
interface Take { projectId: string; before: Pattern; touched: Set<string>; notes: number; waiting: Map<Played, ReturnType<typeof setTimeout>>; begins?: ReturnType<typeof setTimeout> }
let take: Take | null = null;

const patchPattern = (id: string, fn: (p: Pattern) => Pattern) => (p: Project): Project => ({ ...p, patterns: p.patterns.map((x) => (x.id === id ? fn(x) : x)) });

function record(t: Take, p: Played): void {
  // a note the grid pulls ahead waits until the loop has passed that spot, or this pass would play it again
  const { bpm, swing } = studio().project;
  const wait = ticksToSeconds(pulledForward(p.tick!, quantize(), t.before.swing || swing), bpm) - (p.endSec - p.startSec);
  t.waiting.set(p, setTimeout(() => write(t, p), Math.max(0, wait * 1000)));
}
function write(t: Take, p: Played): void {
  clearTimeout(t.waiting.get(p));
  t.waiting.delete(p);
  studio().update((project) => patchPattern(t.before.id, (x) => {
    const r = writePlayed(x, [p], { bpm: project.bpm, swing: project.swing, q: quantize(), newId: () => newId("n") });
    if (!r.written) return x;
    t.notes++;
    t.touched.add(p.channelId);
    return r.pattern;
  })(project), { undoable: false });
}

export async function startRecording(): Promise<void> {
  const s = studio(), pattern = currentPattern(s), channel = currentChannel(s);
  if (take) return;
  if (!pattern || !channel) return s.toast("Add a channel and a pattern first");
  s.select({ patternId: pattern.id, channelId: channel.id });
  if (s.playMode !== "pattern") s.setPlayMode("pattern");
  const t: Take = take = { projectId: s.project.id, before: pattern, touched: new Set(), notes: 0, waiting: new Map() };
  set({ rec: "count-in" });
  if (get().replace) {
    t.touched.add(channel.id);
    s.update(patchPattern(pattern.id, (x) => ({ ...x, notes: { ...x.notes, [channel.id]: [] }, steps: channel.instrument.type === "drum-sound" ? { ...x.steps, [channel.id]: [] } : x.steps })), { undoable: false });
  }
  if (!engine.playing) await engine.play(0, s.project.countInBars);
  if (take !== t) return;
  if (!engine.playing) return stopRecording();
  t.begins = setTimeout(() => set({ rec: "recording" }), Math.max(0, engine.startedAt.time - engine.audioTime) * 1000);
}

/** Close the take: held notes end here, and everything it wrote becomes one undo step. */
export function stopRecording(): void {
  const t = take;
  if (!t) return;
  take = null;
  clearTimeout(t.begins);
  const s = studio(), sameSong = s.project.id === t.projectId;
  if (sameSong) {
    for (const p of [...open.values()]) if (p.tick !== null) record(t, { ...p, endSec: Math.max(p.startSec, engine.audioTime) });
    for (const p of [...t.waiting.keys()]) write(t, p);
    if (t.touched.size) {
      const restore = patchPattern(t.before.id, (x) => restoreChannels(x, t.before, t.touched));
      if (t.notes) s.pushUndo(restore(studio().project));
      else s.update(restore, { undoable: false }); // Replace, but nothing was played: the old notes come back
    }
  } else for (const id of t.waiting.values()) clearTimeout(id);
  open.clear(); // still sounding if held, but already written
  set({ rec: "off" });
  if (sameSong) s.toast(t.notes ? `Recorded ${t.notes} note${t.notes === 1 ? "" : "s"}. ⌘Z takes back the whole take` : "Nothing was played, so nothing changed");
}
export const toggleRecording = (): void => { if (take) stopRecording(); else void startRecording(); };

/** Turn what you just played, while not recording, into notes. */
export function capture(): void {
  const s = studio(), pattern = currentPattern(s), here = new Set(s.project.channels.map((c) => c.id));
  if (!pattern) return;
  const loop = pattern.lengthSteps * TICKS_PER_STEP;
  const got = captureWindow(past.filter((p) => here.has(p.channelId)), loop, s.project.bpm);
  if (!got.length) return s.toast("Play something first, then press Capture");
  const atTick = (Math.round(engine.positionTicks / TICKS_PER_STEP) * TICKS_PER_STEP) % loop;
  s.update(patchPattern(pattern.id, (x) => writePlayed(x, got, { bpm: s.project.bpm, swing: s.project.swing, q: quantize(), atTick, newId: () => newId("n") }).pattern));
  past = [];
  set({ canCapture: false });
  s.toast(`Captured ${got.length} note${got.length === 1 ? "" : "s"} into “${pattern.name}”`, "success");
}

// ── step input ───────────────────────────────────────────────────────────────────────────────
let entered = 0; // notes written at the cursor since it last moved
const stepping = (): boolean => { const s = studio(); return get().step && !take && s.tab === "piano-roll" && s.prTool === "pencil"; };
const stepGrid = (): number => { const s = studio(); return s.snap === "none" ? TICKS_PER_STEP : snapTicks(s.snap as SnapValue, s.project.timeSignature); };
const moveStep = (by: number): void => {
  const loop = (currentPattern()?.lengthSteps ?? 16) * TICKS_PER_STEP;
  set({ stepTick: (((get().stepTick + by) % loop) + loop) % loop });
  entered = 0;
};
export function toggleStepInput(): void {
  const on = !get().step;
  if (on) studio().setPrTool("pencil");
  set({ step: on });
  if (on) { const g = stepGrid(), loop = (currentPattern()?.lengthSteps ?? 16) * TICKS_PER_STEP; set({ stepTick: (Math.floor(engine.positionTicks / g) * g) % loop }); }
  entered = 0;
}
function enterStep(channelId: string, pitch: number, velocity: number): void {
  const pattern = currentPattern();
  if (!pattern) return;
  const startTick = get().stepTick % (pattern.lengthSteps * TICKS_PER_STEP), lengthTicks = Math.min(stepGrid(), pattern.lengthSteps * TICKS_PER_STEP - startTick);
  const note = { id: newId("n"), pitch, startTick, lengthTicks, velocity, pan: 0, probability: 1 };
  studio().update(patchPattern(pattern.id, (x) => ({ ...x, notes: { ...x.notes, [channelId]: [...(x.notes[channelId] ?? []).filter((n) => n.startTick !== startTick || n.pitch !== pitch), note] } })), { undoable: entered === 0 }); // a chord is one undo
  entered++;
}
const nextStep = (): void => { if (entered) moveStep(stepGrid()); };
export const stepRest = (): void => moveStep(stepGrid());
/** back one step, clearing what is there */
export function stepBack(): void {
  if (!get().stepTick) return;
  moveStep(-stepGrid());
  const pattern = currentPattern(), ch = currentChannel(), at = get().stepTick;
  if (pattern && ch && pattern.notes[ch.id]?.some((n) => n.startTick === at)) studio().update(patchPattern(pattern.id, (x) => ({ ...x, notes: { ...x.notes, [ch.id]: x.notes[ch.id]!.filter((n) => n.startTick !== at) } })));
}

// ── typing keyboard ──────────────────────────────────────────────────────────────────────────
export function setTyping(on: boolean): void { if (!on) releaseEverything(); set({ typing: on }); }
export const shiftOctave = (by: number): void => setLivePrefs({ octave: clamp(get().octave + by, 0, 8) });
export const shiftVelocity = (by: number): void => setLivePrefs({ velocity: clamp(Math.round((get().velocity + by) * 10) / 10, 0.1, 1) });

/** true = the key was music, not a shortcut */
function typingDown(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) { // a Mac never reports letters released while ⌘ is down
    for (const k of [...keys.keys()]) if (!k.startsWith("midi")) typingUp(k);
    return false;
  }
  if (keyIsTaken(document.activeElement as HTMLElement | null, e.key)) return false;
  if (stepping() && (e.key === "Backspace" || e.key === ".")) {
    if (e.key === ".") stepRest(); else stepBack();
    return true;
  }
  const s = get();
  if (!s.typing) return false;
  const semis = TYPING_KEYS[e.code];
  if (semis === undefined) {
    if (e.code === "KeyZ" || e.code === "KeyX") shiftOctave(e.code === "KeyZ" ? -1 : 1);
    else if (e.code === "KeyC" || e.code === "KeyV") shiftVelocity(e.code === "KeyC" ? -0.1 : 0.1);
    else return false;
    return true;
  }
  const ch = currentChannel();
  if (e.repeat || keys.has(e.code) || !ch) return true;
  const late = lateness(e.timeStamp);
  if (ch.instrument.type === "drum-sound") { const pad = padChannels(studio().project)[semis]; if (pad) hitPad(pad, s.velocity, late); return true; }
  const pitch = Math.min(127, (s.octave + 1) * 12 + semis);
  startNote(ch.id, pitch, s.velocity, late); // may let go of another channel's keys, so note the key after
  keys.set(e.code, pitch);
  return true;
}
function typingUp(key: string, late = 0): void {
  const pitch = keys.get(key);
  if (pitch === undefined) return;
  keys.delete(key);
  liftNote(pitch, late);
}

// ── MIDI ─────────────────────────────────────────────────────────────────────────────────────
let stopMidi: (() => void) | null = null;
const FIRST_PAD = 36;

export async function setMidi(on: boolean): Promise<void> {
  if (!on) {
    stopMidi?.();
    stopMidi = null;
    releaseEverything();
    setLivePrefs({ midi: false });
    return set({ midiStatus: midiSupported() ? "off" : "unsupported", devices: [], learning: null });
  }
  if (!midiSupported()) return set({ midiStatus: "unsupported" });
  if (stopMidi || get().midiStatus === "asking") return;
  set({ midiStatus: "asking" });
  try {
    stopMidi = await listenToMidi({ onMessage, onDevices: (devices) => set({ devices }), onGone: releaseEverything });
    set({ midiStatus: "on" });
    setLivePrefs({ midi: true });
  } catch { set({ midiStatus: "refused" }); }
}

/** how far the pitch wheel goes, in semitones: Forge has a control for it, everything else bends by a tone */
const bendRange = (c: Channel): number => (c.instrument.type === "synth" && c.instrument.params.bendRange) || 2;

/** which key of which controller: two of them can hold the same note, an octave setting apart */
const midiKey = (device: string, ch: number, note: number): string => `midi|${device}|${ch}|${note}`;

function onMessage(m: MidiMessage, device: string, timeStamp: number): void {
  const s = get();
  if ((s.device !== "all" && s.device !== device) || (s.channel && s.channel !== m.ch)) return;
  const late = lateness(timeStamp);
  if (m.type === "on" || m.type === "cc") {
    const source = m.type === "on" ? `note:${m.note}:${m.ch}` : `cc:${m.num}:${m.ch}`;
    if (s.learning && (m.type === "cc" ? m.num !== 64 && m.num < 120 : isButton(s.learning))) return link(source, s.learning);
    const tied = s.links.find((l) => l.source === source);
    if (tied) return moved(tied, m.type === "on" ? 1 : m.value / 127);
  }
  const ch = currentChannel();
  if (m.type === "on") {
    if (!ch) return;
    const velocity = velocityOf(m.velocity, s.curve, s.fixedVelocity);
    const drum = ch.instrument.type === "drum-sound";
    if (s.pads || drum) {
      const pad = padChannels(studio().project)[m.note - FIRST_PAD] ?? (s.pads ? undefined : ch); // a key outside the pads plays the selected drum
      if (pad) hitPad(pad, velocity, late);
      return;
    }
    const pitch = clamp(m.note + s.midiOctave * 12, 0, 127), key = midiKey(device, m.ch, m.note);
    typingUp(key, late); // a controller that never sent its key-up
    startNote(ch.id, pitch, velocity, late);
    keys.set(key, pitch);
  } else if (m.type === "off") typingUp(midiKey(device, m.ch, m.note), late);
  else if (m.type === "cc" && m.num === 64) {
    for (const pitch of held.pedal(m.value >= 64)) endNote(pitch, late);
    set({ sounding: held.sounding });
  } else if (m.type === "cc" && (m.num === 120 || m.num === 123)) releaseEverything();
  else if (ch && m.type === "bend") { heldOn ||= ch.id; wheel = true; engine.bend(ch.id, m.amount * bendRange(ch)); }
  else if (ch && (m.type === "pressure" || (m.type === "cc" && m.num === 1))) { heldOn ||= ch.id; wheel = true; engine.mod(ch.id, m.value / 127); }
}

// ── MIDI learn ───────────────────────────────────────────────────────────────────────────────
const setLinks = (links: MidiLink[]): void => { set({ links }); saveLinks(links); };
export const learn = (target: LearnTarget | null): void => set({ learning: target });
export const unlink = (target: LearnTarget): void => setLinks(get().links.filter((l) => !sameTarget(l.target, target)));
function link(source: string, target: LearnTarget): void {
  setLinks([...get().links.filter((l) => l.source !== source && !sameTarget(l.target, target)), { source, target }]);
  set({ learning: null });
  buttons.set(source, 1); // the press that taught it doesn't also fire it
  studio().toast(`Linked to ${targetName(target)}`, "success");
}

const buttons = new Map<string, number>();
const knobs = new Map<string, Takeover>();
const turned = new Map<MidiLink, number>();
function moved(l: MidiLink, value: number): void {
  if (l.target.kind === "transport" || l.target.kind === "launch") {
    const was = l.source.startsWith("note") ? 0 : buttons.get(l.source) ?? 0;
    buttons.set(l.source, value);
    if (value < 0.5 || was >= 0.5) return;
    if (l.target.kind === "launch") launchByPlace(l.target);
    else if (l.target.action === "stop") engine.stop();
    else if (l.target.action === "play") { if (playOnLive()) return; if (engine.playing) engine.pause(); else void engine.play(); }
    else { if (!take) studio().setTab("piano-roll"); toggleRecording(); }
    return;
  }
  if (!turned.size) requestAnimationFrame(turnKnobs); // a fast sweep sends hundreds of values a second
  turned.set(l, value);
}
function turnKnobs(): void {
  for (const [l, value] of turned) {
    const c = controlFor(studio().project, l.target);
    if (!c) continue;
    const r = takeover(knobs.get(l.source) ?? { last: null, sent: null }, value, c.value);
    knobs.set(l.source, r.state);
    if (!r.apply) continue;
    sliderInput(l as unknown as EventTarget); // one turn of the knob = one undo step
    studio().update(() => c.set(value));
  }
  turned.clear();
}

// ── hooks into the page ──────────────────────────────────────────────────────────────────────
const soundOf = (c?: Channel): string => { const i = c?.instrument; return !i ? "" : i.type === "synth" ? `${i.synthId}|${i.presetId}` : i.type === "sampler" ? `${i.assetId}` : i.kitId; };

export function installLivePlay(): () => void {
  const down = (e: KeyboardEvent) => { if (typingDown(e)) { e.preventDefault(); e.stopImmediatePropagation(); } };
  const up = (e: KeyboardEvent) => typingUp(e.code, lateness(e.timeStamp));
  const hidden = () => { if (document.visibilityState === "hidden") releaseEverything(); };
  window.addEventListener("keydown", down, true); // before every page's own shortcuts
  window.addEventListener("keyup", up, true);
  window.addEventListener("blur", releaseEverything);
  window.addEventListener("pagehide", releaseEverything);
  document.addEventListener("visibilitychange", hidden);
  const unsubscribe = useStudio.subscribe((s, was) => {
    const newSong = s.project.id !== was.project.id;
    if (take && (newSong || (was.playing && !s.playing) || s.playMode !== "pattern" || s.selection.patternId !== was.selection.patternId || s.selection.channelId !== was.selection.channelId)) stopRecording();
    if (newSong) { past = []; set({ canCapture: false, stepTick: 0 }); }
    if (newSong || s.selection.channelId !== was.selection.channelId || (s.project.channels !== was.project.channels && soundOf(currentChannel(s)) !== soundOf(currentChannel(was)))) releaseEverything();
  });
  if (get().midi) { // turned on before: listen again, unless the browser would have to ask
    if (!midiSupported()) set({ midiStatus: "unsupported" });
    else void navigator.permissions?.query({ name: "midi" as PermissionName }).then((p) => { if (p.state === "granted") void setMidi(true); }).catch(() => {});
  }
  return () => {
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("keyup", up, true);
    window.removeEventListener("blur", releaseEverything);
    window.removeEventListener("pagehide", releaseEverything);
    document.removeEventListener("visibilitychange", hidden);
    unsubscribe();
  };
}
