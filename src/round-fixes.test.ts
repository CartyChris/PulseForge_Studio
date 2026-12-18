/** Checks for this round's fixes: each fails if its fix is undone. */
import { describe, it, expect } from "vitest";
import "fake-indexeddb/auto";
import { createEmptyProject, MASTER_ID, type Project } from "../shared/project";
import { buildEventList } from "./engine/events";
import { regionEvents } from "./engine/playback-plan";
import { planStems } from "./audio/stems";
import { songToMidi } from "./audio/song-midi";
import { writeMidi, parseMidi } from "./midi";
import { keyIsTaken } from "./keys";
import { continuesGesture, endGesture, pressStart, pressEnd, sliderInput } from "./state/undo-gesture";
import { foldTail } from "../shared/wav";
import { saveProject, listProjects, pushRecent, recentProjects } from "./storage/projects";

const ch = (id: string, name: string, instrument: object, mixerChannelId: string | null = null) =>
  ({ id, name, color: "#fff", instrument, volumeDb: 0, pan: 0, muted: false, soloed: false, mixerChannelId }) as Project["channels"][number];
const clip = (o: Partial<Project["clips"][number]>) => ({
  id: "c1", trackId: "t1", kind: "pattern", patternId: "pat1", startTick: 0, lengthTicks: 384, muted: false, offsetTicks: 0,
  gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [], ...o,
}) as Project["clips"][number];

function song(): Project {
  const p = createEmptyProject("t", 120);
  p.channels = [ch("ch_kick", "Kick", { type: "drum-sound", kitId: "trap-808", soundId: "trap-808/kick" })];
  p.patterns = [{ id: "pat1", name: "P", color: "#fff", lengthSteps: 16, swing: 0, notes: {},
    steps: { ch_kick: [{ index: 0, velocity: 1, probability: 1, micro: -6 }, { index: 8, velocity: 1, probability: 1, micro: 0 }] } }];
  p.tracks = [{ id: "t1", name: "T", color: "#fff", kind: "pattern", height: 56, muted: false, soloed: false, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null }];
  p.clips = [clip({})];
  return p;
}

describe("pattern clips", () => {
  it("keeps a downbeat nudged early instead of dropping it", () => {
    expect(buildEventList(song()).drums.map((d) => d.tick)).toEqual([0, 192]);
  });
  it("a clip split in two plays exactly what the whole clip played", () => {
    const whole = song(); whole.clips = [clip({ lengthTicks: 1536 })];
    const split = song(); split.clips = [clip({ id: "a", lengthTicks: 960 }), clip({ id: "b", startTick: 960, offsetTicks: 960, lengthTicks: 576 })];
    expect(buildEventList(split).drums.map((d) => d.tick)).toEqual(buildEventList(whole).drums.map((d) => d.tick));
  });
});

describe("region render", () => {
  it("cuts both ends and stops notes at the region end", () => {
    const ev = { notes: [{ tick: 100, durTicks: 500, channelId: "x", pitch: 60, velocity: 1, probability: 1, pan: 0 }], drums: [{ tick: 50, channelId: "k", velocity: 1, probability: 1 }, { tick: 400, channelId: "k", velocity: 1, probability: 1 }], audio: [], automation: [], endTick: 1000 };
    const r = regionEvents(ev, 96, 384, 120);
    expect(r.drums).toHaveLength(0);
    expect(r.notes[0]!.tick).toBe(4);
    expect(r.notes[0]!.durTicks).toBeLessThanOrEqual(384 - 96 - 4);
  });
});

describe("stems", () => {
  it("one per part, each with the reverb it sends to, and direct parts get their own", () => {
    const p = song();
    p.mixer.channels.push(
      { ...p.mixer.channels[0]!, id: "m_bass", name: "Bass", kind: "track", outputId: null, sends: [{ toChannelId: "m_verb", levelDb: -10, preFader: false }], sidechainFromId: "m_kick" },
      { ...p.mixer.channels[0]!, id: "m_verb", name: "Reverb", kind: "bus", outputId: null, sends: [], sidechainFromId: null },
      { ...p.mixer.channels[0]!, id: "m_kick", name: "Kick bus", kind: "track", outputId: null, sends: [], sidechainFromId: null },
    );
    p.channels.push(ch("ch_bass", "808", { type: "synth", synthId: "bass808", presetId: "bass-808", params: {} }, "m_bass"));
    p.channels.push(ch("ch_k2", "Kick 2", { type: "drum-sound", kitId: "trap-808", soundId: "trap-808/kick" }, "m_kick"));
    const stems = planStems(p);
    expect(stems.map((s) => s.name)).toEqual(["Bass", "Kick bus", "Kick"]);
    const bass = stems[0]!;
    const mix = new Map(bass.project.mixer.channels.map((c) => [c.id, c]));
    expect(mix.get("m_verb")!.muted).toBe(false); // its reverb comes with it
    expect(bass.sources.has("ch_k2")).toBe(true); // the key still plays, so the bass still ducks
    expect(mix.get("m_kick")!.outputId).not.toBe(MASTER_ID); // ...into a muted bus, not the file
    expect(mix.get(mix.get("m_kick")!.outputId!)!.muted).toBe(true);
    expect(stems[2]!.sources).toEqual(new Set(["ch_kick"]));
  });
});

