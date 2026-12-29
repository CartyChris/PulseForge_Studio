/** The song as MIDI tracks: what you hear, one track per part, drums on the General MIDI drum map. */
import type { Channel, Clip, Pattern, Project } from "../../shared/project";
import { PPQ, TICKS_PER_STEP } from "../../shared/time";
import { passesInCycle, stepHits } from "../../shared/stepplay";
import { buildEventList } from "../engine/events";
import { getKit, getKitSound } from "../engine/kits";
import { GM_DRUM, type MidiTrack } from "../midi";

/** Same answer every time, so exporting twice gives the same file. */
function dice(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Hit { tick: number; lengthTicks: number; velocity: number; pitch: number }

/** Every step hit of a channel in the clips that sound, on the song's timeline. A hit with a chance below
 *  100% is rolled once here: a MIDI file has no "maybe". */
function channelHits(project: Project, clips: readonly Clip[], patterns: Map<string, Pattern>, ch: Channel, index: number): Hit[] {
  const out: Hit[] = [];
  const roll = dice(987654 + index);
  for (const clip of clips) {
    const pattern = patterns.get(clip.patternId!)!;
    if (!pattern.steps[ch.id]?.length) continue;
    const ticks = pattern.lengthSteps * TICKS_PER_STEP, end = clip.startTick + clip.lengthTicks;
    for (let pass = Math.max(0, Math.floor(clip.offsetTicks / ticks)); pass * ticks < clip.offsetTicks + clip.lengthTicks; pass++) {
      const base = pass * ticks - clip.offsetTicks;
      const lands = new Map<number, boolean>(); // a roll plays whole or not at all
      for (const h of stepHits(pattern, ch.id, pass, pattern.swing || project.swing)) {
        const slot = base + h.step * TICKS_PER_STEP;
        if (slot < 0 || slot >= clip.lengthTicks) continue;
        if (!lands.has(h.step)) lands.set(h.step, h.probability >= 1 || roll() <= h.probability);
        if (!lands.get(h.step)) continue;
        out.push({ tick: Math.min(end - 1, Math.max(clip.startTick, clip.startTick + base + h.tick)), lengthTicks: h.lengthTicks, velocity: h.velocity, pitch: h.pitch });
      }
    }
  }
  return out.sort((a, b) => a.tick - b.tick);
}

/** The whole arrangement, or (nothing placed on the Song page yet) one pattern, for as many passes as its "1 of 4" steps need. */
export function songToMidi(project: Project, patternId?: string | null): MidiTrack[] {
  let song = project;
  if (!project.clips.some((c) => c.kind === "pattern")) {
    const pattern = project.patterns.find((p) => p.id === (patternId ?? project.patterns[0]?.id));
    if (!pattern) return [];
    const track = { id: "__rack__", name: "", color: "", kind: "pattern" as const, height: 56, muted: false, soloed: false, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null };
    const clip: Clip = { id: "__pattern__", trackId: track.id, kind: "pattern", patternId: pattern.id, startTick: 0, lengthTicks: passesInCycle(pattern) * pattern.lengthSteps * TICKS_PER_STEP, muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [] };
    song = { ...project, tracks: [track], clips: [clip] };
  }
  const events = buildEventList(song);
  const patterns = new Map(song.patterns.map((p) => [p.id, p]));
  const trackSolo = song.tracks.some((t) => t.soloed), rackSolo = song.channels.some((c) => c.soloed);
  const playing = new Set(song.tracks.filter((t) => !t.muted && (!trackSolo || t.soloed)).map((t) => t.id));
  const clips = song.clips.filter((c) => c.kind === "pattern" && !c.muted && playing.has(c.trackId) && patterns.has(c.patternId ?? ""));
  const hits = new Map(song.channels.map((ch, i) => [ch.id, ch.muted || (rackSolo && !ch.soloed) ? [] : channelHits(song, clips, patterns, ch, i)]));
  // a choked hat rings until the next hit of its group, at most a beat
  for (let group = 1; group <= 8; group++) {
    const all = song.channels.filter((c) => c.chokeGroup === group).flatMap((c) => hits.get(c.id)!).sort((a, b) => a.tick - b.tick);
    all.forEach((h, i) => {
      const next = all.slice(i + 1).find((x) => x.tick > h.tick);
      h.lengthTicks = Math.max(1, Math.min(PPQ, (next?.tick ?? Infinity) - h.tick));
    });
  }
  const tracks: MidiTrack[] = [];
  let melodic = 0;
  for (const ch of song.channels) {
    const inst = ch.instrument;
    const steps = hits.get(ch.id)!;
    // on the General MIDI drum map another note is another drum, so a tuned drum becomes a melodic part around middle C
    const tuned = inst.type === "drum-sound" && steps.some((h) => h.pitch !== 0);
    const isDrum = (inst.type === "drum-sound" && !tuned) || inst.type === "drum-kit";
    const notes: MidiTrack["notes"] = [];
    // steps: the drum itself, or on an instrument the C5 it plays
    const stepPitch = tuned ? 60 : inst.type === "drum-sound" ? GM_DRUM[getKitSound(inst.kitId, inst.soundId).role] : inst.type === "drum-kit" ? GM_DRUM.kick : inst.type === "sampler" ? 60 : 72;
    for (const h of steps) notes.push({ pitch: stepPitch + (inst.type === "drum-kit" ? 0 : h.pitch), startTick: h.tick, lengthTicks: h.lengthTicks, velocity: h.velocity });
    if (inst.type !== "drum-sound") { // a single drum only plays its steps
      const sounds = inst.type === "drum-kit" ? getKit(inst.kitId).sounds : null;
      for (const e of events.notes) {
        if (e.channelId !== ch.id) continue;
        const pitch = sounds ? GM_DRUM[sounds[((e.pitch % sounds.length) + sounds.length) % sounds.length]!.role] : e.pitch;
        notes.push({ pitch, startTick: e.tick, lengthTicks: e.durTicks, velocity: e.velocity });
      }
    }
    if (!notes.length) continue;
    tracks.push({ name: ch.name, channel: isDrum ? 9 : [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15][melodic++ % 15]!, notes });
  }
  return tracks;
}
