/**
 * Playback decisions as pure, testable functions. The engine only executes these plans, so the
 * rules that make looping, seeking, editing-while-playing and song endings glitch-free are pinned
 * down by tests (see playback-plan.test.ts, including the golden-trace transport simulator).
 *
 *  - planLoop:          what the transport loops (pattern / loop region / nothing) and where a song ends
 *  - startReleasesLoop: starting or seeking outside the loop region turns the region off, so you can
 *                       always hear past it (a transport cannot loop a region it is not inside)
 *  - audioInProgress:   audio clips sounding at a tick (resume after seek, edit, or loop wrap)
 *  - eventSignature:    everything the event list depends on — unchanged ⇒ no reschedule
 *  - structuralSignature: everything audio-node construction depends on — unchanged ⇒ no rebuild;
 *                       volume / pan / mute / solo / sends / effect & synth params apply live instead
 *  - pagePlayMode:      which play mode a page implies (Song page plays the song)
 */
import type { Project } from "../../shared/project";
import { TICKS_PER_STEP, ticksPerBar } from "../../shared/time";
import { secAt, secBetween, type Tempo } from "../../shared/tempo";
import { sourceRate, type AudioEvent, type EventList } from "./events";

export type PlayMode = "pattern" | "song";

export interface LoopPlan {
  kind: "pattern" | "region" | "none";
  loop: boolean;
  startTick: number;
  endTick: number;
  /** song mode without a loop region: where playback finishes (bar-rounded end of the last clip), else null */
  stopAtTick: number | null;
}

const MIN_LOOP_TICKS = 6;

/** End of the arrangement: the last clip's end rounded up to a whole bar (0 when there are no clips). */
export function songEndTick(project: Project): number {
  let end = 0;
  for (const c of project.clips) end = Math.max(end, c.startTick + c.lengthTicks);
  if (end <= 0) return 0;
  const bar = ticksPerBar(project.timeSignature);
  return Math.ceil(end / bar) * bar;
}

export function planLoop(project: Project, mode: PlayMode, patternId: string | null): LoopPlan {
  if (mode === "pattern") {
    const pattern = project.patterns.find((p) => p.id === patternId) ?? project.patterns[0];
    if (pattern) return { kind: "pattern", loop: true, startTick: 0, endTick: pattern.lengthSteps * TICKS_PER_STEP, stopAtTick: null };
    return { kind: "none", loop: false, startTick: 0, endTick: 0, stopAtTick: null };
  }
  const l = project.loop;
  // shorter than a 1/64 the same hits pile up on themselves until they are many times too loud
  if (l.enabled && l.endTick > l.startTick) return { kind: "region", loop: true, startTick: l.startTick, endTick: Math.max(l.endTick, l.startTick + MIN_LOOP_TICKS), stopAtTick: null };
  const end = songEndTick(project);
  return { kind: "none", loop: false, startTick: 0, endTick: 0, stopAtTick: end > 0 ? end : null };
}

/** Starting playback (or seeking) here would be trapped by / outside the loop region → release it. */
export function startReleasesLoop(plan: LoopPlan, tick: number): boolean {
  return plan.kind === "region" && (tick < plan.startTick || tick >= plan.endTick);
}

/** Song mode playback that starts at or past the song's end starts over from the top. */
export function startTickFor(plan: LoopPlan, tick: number): number {
  if (plan.kind === "pattern") return plan.endTick > 0 ? tick % plan.endTick : 0;
  if (plan.stopAtTick !== null && tick >= plan.stopAtTick) return 0;
  return Math.max(0, tick);
}

export interface AudioResume { index: number; offsetSec: number }
/** Audio clips that started before `atTick` and are still sounding there, with how far in to resume. */
export function audioInProgress(audio: readonly AudioEvent[], atTick: number, tempo: Tempo): AudioResume[] {
  const at = secAt(tempo, atTick);
  const out: AudioResume[] = [];
  audio.forEach((ev, index) => {
    const start = secAt(tempo, ev.tick);
    if (start < at && start + ev.durSec > at) out.push({ index, offsetSec: at - start });
  });
  return out;
}

/** The events heard between two ticks, moved to start at 0: nothing from past the end, audio clips
 * already sounding at the start picked up part-way in, and automation starting from its last value. */
export function regionEvents(events: EventList, fromTick: number, toTick: number, tempo: Tempo): EventList {
  const cut = <T extends { tick: number }>(arr: readonly T[]) =>
    arr.filter((e) => e.tick >= fromTick && e.tick < toTick).map((e) => ({ ...e, tick: e.tick - fromTick }));
    const started = audioInProgress(events.audio, fromTick, tempo).map(({ index, offsetSec }) => {
    const ev = events.audio[index]!;
    const rate = sourceRate(ev);
    return { ...ev, tick: 0, offsetSec: ev.offsetSec + offsetSec * rate, durSec: ev.durSec - offsetSec, piece: { atSec: (ev.piece?.atSec ?? 0) + offsetSec, clipSec: ev.piece?.clipSec ?? ev.durSec } };
  });
  const audio = [...started, ...cut(events.audio)].map((ev) => {
    const room = secBetween(tempo, fromTick + ev.tick, toTick);
    return ev.durSec > room ? { ...ev, durSec: room, fadeOutSec: 0.005, ...(ev.piece ? { piece: { ...ev.piece, clipSec: ev.piece.atSec + room } } : {}) } : ev;
  });
  const lastBefore = new Map<string, EventList["automation"][number]>();
  for (const a of events.automation) if (a.tick < fromTick) lastBefore.set(JSON.stringify(a.target), { ...a, tick: 0, rampTicks: 0 });
  return {
    notes: cut(events.notes).map((n) => ({ ...n, durTicks: Math.min(n.durTicks, toTick - fromTick - n.tick) })),
    drums: cut(events.drums),
    audio,
    automation: [...lastBefore.values(), ...cut(events.automation)],
    endTick: toTick - fromTick,
  };
}

