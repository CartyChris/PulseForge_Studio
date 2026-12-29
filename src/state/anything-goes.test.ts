/**
 * Whatever you do, in whatever order, the song can always be saved, opened again and undone: 2,000 seeded random actions
 * through the real store, checked against the project format, a save/open round trip and the undo list.
 */
import { describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { continuePattern } from "../../shared/continue-pattern";
import { BLUEPRINTS } from "../../shared/blueprints";
import { DawCommandSchema, type DawCommand } from "../../shared/commands";
import * as harmony from "../../shared/harmony";
import { autoColumns, gridOf, placeSlot, scenesFromPatterns, scenesFromSections, setSlot, writePerformance } from "../../shared/launcher";
import * as notetools from "../../shared/notetools";
import * as patterntools from "../../shared/patterntools";
import { createEmptyProject, EffectTypeSchema, forSaving, migrateProject, newId, ProjectSchema, type Note, type Project, type Step } from "../../shared/project";
import * as rolltools from "../../shared/rolltools";
import { EFFECT_DEFS } from "../engine/effects";
import { DRUM_KITS } from "../engine/kits";
import { INSTRUMENT_PRESETS } from "../engine/instruments";
import { autoMixCommands } from "../ai/producer-agent";
import { produced } from "../storage/projects";
import { automateControl, automationTargets } from "./automation-targets";
import { applyBlueprint } from "./blueprint";
import { useStudio } from "./store";
import { copyToOther, switchTo } from "../ui/fx/ab";

const json = (p: Project) => JSON.stringify(p);
const plain = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function player(seed: number) {
  const r = rolltools.seeded(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1)), num = (lo: number, hi: number) => lo + r() * (hi - lo);
  const pick = <T,>(list: readonly T[]): T => list[int(0, list.length - 1)] as T;
  const st = useStudio.getState, song = () => st().project;
  const maybe = <T,>(v: T): T | undefined => (r() < 0.5 ? v : undefined);
  const editNotes = (fn: (notes: Note[]) => Note[]) => () => {
    const pat = pick(song().patterns), ch = pick(Object.keys(pat.notes).length ? Object.keys(pat.notes) : song().channels.map((c) => c.id));
    st().update((p) => ({ ...p, patterns: p.patterns.map((x) => (x.id === pat.id ? { ...x, notes: { ...x.notes, [ch]: fn(x.notes[ch] ?? []) } } : x)) }));
  };
  const editSteps = (fn: (steps: Step[], length: number) => Step[]) => () => {
    const pat = pick(song().patterns), ch = pick(song().channels).id;
    st().update((p) => ({ ...p, patterns: p.patterns.map((x) => (x.id === pat.id ? { ...x, steps: { ...x.steps, [ch]: fn(x.steps[ch] ?? [], x.lengthSteps) } } : x)) }));
  };
  const scale = [0, 2, 3, 5, 7, 8, 10];
  /** a command the way the AI or a menu would send it; ids sometimes point at nothing */
  const command = (): DawCommand => {
    const p = song(), id = (list: readonly { id: string }[]) => (list.length && r() > 0.03 ? pick(list).id : "gone");
    const pat = id(p.patterns), ch = id(p.channels), mx = id(p.mixer.channels), trk = id(p.tracks), clip = id(p.clips), tick = int(0, 6000);
    const strip = p.mixer.channels.find((c) => c.id === mx), fx = strip?.effects.length ? pick(strip.effects) : null;
    const type = pick(EffectTypeSchema.options), d = pick(EFFECT_DEFS[type].params);
    const targets = automationTargets(p);
    const raw = pick<() => unknown>([
      () => ({ type: "setBpm", bpm: num(20, 400) }), () => ({ type: "setSwing", swing: r() }), () => ({ type: "setKeyScale", key: pick(["C", "F#", "Bb"]), scale: "minor" }),
      () => ({ type: "createTrack", name: "Tr\u00e4ck \u266b", kind: pick(["pattern", "audio", "group"]) }), () => ({ type: "renameTrack", trackId: trk, name: "" }),
      () => ({ type: "createChannel", name: "Open Hat", instrument: { type: "drum-sound", kitId: pick(DRUM_KITS).id, soundId: "x/hat-open" } }),
      () => ({ type: "createChannel", name: "Pads", instrument: { type: "sampler", assetId: null, params: { filterQ: maybe(3), zones: maybe([{ assetId: "gone", root: 60, lo: 0, hi: 127 }]) } } }),
      () => ({ type: "createPattern", name: "P", lengthSteps: int(1, 256) }),
      () => ({ type: "setSteps", patternId: pat, channelId: ch, steps: Array.from({ length: int(0, 12) }, () => ({ index: int(0, 40), velocity: r(), probability: r(), micro: num(-12, 12), ratchet: maybe(int(1, 8)), pitch: maybe(int(-24, 24)), every: maybe([1, 4]) })) }),
      () => ({ type: "setChannelLength", patternId: pat, channelId: ch, lengthSteps: maybe(int(1, 256)) ?? null }), () => ({ type: "setChokeGroup", channelId: ch, group: maybe(int(1, 8)) ?? null }),
      () => ({ type: "addNotes", patternId: pat, channelId: ch, replace: r() < 0.2, notes: Array.from({ length: int(1, 8) }, () => ({ pitch: int(0, 127), startTick: num(0, 1500), lengthTicks: num(1, 400), velocity: r(), slide: maybe(true) })) }),
      () => ({ type: "placePatternClip", trackId: trk, patternId: pat, startTick: tick }), () => ({ type: "moveClip", clipId: clip, startTick: tick, trackId: maybe(trk) }), () => ({ type: "trimClip", clipId: clip, startTick: tick, lengthTicks: num(1, 900), offsetTicks: maybe(num(0, 900)) }),
      () => ({ type: "splitClip", clipId: clip, atTick: (p.clips.find((c) => c.id === clip)?.startTick ?? 0) + num(0, 300) }), () => ({ type: "deleteClip", clipId: clip }), () => ({ type: "setClipGain", clipId: clip, gainDb: num(-48, 24) }), () => ({ type: "setClipFades", clipId: clip, fadeInTicks: num(0, 500) }),
      () => ({ type: "duplicateSection", startTick: tick, lengthTicks: int(1, 1500), toTick: tick + 1500, name: maybe("Again") }), () => ({ type: "addSection", name: "Hook", startTick: tick, lengthTicks: int(1, 3000) }), () => ({ type: "addMarker", name: "x", tick }),
      () => ({ type: "setTrackVolume", mixerChannelId: mx, volumeDb: num(-60, 12) }), () => ({ type: "setTrackPan", mixerChannelId: mx, pan: num(-1, 1) }),
      () => ({ type: "addEffect", mixerChannelId: mx, effectType: type, params: { [d.key]: num(-1e6, 1e6) } }), () => ({ type: "setEffectParameter", mixerChannelId: mx, effectId: fx?.id ?? "gone", param: d.key, value: num(-1e6, 1e6) }), () => ({ type: "removeEffect", mixerChannelId: mx, effectId: fx?.id ?? "gone" }),
      () => ({ type: "createBus", name: "Bus" }), () => ({ type: "addSend", fromMixerChannelId: mx, toMixerChannelId: id(p.mixer.channels) }), () => ({ type: "setSidechain", mixerChannelId: mx, fromMixerChannelId: id(p.mixer.channels) }),
      () => ({ type: "createAutomation", trackId: trk, target: pick(targets).target, startTick: tick, lengthTicks: 384, points: [{ tick: 0, value: r() }, { tick: int(0, 384), value: r(), curve: num(-1, 1) }] }),
      () => ({ type: "quantizeNotes", patternId: pat, channelId: ch, grid: pick(["bar", "beat", "1/8", "step"]), amount: r() }), () => ({ type: "humanizeNotes", patternId: pat, channelId: ch }), () => ({ type: "transposeNotes", patternId: pat, channelId: ch, semitones: int(-48, 48) }),
      () => ({ type: "setChannelPreset", channelId: ch, presetId: pick(INSTRUMENT_PRESETS).id }), () => ({ type: "setChannelDrumSound", channelId: ch, kitId: pick(DRUM_KITS).id, sound: "snare" }), () => ({ type: "setChannelVolume", channelId: ch, volumeDb: num(-60, 12) }),
      () => ({ type: "setDrumGrid", patternId: pat, channelId: ch, grid: pick(["x...X...r...R...", "x-x-|o.g.", "."]) }), () => ({ type: "setPatternSwing", patternId: pat, swing: r() }),
    ])();
    return DawCommandSchema.parse(raw);
  };
  const live = () => { const p = song(), g = gridOf(p); return g.columns.length ? g : { ...g, columns: autoColumns(p.channels) }; };
  const slot = () => { const g = live(); return g.scenes.length && g.columns.length ? { sceneId: pick(g.scenes).id, columnId: pick(g.columns).id } : null; };
  const actions: Array<[string, () => void]> = [
    ["command", () => st().dispatch(command())], ["command", () => st().dispatch(command())], ["command", () => st().dispatch(command())], ["command", () => st().dispatch(command())],
    ["plan", () => void st().dispatchMany([command(), command(), command()], "the AI's edit plan")],
    ["undo", () => st().undo()], ["redo", () => st().redo()], ["jump", () => st().jumpTo(int(0, st().undoStack.length + st().redoStack.length))],
    ["strum", editNotes((n) => notetools.strum(n, num(0, 200), pick(["up", "down"])))], ["flam", editNotes((n) => notetools.flam(n, num(0, 40)))], ["roll", editNotes((n) => notetools.roll(n.slice(0, 20), int(2, 8), "up"))],
    ["ramp", editNotes((n) => notetools.velocityRamp(n, num(0, 1), num(0, 1)))], ["scale", editNotes((n) => notetools.snapToScale(n, 2, scale))], ["nudge", editNotes((n) => notetools.nudge(n, num(-300, 300)))], ["length", editNotes((n) => notetools.scaleLength(n, num(0.01, 4)))],
    ["invert", editNotes((n) => notetools.invertPitches(n))], ["reverse", editNotes(notetools.retrograde)], ["harmonize", editNotes((n) => (n.length > 60 ? n : notetools.harmonize(n, int(-24, 24))))], ["overlaps", editNotes(notetools.removeOverlaps)],
    ["glue", editNotes((n) => rolltools.glue(n))], ["split", editNotes((n) => (n.length > 60 ? n : rolltools.splitInto(n, int(2, 8))))], ["split at", editNotes((n) => rolltools.splitAt(n, num(0, 900)))], ["quantize", editNotes((n) => rolltools.quantize(n, { grid: pick([6, 24, 32]), strength: r(), swing: r(), starts: true, ends: r() < 0.5 } as never))],
    ["legato", editNotes(rolltools.legato)], ["tighten", editNotes((n) => rolltools.tightenStrum(n))], ["time scale", editNotes((n) => rolltools.timeScale(n, num(0.1, 3)))], ["range", editNotes((n) => rolltools.limitRange(n, 40, 80))], ["thin", editNotes((n) => rolltools.thinOut(n, r()))],
    ["humanize", editNotes((n) => rolltools.humanize(n, { ticks: 20, velocity: 0.5 }, r))], ["velocity", editNotes((n) => rolltools.compressVelocity(n, num(0, 1)))], ["random velocity", editNotes((n) => rolltools.randomizeVelocity(n, 1, r))], ["chop", editNotes((n) => (n.length > 40 ? n : rolltools.chopToRhythm(n, pick(rolltools.CHOP_RHYTHMS).id)))],
    ["mute", editNotes((n) => rolltools.toggleMuted(n, new Set(n.filter(() => r() < 0.5).map((x) => x.id))))], ["lane", editNotes((n) => rolltools.laneStroke(n, pick(["velocity", "pan", "chance"]), { tick: 0, h: num(-0.5, 1.5) }, { tick: 900, h: num(-0.5, 1.5) }, new Set(n.map((x) => x.id)), 24))],
    ["voice lead", editNotes(harmony.voiceLead)], ["open voicing", editNotes(harmony.openVoicing)], ["sevenths", editNotes((n) => (n.length > 60 ? n : harmony.addSevenths(n, 0, scale)))], ["transpose", editNotes((n) => harmony.transpose(n, int(-60, 60)))], ["in key", editNotes((n) => harmony.transposeInKey(n, int(-40, 40), 0, scale))], ["mirror", editNotes((n) => harmony.mirrorInKey(n, 0, scale))],
    ["fill", editSteps((s, n) => patterntools.fillLastBeat(s, n))], ["ghosts", editSteps((s, n) => patterntools.ghostNotes(s, n, r()))], ["shift", editSteps((s, n) => patterntools.shiftSteps(s, int(-9, 9), n))], ["accent", editSteps((s) => patterntools.accentEvery(s, int(1, 5), num(-1, 1)))],
    ["ratchet", editSteps((s) => patterntools.ratchet(s, s[0]?.index ?? 0, int(1, 8)))], ["tap", editSteps((s, n) => patterntools.recordTap(s, num(0, 3000), n, r(), r() < 0.5, pick([0, 12])))], ["steps", editSteps((s) => patterntools.patchSteps(s, 0, 16, { pan: num(-1, 1), pitch: int(-24, 24), every: pick([null, [2, 4]]) }))], ["nudge steps", editSteps((s, n) => patterntools.nudgeSteps(s, 0, 8, int(-5, 5), n))],
    ["poly", editSteps((_s, n) => patterntools.polyrhythm(n, int(1, 7), int(0, 4)))],
    ["mix A/B", () => st().update((p) => switchTo(p, pick(["a", "b"])))], ["copy mix", () => st().update(copyToOther)],
    ["automate", () => { const t = pick(automationTargets(song())).target; st().update((p) => automateControl(p, t, r()).project); }],
    ["blueprint", () => { if (song().clips.length < 200) st().update((p) => applyBlueprint(p, pick(BLUEPRINTS), pick(p.patterns).id, pick(["replace", "append"])).project); }],
    ["continue", () => st().update((p) => (p.patterns.length > 60 ? p : { ...p, patterns: [...p.patterns, continuePattern(pick(p.patterns), p.channels, int(1, 1e6))] }))],
    ["scenes", () => st().update((p) => { const g = live(); return { ...p, live: { ...g, scenes: (r() < 0.5 ? scenesFromPatterns(p, g) : scenesFromSections(p, g)).slice(0, 60) } }; })],
    ["slot", () => { const at = slot(); if (at) st().update((p) => ({ ...p, live: setSlot(live(), at, maybe(pick(p.patterns).id) ?? null) })); }],
    ["move slot", () => { const a = slot(), b = slot(); if (a && b) st().update((p) => ({ ...p, live: placeSlot(live(), a, b, r() < 0.5) })); }],
    ["performance", () => { const p = song(), g = live(); if (!g.columns.length || p.clips.length > 300) return; const from = int(0, 3) * 384; st().update((x) => writePerformance(x, g.columns, [{ trackId: pick(g.columns).id, patternId: pick(p.patterns).id, startTick: from, endTick: maybe(from + int(1, 2000)) ?? null }], from, from + 1536, pick(["after", "replace", "over"])).project); }],
    ["auto-mix", () => { const { commands } = autoMixCommands(song(), { lufs: num(-40, -3), peakDb: num(-20, 6), rmsDb: -20, crestDb: 8, low: r(), mid: r(), high: r(), width: r(), bands: {} } as never, -14); if (commands.length) st().dispatchMany(commands, "Auto-mix"); }],
    ["delete channel", () => st().update((p) => (p.channels.length < 4 ? p : { ...p, channels: p.channels.filter((c) => c.id !== p.channels[0]!.id) }))],
  ];
  return { r, pick, actions };
}

