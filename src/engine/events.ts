/**
 * Pure scheduling math: expand a Project's clips into flat, tick-stamped event lists.
 * Consumed by both live playback (engine.ts) and offline export (render.ts), so the
 * exported WAV is scheduled by exactly the code you heard.
 */
import type { Project, Clip, Note, Pattern, Step } from "../../shared/project";
import { TICKS_PER_STEP, swungTick, ticksToSeconds } from "../../shared/time";
import { automationMoves } from "../../shared/automation";
import { playsOnPass, stepHits, trackLength } from "../../shared/stepplay";
import { secAt, secBetween, tempoOf, tickAt } from "../../shared/tempo";

/** What decides whether something is heard this time round. */
export interface Maybe {
  probability: number;
  /** names the roll of the dice: the same name always lands the same way (a roll's hits share one) */
  chance?: string;
  /** pattern mode: only on some passes of the loop */
  every?: Step["every"];
  /** a stem that leaves this channel out: it makes no sound, but still cuts its choke group */
  silent?: boolean;
}
export interface SlideEvent extends Maybe { /** ticks after the note starts */ atTick: number; durTicks: number; pitch: number }
export interface NoteEvent extends Maybe {
  tick: number;
  durTicks: number;
  channelId: string;
  pitch: number;
  velocity: number;
  pan: number;
  slides?: SlideEvent[];
}
export interface DrumEvent extends Maybe {
  tick: number;
  channelId: string;
  velocity: number;
  /** to the next hit of a roll, or one step */
  durTicks?: number;
  /** semitones from the channel's normal pitch */
  pitch?: number;
  pan?: number;
}

/** 0 to 1, always the same for the same name. */
function dice(name: string): number {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), h | 1);
  h ^= h + Math.imul(h ^ (h >>> 7), h | 61);
  return ((h ^ (h >>> 14)) >>> 0) / 4294967296;
}
/** Is it heard the `pass`-th time the loop comes round? The first time is what an export and the MIDI file have. */
export const lands = (e: Maybe, pass = 0): boolean =>
  playsOnPass(e.every, pass) && (e.probability >= 1 || dice(`${e.chance ?? ""}@${pass}`) <= e.probability);
export interface AudioEvent {
  tick: number;
  clipId: string;
  assetId: string;
  /** seconds into the source buffer to start from (after reverse handling) */
  offsetSec: number;
  durSec: number;
  gainDb: number;
  fadeInSec: number;
  fadeOutSec: number;
  reversed: boolean;
  pitchSemitones: number;
  stretch: number;
  keepLength?: boolean;
  mixerChannelId: string | null;
  /** part of a longer clip (a time round of a looped one, or joined half-way): the fades are the clip's, which is `clipSec` long, and this begins `atSec` into it */
  piece?: { atSec: number; clipSec: number };
}
/** The fades as straight lines, from `skipSec` into the event for `durSec`: seconds from there, and how loud (0 to 1). */
export function fadeShape(ev: Pick<AudioEvent, "durSec" | "fadeInSec" | "fadeOutSec" | "piece">, skipSec: number, durSec: number): [sec: number, level: number][] {
  const from = (ev.piece?.atSec ?? 0) + skipSec, to = from + durSec, whole = ev.piece?.clipSec ?? ev.durSec, { fadeInSec: up, fadeOutSec: down } = ev;
  const level = (t: number) => Math.max(0, Math.min(1, up > 0 ? t / up : 1, down > 0 ? (whole - t) / down : 1));
  const turns = [up, whole - down, ...(up + down > whole ? [(up * whole) / (up + down)] : [])].filter((t) => t > from && t < to).sort((a, b) => a - b); // the last is where fades that overlap cross
  return [from, ...turns, to].map((t) => [t - from, level(t)]);
}
/** A looped clip shorter than this a time round is left alone: that is a buzz, not a loop. */
const MIN_LOOP_SEC = 0.05;
/** Pitch without a speed change, or a speed change without pitch: played as short overlapping grains. */
export const isGranular = (c: Pick<Clip, "stretch" | "keepLength" | "pitchSemitones">): boolean => c.stretch !== 1 || (!!c.keepLength && c.pitchSemitones !== 0);
/** Seconds of the sample used up per second heard. */
export const sourceRate = (c: Pick<Clip, "stretch" | "keepLength" | "pitchSemitones">): number => (isGranular(c) ? 1 / c.stretch : Math.pow(2, c.pitchSemitones / 12));