/** What buildEventList reads, for the given play context. Same signature ⇒ same events ⇒ no reschedule. */
export function eventSignature(project: Project, mode: PlayMode, patternId: string | null): string {
  return JSON.stringify([
    mode, mode === "pattern" ? patternId : null,
    project.bpm, project.swing, project.timeSignature,
    project.patterns,
    mode === "song" ? project.clips : null,
    mode === "song" ? project.tracks.map((t) => [t.id, t.muted, t.soloed]) : null,
    project.channels.map((c) => [c.id, c.muted, c.soloed, c.instrument.type]),
    mode === "song" ? project.assets.map((a) => [a.id, a.durationSec]) : null,
    project.metronome, project.loop,
  ]);
}

/** What audio-node construction reads. Same signature ⇒ the graph is kept and live params are applied. */
export function structuralSignature(project: Project): string {
  return JSON.stringify([
    project.channels.map((c) => {
      const i = c.instrument;
      const what = i.type === "synth" ? [i.synthId, i.presetId, i.params.trimDb]
        : i.type === "sampler" ? [i.assetId]
          : i.type === "drum-sound" ? [i.kitId, i.soundId]
            : [i.kitId];
      return [c.id, i.type, what, c.mixerChannelId];
    }),
    project.mixer.channels.map((m) => [
      m.id, m.kind, m.outputId, m.sidechainFromId, m.sidechainFromId && m.sidechainAttack !== undefined,
      m.effects.map((f) => [f.id, f.type]) /* bypass is a live crossfade */,
      m.sends.map((s) => [s.toChannelId, s.preFader]),
    ]),
  ]);
}

/** The play mode a page implies; null = the page doesn't play anything of its own. */
export function pagePlayMode(tab: string): PlayMode | null {
  if (tab === "playlist") return "song";
  if (tab === "channel-rack" || tab === "piano-roll" || tab === "live") return "pattern";
  return null;
}

// ─────────────────────────── golden-trace transport simulator ───────────────────────────
// Mirrors the engine's policy (Tone transport semantics + our wrap/stop handling) tick by tick, so
// tests can assert exactly what is heard across loop wraps, seeks and song endings.

export interface TraceEntry { pass: number; tick: number; kind: "drum" | "note" | "audio-start" | "audio-resume" | "audio-cut" | "stop"; id: string }
export interface Voice { id: string; until: number }

export function simulatePlayback(events: EventList, plan: LoopPlan, bpm: number, fromTick: number, totalTicks: number): { trace: TraceEntry[]; maxVoices: number } {
  const trace: TraceEntry[] = [];
  const voices: Voice[] = [];
  let maxVoices = 0;
  let tick = startTickFor(plan, fromTick);
  let pass = 0;
  const fire = (t: number) => {
    for (const d of events.drums) if (Math.round(d.tick) === t) trace.push({ pass, tick: t, kind: "drum", id: d.channelId });
    for (const n of events.notes) if (Math.round(n.tick) === t) trace.push({ pass, tick: t, kind: "note", id: `${n.channelId}:${n.pitch}` });
    events.audio.forEach((a) => {
      if (Math.round(a.tick) === t) {
        trace.push({ pass, tick: t, kind: "audio-start", id: a.clipId });
        voices.push({ id: a.clipId, until: a.tick + secondsToTicksLocal(a.durSec, bpm) });
      }
    });
  };
  // a start in the middle of a clip resumes it (engine.startAudioAt)
  for (const r of audioInProgress(events.audio, tick, bpm)) {
    const a = events.audio[r.index]!;
    trace.push({ pass, tick, kind: "audio-resume", id: a.clipId });
    voices.push({ id: a.clipId, until: a.tick + secondsToTicksLocal(a.durSec, bpm) });
  }
  for (let elapsed = 0; elapsed < totalTicks; elapsed++) {
    if (plan.stopAtTick !== null && tick >= plan.stopAtTick) { trace.push({ pass, tick, kind: "stop", id: "song-end" }); break; }
    if (plan.loop && tick >= plan.endTick) {
      // loop wrap: anything still sounding is cut at the loop end, clips spanning the loop start resume
      for (const v of voices.splice(0)) trace.push({ pass, tick, kind: "audio-cut", id: v.id });
      tick = plan.startTick;
      pass++;
      for (const r of audioInProgress(events.audio, tick, bpm)) {
        const a = events.audio[r.index]!;
        trace.push({ pass, tick, kind: "audio-resume", id: a.clipId });
        voices.push({ id: a.clipId, until: a.tick + secondsToTicksLocal(a.durSec, bpm) });
      }
    }
    fire(tick);
    for (let i = voices.length - 1; i >= 0; i--) if (voices[i]!.until <= tick) voices.splice(i, 1);
    maxVoices = Math.max(maxVoices, voices.length);
    tick++;
  }
  return { trace, maxVoices };
}

function secondsToTicksLocal(sec: number, bpm: number): number {
  return Math.round((sec * bpm * 96) / 60);
}