/** an action may refuse, in words, and then nothing has changed; a crash is a bug */
function attempt(act: () => void): void {
  const before = useStudio.getState().project;
  try { act(); } catch (e) { if (!(e instanceof Error) || e.constructor !== Error || useStudio.getState().project !== before) throw e; }
}

const start = (): Project => migrateProject({ ...produced("Any\u00f3n \ud83c\udfb9", { genre: "trap", seed: 5, bpm: 140 }), id: newId("proj") });

describe("anything you can do", () => {
  it("leaves a song that can be saved and opened, 2,000 random actions long", () => {
    useStudio.getState().setProject(start());
    const { pick, actions } = player(20261229);
    let applied = 0;
    for (let i = 1; i <= 2000; i++) {
      const [what, act] = pick(actions), before = useStudio.getState();
      attempt(act);
      const now = useStudio.getState();
      if (now.project === before.project) continue;
      applied++;
      const checked = ProjectSchema.safeParse(now.project);
      if (!checked.success) throw new Error(`action ${i} (${what}) made an invalid song: ${JSON.stringify(checked.error.issues.slice(0, 3))}`);
      if (!["undo", "redo", "jump"].includes(what)) {
        // one step, and undo goes back to exactly where it was
        if (now.undoStack.length !== Math.min(80, before.undoStack.length + 1) || now.undoStack.at(-1) !== before.project) throw new Error(`action ${i} (${what}) took ${now.undoStack.length - before.undoStack.length} undo steps`);
      }
      if (i % 100 === 0) expect(json(migrateProject(plain(forSaving(now.project)))), `after action ${i} (${what})`).toBe(json(migrateProject(plain(now.project))));
    }
    expect(applied).toBeGreaterThan(1200);
  }, 60_000);

  it("walks the whole undo list back and forth to exactly the same songs", () => {
    useStudio.getState().setProject(createEmptyProject("Undo", 100));
    useStudio.getState().setProject(start());
    const { pick, actions } = player(7);
    const edits = actions.filter(([w]) => !["undo", "redo", "jump"].includes(w)), seen = [useStudio.getState().project];
    while (seen.length < 60) { const was = useStudio.getState().project; attempt(pick(edits)[1]); if (useStudio.getState().project !== was) seen.push(useStudio.getState().project); }
    for (const k of [0, 59, 30, 31, 5, 58]) { useStudio.getState().jumpTo(k); expect(useStudio.getState().project === seen[k], `step ${k}`).toBe(true); }
    for (let k = 57; k >= 0; k--) { useStudio.getState().undo(); expect(useStudio.getState().project === seen[k], `undo to ${k}`).toBe(true); }
    for (let k = 1; k < 60; k++) { useStudio.getState().redo(); expect(useStudio.getState().project === seen[k], `redo to ${k}`).toBe(true); }
  }, 30_000);
});