/** From `tick`, arrive at `value` after `rampTicks`. */
export interface AutomationEvent {
  tick: number;
  rampTicks: number;
  value: number;
  target: NonNullable<Clip["automationTarget"]>;
}
export interface EventList {
  notes: NoteEvent[];
  drums: DrumEvent[];
  audio: AudioEvent[];
  automation: AutomationEvent[];
  endTick: number;
}

function soloActiveTracks(project: Project): Set<string> | null {
  const soloed = project.tracks.filter((t) => t.soloed).map((t) => t.id);
  return soloed.length ? new Set(soloed) : null;
}

/** Rack-channel solo, like FL Studio's: while any channel is soloed, only soloed channels sound. */
function channelAudible(channel: Project["channels"][number], rackSolo: boolean): boolean {
  return !channel.muted && (!rackSolo || channel.soloed);
}

/** A channel's notes in one pass of the pattern, a short row's repeats included. What lies past the row's end is parked. */
function notesIn(pattern: Pattern, channelId: string, notes: Note[]): { note: Note; start: number }[] {
  const loop = pattern.lengthSteps * TICKS_PER_STEP, own = trackLength(pattern, channelId) * TICKS_PER_STEP;
  const out: { note: Note; start: number }[] = [];
  for (const note of notes) if (!note.muted && note.startTick < own) for (let start = note.startTick; start < loop; start += own) out.push({ note, start });
  return out;
}

/** Slide notes make no sound: they move the notes they start under. Several at once: lowest to lowest, and so on up. */
function applySlides(notes: NoteEvent[], slides: NoteEvent[]): void {
  slides.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
  for (let i = 0; i < slides.length; ) {
    let j = i;
    while (j < slides.length && slides[j]!.tick === slides[i]!.tick) j++;
    const now = slides.slice(i, j), tick = now[0]!.tick;
    const under = notes.filter((n) => n.tick <= tick && tick < n.tick + n.durTicks).sort((a, b) => a.pitch - b.pitch);
    under.forEach((n, k) => {
      const s = now[Math.min(k, now.length - 1)]!;
      (n.slides ??= []).push({ atTick: tick - n.tick, durTicks: s.durTicks, pitch: s.pitch, probability: s.probability, chance: s.chance });
    });
    i = j;
  }
}

