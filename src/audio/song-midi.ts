/** The song as MIDI tracks: what you hear, one track per part, drums on the General MIDI drum map. */
import type { Project } from "../../shared/project";
import type { DrumRole } from "../../shared/composition";
import { TICKS_PER_STEP } from "../../shared/time";
import { buildEventList } from "../engine/events";
import { getKit, getKitSound } from "../engine/kits";
import type { MidiTrack } from "../midi";

const GM_DRUM: Record<DrumRole, number> = {
  kick: 36, "kick-808": 35, snare: 38, clap: 39, rimshot: 37, "hat-closed": 42, "hat-open": 46,
  ride: 51, crash: 49, "tom-low": 45, "tom-mid": 47, "tom-high": 50, shaker: 70, tambourine: 54,
  cowbell: 56, perc: 62, click: 76, impact: 57,
  snap: 39, "conga-high": 63, "conga-low": 64, bongo: 60, clave: 75, woodblock: 77,
  triangle: 81, agogo: 67, timbale: 65, "vox-hey": 78, "reverse-cymbal": 55, riser: 52,
};

/** The whole arrangement, or (nothing placed on the Song page yet) one pattern. */
export function songToMidi(project: Project, patternId?: string | null): MidiTrack[] {
  const arranged = project.clips.some((c) => c.kind === "pattern");
  const pattern = patternId ?? project.patterns[0]?.id;
  const events = arranged || !pattern ? buildEventList(project) : buildEventList(project, { patternId: pattern });
  const tracks: MidiTrack[] = [];
  let melodic = 0;
  for (const ch of project.channels) {
    const inst = ch.instrument;
    const isDrum = inst.type === "drum-sound" || inst.type === "drum-kit";
    const notes: MidiTrack["notes"] = [];
    // steps: the drum itself, or on an instrument the C5 it plays
    const stepPitch = inst.type === "drum-sound" ? GM_DRUM[getKitSound(inst.kitId, inst.soundId).role] : inst.type === "drum-kit" ? GM_DRUM.kick : inst.type === "sampler" ? 60 : 72;
    for (const e of events.drums) if (e.channelId === ch.id) notes.push({ pitch: stepPitch, startTick: e.tick, lengthTicks: TICKS_PER_STEP, velocity: e.velocity });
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
