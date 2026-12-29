import { describe, it, expect } from "vitest";
import { createEmptyProject, type Channel, type Pattern, type Project, type Step } from "../../shared/project";
import { parseMidi, writeMidi } from "../midi";
import { songToMidi } from "./song-midi";
import { buildEventList, lands } from "../engine/events";

const s = (index: number, more: Partial<Step> = {}): Step => ({ index, velocity: 0.8, probability: 1, micro: 0, ...more });
function song(steps: Record<string, Step[]>, more: Partial<Pattern> = {}, group?: number): Project {
  const p = createEmptyProject("t", 120);
  p.channels = Object.keys(steps).map((role) => ({
    id: role, name: role, color: "#fff", instrument: { type: "drum-sound", kitId: "trap-808", soundId: `trap-808/${role}` },
    volumeDb: 0, pan: 0, muted: false, soloed: false, mixerChannelId: null, ...(group ? { chokeGroup: group } : {}),
  }) as Channel);
  p.patterns = [{ id: "p", name: "P", color: "#fff", lengthSteps: 16, swing: 0, notes: {}, steps, ...more }];
  return p;
}
const starts = (p: Project, track = 0) => songToMidi(p)[track]?.notes.map((n) => n.startTick) ?? [];

describe("MIDI export of what steps can do", () => {
  it("writes a roll as even notes that don't overlap", () => {
    const [t] = songToMidi(song({ "hat-closed": [s(4, { ratchet: 3 })] }));
    expect(t!.notes.map((n) => [n.startTick, n.lengthTicks])).toEqual([[96, 8], [104, 8], [112, 8]]);
    expect(parseMidi(writeMidi([t!], 120)).notes.map((n) => n.startTick)).toEqual([96, 104, 112]);
  });
  it("loops a short row, and writes as many passes as '1 of 4' needs", () => {
    expect(starts(song({ snare: [s(0)] }, { channelLengths: { snare: 6 } }))).toEqual([0, 144, 288]);
    const p = song({ kick: [s(0)], snare: [s(4, { every: [3, 4] })] });
    expect(starts(p, 0)).toEqual([0, 384, 768, 1152]);
    expect(starts(p, 1)).toEqual([2 * 384 + 96]);
  });
  it("a tuned drum becomes notes; an untuned one stays on the drum map", () => {
    const [kick, snare] = songToMidi(song({ kick: [s(0), s(4, { pitch: -5 })], snare: [s(4)] }));
    expect(kick!.channel).not.toBe(9);
    expect(kick!.notes.map((n) => n.pitch)).toEqual([60, 55]);
    expect([snare!.channel, snare!.notes[0]!.pitch]).toEqual([9, 38]);
  });
  it("rolls the dice once for a chance, the same way each export, and a roll is all or nothing", () => {
    const p = song({ kick: Array.from({ length: 16 }, (_, i) => s(i, { probability: 0.5, ratchet: 2, every: i ? undefined : [1, 8] })) });
    const a = starts(p);
    expect(a).toEqual(starts(p));
    expect(a.length).toBeGreaterThan(80); // 8 passes of 15 rolls of 2, about half
    expect(a.length).toBeLessThan(160);
    for (const t of a.filter((x) => x % 24 === 0)) expect(a).toContain(t + 12);
  });
  it("in a choke group a hat rings until the next one; without a group it doesn't change", () => {
    const steps = { "hat-open": [s(0)], "hat-closed": [s(2), s(3)] };
    expect(songToMidi(song(steps, {}, 1)).map((t) => t.notes.map((n) => n.lengthTicks))).toEqual([[48], [24, 96]]);
    expect(songToMidi(song(steps)).map((t) => t.notes.map((n) => n.lengthTicks))).toEqual([[24], [24, 24]]);
  });
  it("a muted row stays out, and a placed clip counts its own passes", () => {
    const p = song({ kick: [s(0, { every: [2, 2] })], snare: [s(4)] });
    p.channels[1]!.muted = true;
    p.tracks = [{ id: "t", name: "T", color: "#fff", kind: "pattern", height: 56, muted: false, soloed: false, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null }];
    p.clips = [{ id: "c", trackId: "t", kind: "pattern", patternId: "p", startTick: 384, lengthTicks: 768, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [] }];
    expect(songToMidi(p)).toHaveLength(1);
    expect(starts(p)).toEqual([768]);
  });
  it("writes the notes playback has: muted ones out, a slide tied over, a chance landing the same", () => {
    const p = song({});
    p.channels = [{ id: "syn", name: "Lead", color: "#fff", instrument: { type: "synth", synthId: "pluck", presetId: "pluck", params: {} }, volumeDb: 0, pan: 0, muted: false, soloed: false, mixerChannelId: null }];
    const n = (id: string, pitch: number, startTick: number, more: object = {}) => ({ id, pitch, startTick, lengthTicks: 96, velocity: 1, pan: 0, probability: 1, ...more });
    p.patterns[0]!.notes = { syn: [n("a", 60, 0), n("b", 67, 48, { slide: true, lengthTicks: 24 }), n("c", 72, 192, { muted: true }), ...Array.from({ length: 12 }, (_, i) => n(`m${i}`, 80 + i, 288, { probability: 0.5 }))] };
    const notes = songToMidi(p)[0]!.notes;
    expect(notes.slice(0, 2).map((x) => [x.pitch, x.startTick, x.lengthTicks])).toEqual([[60, 0, 48], [67, 48, 48]]);
    expect(notes.some((x) => x.pitch === 72)).toBe(false);
    expect(notes.slice(2).map((x) => x.pitch)).toEqual(buildEventList(p, { patternId: "p" }).notes.filter((e) => e.pitch >= 80 && lands(e)).map((e) => e.pitch));
  });
  it("puts tempo changes in the file, and reads back the tempo it starts with", () => {
    const track = songToMidi(song({ kick: [s(0)] })), tempo = { bpm: 120, changes: [{ tick: 384, sec: 2, bpm: 60 }] };
    const file = writeMidi(track, tempo), bytes = [...new Uint8Array(file)];
    expect(bytes.filter((b, i) => b === 0xff && bytes[i + 1] === 0x51)).toHaveLength(2);
    expect(parseMidi(file).bpm).toBe(120);
  });
});