interface Part {
  /** one pass that stands for all of them, its "1 of 4" hits marked instead of left out (pattern mode loops it) */
  anyPass?: boolean;
  /** only these channels of the pattern */
  channelIds?: readonly string[];
  /** only the times round from the first up to, not including, the second */
  passes?: readonly [number, number];
}
function patternEvents(project: Project, pattern: Pattern, clip: Clip, out: EventList, { anyPass = false, channelIds, passes = [0, Infinity] }: Part = {}) {
  // chances go by place, not by id: a split clip, a copy of the song and a stem all land the same hits
  const origin = clip.startTick - clip.offsetTicks;
  const rackSolo = project.channels.some((c) => c.soloed);
  const clipStart = clip.startTick, clipEnd = clip.startTick + clip.lengthTicks;
  const patternTicks = pattern.lengthSteps * TICKS_PER_STEP;
  const swing = pattern.swing || project.swing;
  for (const [row, channel] of project.channels.entries()) {
    if (!channelAudible(channel, rackSolo) || (channelIds && !channelIds.includes(channel.id))) continue;
    const id = channel.id, steps = !!pattern.steps[id]?.length, drawn = pattern.notes[id]?.length ? notesIn(pattern, id, pattern.notes[id]!) : [];
    if (!steps && !drawn.length) continue;
    const notes: NoteEvent[] = [], slides: NoteEvent[] = [];
    // pattern loops to fill the clip, starting at the loop the clip's offset falls in (split or
    // left-trimmed clips can start many loops in)
    for (let pass = Math.max(passes[0], Math.floor(clip.offsetTicks / patternTicks)); pass < passes[1] && pass * patternTicks < clip.offsetTicks + clip.lengthTicks; pass++) {
      const base = clipStart + pass * patternTicks - clip.offsetTicks;
      if (steps) for (const h of stepHits(pattern, id, anyPass ? null : pass, swing)) {
        // the hit belongs to the clip its grid slot is in; timing nudges (micro, swing) that would carry
        // it over the clip's edge are held at the edge, so a humanized downbeat is never dropped
        const slot = base + h.step * TICKS_PER_STEP;
        if (slot < clipStart || slot >= clipEnd) continue;
        if (h.roll && (base + h.tick < clipStart || base + h.tick >= clipEnd)) continue; // the rest of a roll is not piled up there
        out.drums.push({
          tick: Math.min(clipEnd - 1, Math.max(clipStart, base + h.tick)), durTicks: h.lengthTicks, channelId: id, velocity: h.velocity,
          probability: h.probability, chance: `${row}|${origin}|${pass}|${h.step}`, pitch: h.pitch, pan: h.pan, ...(h.every ? { every: h.every } : {}),
        });
      }
      for (const { note, start } of drawn) {
        const tick = base + swungTick(start, swing);
        if (tick < clipStart || tick >= clipEnd) continue;
        (note.slide ? slides : notes).push({
          tick, durTicks: Math.min(note.lengthTicks, clipEnd - tick), channelId: id, pitch: note.pitch, velocity: note.velocity,
          probability: note.probability, chance: `${row}|${origin}|${pass}|${start}|${note.pitch}`, pan: note.pan,
        });
      }
    }
    if (slides.length) applySlides(notes, slides);
    for (const n of notes) out.notes.push(n);
  }
}

/** A clip that isn't in the song: `lengthTicks` of a pattern from `startTick`, `offsetTicks` into its loop. */
const stretchOf = (pattern: Pattern, startTick: number, lengthTicks: number, offsetTicks: number): Clip => ({
  id: "__pattern-mode__", kind: "pattern", trackId: "__rack__", patternId: pattern.id, startTick, lengthTicks, offsetTicks, muted: false, gainDb: 0,
  fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [], name: pattern.name,
});

/** A pattern started by hand on a track (or a column of the Live page): it loops from `startTick` until `endTick` (null = until it is stopped). */
export interface SetClip {
  trackId: string;
  patternId: string;
  startTick: number;
  endTick: number | null;
  /** only these channels of the pattern; absent = all of them */
  channelIds?: string[];
  /** the slot it was started from */
  slot?: string;
}

/** The notes and hits of a started pattern whose times round begin in [from, to), or are under way at `from` when `joining`. */
export function setEvents(project: Project, clip: SetClip, from: number, to: number, joining = false): EventList {
  const out: EventList = { notes: [], drums: [], audio: [], automation: [], endTick: 0 };
  const pattern = project.patterns.find((p) => p.id === clip.patternId), track = project.tracks.find((t) => t.id === clip.trackId), solo = soloActiveTracks(project);
  if (!pattern || (track && (track.muted || (solo && !solo.has(track.id))))) return out;
  const loop = pattern.lengthSteps * TICKS_PER_STEP, first = (from - clip.startTick) / loop;
  // one long clip, as it would be in the song: notes ring on from one time round to the next, and early hits come early
  patternEvents(project, pattern, stretchOf(pattern, clip.startTick, (clip.endTick ?? Infinity) - clip.startTick, 0), out,
    { channelIds: clip.channelIds, passes: [Math.max(0, joining ? Math.floor(first) : Math.ceil(first)), Math.max(0, Math.ceil((to - clip.startTick) / loop))] });
  return out;
}

/**
 * Song mode (default): expand every playlist clip.
 * Pattern mode (`opts.patternId`): loop the rack's current pattern by itself —
 * what you hear when jamming in the Channel Rack before arranging anything.
 */
