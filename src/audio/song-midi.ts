/** The song as MIDI tracks: what you hear, one track per part, drums on the General MIDI drum map. */
import type { Clip, Project } from "../../shared/project";
import { PPQ, TICKS_PER_STEP } from "../../shared/time";
import { passesInCycle } from "../../shared/stepplay";
import { buildEventList, lands, type NoteEvent } from "../engine/events";
import { getKit, getKitSound } from "../engine/kits";
import { GM_DRUM, type MidiTrack } from "../midi";

interface Hit { tick: number; lengthTicks: number; velocity: number; pitch: number }

/** A slide has no place in a plain MIDI note: the note is tied over to the pitch it slides to. */
function withSlides(e: NoteEvent): Hit[] {
  const out: Hit[] = [{ tick: e.tick, lengthTicks: e.durTicks, velocity: e.velocity, pitch: e.pitch }];
  for (const s of (e.slides ?? []).filter((x) => lands(x)).sort((a, b) => a.atTick - b.atTick)) {
    const tick = e.tick + s.atTick, last = out[out.length - 1]!;
    if (tick <= last.tick) { last.pitch = s.pitch; continue; }
    last.lengthTicks = tick - last.tick;
    out.push({ tick, lengthTicks: e.tick + e.durTicks - tick, velocity: e.velocity, pitch: s.pitch });
  }
  return out;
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
  // the very events playback has, chances rolled the same way: the file is what you hear the first time through
  const events = buildEventList(song);
  const hits = new Map(song.channels.map((c) => [c.id, [] as Hit[]]));
  for (const e of events.drums) if (lands(e)) hits.get(e.channelId)!.push({ tick: e.tick, lengthTicks: e.durTicks ?? TICKS_PER_STEP, velocity: e.velocity, pitch: e.pitch ?? 0 });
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
        if (e.channelId !== ch.id || !lands(e)) continue;
        for (const h of withSlides(e)) {
          const pitch = sounds ? GM_DRUM[sounds[((h.pitch % sounds.length) + sounds.length) % sounds.length]!.role] : h.pitch;
          notes.push({ pitch, startTick: h.tick, lengthTicks: h.lengthTicks, velocity: h.velocity });
        }
      }
    }
    if (!notes.length) continue;
    tracks.push({ name: ch.name, channel: isDrum ? 9 : [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15][melodic++ % 15]!, notes });
  }
  return tracks;
}