describe("MIDI export", () => {
  it("drums land on channel 10 with General MIDI notes and survive a round trip", () => {
    const tracks = songToMidi(song());
    expect(tracks[0]).toMatchObject({ channel: 9, name: "Kick" });
    expect(tracks[0]!.notes.map((n) => n.pitch)).toEqual([36, 36]);
    const back = parseMidi(writeMidi([...tracks, { name: "Lead ♪", channel: 0, notes: [{ pitch: 60, startTick: 0, lengthTicks: 96, velocity: 0.5 }] }], 120));
    expect(back.notes).toHaveLength(3);
    expect(back.bpm).toBe(120);
  });
  it("a repeated note ends before it starts again", () => {
    const n = (t: number) => ({ pitch: 60, startTick: t, lengthTicks: 96, velocity: 1 });
    expect(parseMidi(writeMidi([{ name: "x", channel: 0, notes: [n(96), n(0)] }], 100)).notes.map((x) => x.lengthTicks)).toEqual([96, 96]);
  });
});

describe("seamless loop", () => {
  it("folds the tail onto the start and keeps the exact length", () => {
    const out = foldTail([Float32Array.from([0.1, 0.2, 0.3, 0.4, 0.05, 0.05])], 4);
    expect(out[0]!.length).toBe(4);
    expect(out[0]![0]).toBeCloseTo(0.15);
  });
});

describe("keys", () => {
  const el = (tagName: string, type = "") => ({ tagName, isContentEditable: false, type }) as unknown as HTMLElement;
  it("a fader you touched keeps its arrows but not Space or ⌘Z", () => {
    expect(keyIsTaken(el("INPUT", "range"), " ")).toBe(false);
    expect(keyIsTaken(el("INPUT", "range"), "z")).toBe(false);
    expect(keyIsTaken(el("INPUT", "range"), "ArrowUp")).toBe(true);
    expect(keyIsTaken(el("INPUT", "text"), " ")).toBe(true);
    expect(keyIsTaken(el("INPUT", "checkbox"), " ")).toBe(true);
    expect(keyIsTaken(el("BUTTON"), " ")).toBe(false);
  });
});

describe("undo gestures", () => {
  it("one press is one undo step; the next press starts a new one", () => {
    endGesture();
    pressStart();
    expect([continuesGesture(), continuesGesture(), continuesGesture()]).toEqual([false, true, true]);
    pressEnd();
    pressStart();
    expect(continuesGesture()).toBe(false);
    pressEnd();
  });
  it("arrow keys on one slider merge, a pause splits them", () => {
    endGesture();
    const s = {} as EventTarget;
    sliderInput(s, 1000); expect(continuesGesture(1000)).toBe(false);
    sliderInput(s, 1200); expect(continuesGesture(1200)).toBe(true);
    sliderInput(s, 3000); expect(continuesGesture(3000)).toBe(false);
    expect(continuesGesture(9000)).toBe(false); // a click elsewhere is never merged
  });
});

describe("projects list", () => {
  it("shows a song's newest autosave and keeps recents in order", async () => {
    const p = { ...createEmptyProject("Old name", 90), id: "proj_round_1" };
    await saveProject(p);
    await new Promise((r) => setTimeout(r, 5));
    await saveProject({ ...p, name: "New name" }, { autosave: true });
    const row = (await listProjects()).find((x) => x.id === p.id)!;
    expect(row.name).toBe("New name");
    await Promise.all([pushRecent("a_1"), pushRecent("b_1"), pushRecent(p.id)]);
    expect((await recentProjects()).slice(0, 3)).toEqual([p.id, "b_1", "a_1"]);
  });
});