export function buildEventList(project: Project, opts?: { patternId?: string }): EventList {
  const out: EventList = { notes: [], drums: [], audio: [], automation: [], endTick: 0 };
  if (opts?.patternId) {
    const pattern = project.patterns.find((p) => p.id === opts.patternId);
    if (!pattern) return out;
    const lengthTicks = pattern.lengthSteps * TICKS_PER_STEP;
    patternEvents(project, pattern, stretchOf(pattern, 0, lengthTicks, 0), out, { anyPass: true });
    out.endTick = lengthTicks;
    out.notes.sort((a, b) => a.tick - b.tick);
    out.drums.sort((a, b) => a.tick - b.tick);
    return out;
  }
  const solo = soloActiveTracks(project), tempo = tempoOf(project);
  for (const clip of project.clips) {
    const track = project.tracks.find((t) => t.id === clip.trackId);
    if (!track) continue;
    if (clip.muted || track.muted) continue;
    if (solo && !solo.has(track.id)) continue;
    out.endTick = Math.max(out.endTick, clip.startTick + clip.lengthTicks);
    if (clip.kind === "pattern" && clip.patternId) {
      const pattern = project.patterns.find((p) => p.id === clip.patternId);
      if (pattern) patternEvents(project, pattern, clip, out);
    } else if (clip.kind === "audio" && clip.assetId) {
      const asset = project.assets.find((a) => a.id === clip.assetId);
      if (!asset) continue;
      const start = clip.startTick, end = start + clip.lengthTicks;
      const clipLenSec = secBetween(tempo, start, end);
      const rate = sourceRate(clip);
      const trimSec = ticksToSeconds(clip.offsetTicks, project.bpm) * rate; // a trim is kept in ticks at the project's own tempo
      const loops = clip.loopSource && asset.durationSec / rate >= MIN_LOOP_SEC, offsetSec = loops ? trimSec % asset.durationSec : trimSec;
      const maxDurSec = Math.max(0.01, (asset.durationSec - offsetSec) / rate);
      const event: AudioEvent = {
        tick: clip.startTick,
        clipId: clip.id,
        assetId: clip.assetId,
        offsetSec,
        durSec: Math.min(clipLenSec, maxDurSec),
        gainDb: clip.gainDb,
        fadeInSec: secBetween(tempo, start, start + clip.fadeInTicks),
        fadeOutSec: secBetween(tempo, end - clip.fadeOutTicks, end),
        reversed: clip.reversed,
        pitchSemitones: clip.pitchSemitones,
        stretch: clip.stretch,
        keepLength: clip.keepLength,
        mixerChannelId: track.mixerChannelId,
      };
      if (!loops || maxDurSec >= clipLenSec) { out.audio.push(event); continue; }
      const startSec = secAt(tempo, start);
      for (let atSec = 0; atSec < clipLenSec - 1e-4; ) {
        const first = atSec === 0, durSec = Math.min(clipLenSec - atSec, first ? maxDurSec : asset.durationSec / rate);
        out.audio.push({ ...event, tick: first ? start : tickAt(tempo, startSec + atSec), offsetSec: first ? offsetSec : 0, durSec, piece: { atSec, clipSec: clipLenSec } });
        atSec += durSec;
      }
    } else if (clip.kind === "automation" && clip.automationTarget && clip.automationTarget.kind !== "bpm") { // the tempo is in tempoOf()
      // a split or left-trimmed clip starts part-way along its curve
      for (const m of automationMoves(clip.automationPoints, clip.offsetTicks, clip.offsetTicks + clip.lengthTicks)) {
        out.automation.push({ tick: clip.startTick + m.tick - clip.offsetTicks, rampTicks: m.rampTicks, value: m.value, target: clip.automationTarget });
      }
    }
  }
  out.notes.sort((a, b) => a.tick - b.tick);
  out.drums.sort((a, b) => a.tick - b.tick);
  out.audio.sort((a, b) => a.tick - b.tick);
  out.automation.sort((a, b) => a.tick - b.tick);
  return out;
}

/** Song length in ticks incl. reverb-tail padding for export. */
export function songEndTick(project: Project): number {
  return buildEventList(project).endTick;
}
