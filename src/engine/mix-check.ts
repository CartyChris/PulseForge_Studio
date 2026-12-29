/**
 * "Check my mix": measures the busiest part of the song and names what gets in the way of a good mix in plain
 * words. Fixes are ordinary project edits, so each one is a single undo step.
 */
import { MASTER_ID, newId, type Channel, type MixerChannel, type Project } from "../../shared/project";
import type { DawCommand } from "../../shared/commands";
import { TICKS_PER_STEP, ticksPerBar } from "../../shared/time";
import { autoMixCommands } from "../ai/producer-agent";
import { applyCommand } from "../state/commands";
import { mixMetrics } from "./analysis";
import { buildEventList, type EventList } from "./events";
import type { LoudnessReading } from "./master-meter";
import { levelBetween } from "./spectrum";

/** Where Auto-mix starts to act on the tone (src/ai/producer-agent.ts): shares of the energy. */
export const TONE_RANGE = { low: [0.2, 0.85], high: [0.004, 0.28] } as const;

export const TARGETS = {
  streaming: { name: "Streaming", lufs: -14, player: "streaming services play it" },
  apple: { name: "Apple", lufs: -16, player: "Apple Music plays it" },
  club: { name: "Club", lufs: -9, player: "club tracks usually are" },
} as const;
export type TargetId = keyof typeof TARGETS | "custom";

/** What the loudness means for the place the song is going. */
export function loudnessAdvice(lufs: number, id: TargetId, target: number): { text: string; good: boolean } {
  if (!Number.isFinite(lufs)) return { text: "Press play to measure your song", good: false };
  const off = lufs - target, by = `${Math.abs(off).toFixed(1)} dB`;
  const than = id === "custom" ? "your target" : TARGETS[id].player;
  if (Math.abs(off) <= 1) return { text: id === "custom" ? "Right on your target" : `Right for ${id === "club" ? "the club" : id === "apple" ? "Apple Music" : "streaming"}`, good: true };
  if (off > 0) return { text: `${by} louder than ${than}${id === "streaming" || id === "apple" ? "; they will turn it down" : ""}`, good: false };
  return { text: `${by} quieter than ${than}${id === "streaming" || id === "apple" ? "; it will sound small next to other songs" : ""}`, good: false };
}

/** A song that plays by itself: with nothing arranged yet, eight bars of the pattern being worked on. */
export function playableSong(project: Project, patternId: string | null): Project {
  const events = buildEventList(project);
  if (events.notes.length + events.drums.length + events.audio.length > 0) return project;
  const pattern = project.patterns.find((p) => p.id === patternId) ?? project.patterns[0];
  if (!pattern) return project;
  const track = { id: "mix-check", name: "", color: "#888888", kind: "pattern" as const, height: 56, muted: false, soloed: true, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null };
  const clip = { id: "mix-check", trackId: track.id, kind: "pattern" as const, patternId: pattern.id, startTick: 0, lengthTicks: Math.max(8 * ticksPerBar(project.timeSignature), pattern.lengthSteps * TICKS_PER_STEP), muted: false, offsetTicks: 0, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [] };
  return { ...project, tracks: [...project.tracks, track], clips: [clip] };
}

/** The eight bars with the most going on. */
export function busiestRegion(events: EventList, barTicks: number, bars = 8): { fromTick: number; toTick: number } {
  const total = Math.max(1, Math.ceil(events.endTick / barTicks)), busy = new Float64Array(total);
  const add = (tick: number, w: number) => { const b = Math.floor(tick / barTicks); if (b < total) busy[b]! += w; };
  for (const e of events.drums) add(e.tick, 1);
  for (const e of events.notes) add(e.tick, 1);
  const seen = new Set<string>();
  for (const e of [...events.notes, ...events.drums]) { // a new part joining counts for more than one part playing fast
    const key = `${Math.floor(e.tick / barTicks)}|${e.channelId}`;
    if (!seen.has(key)) { seen.add(key); add(e.tick, 8); }
  }
  for (const e of events.audio) add(e.tick, 8);
  let best = 0, at = 0;
  for (let s = 0; s + Math.min(bars, total) <= total; s++) {
    let sum = 0;
    for (let i = s; i < Math.min(total, s + bars); i++) sum += busy[i]!;
    if (sum > best) { best = sum; at = s; }
  }
  return { fromTick: at * barTicks, toTick: Math.min(total, at + bars) * barTicks };
}

export interface Finding {
  id: "clipping" | "quiet" | "loud" | "mono" | "sub" | "harsh" | "dull" | "solo" | "silent" | "bass" | "nothing";
  title: string;
  detail: string;
  fix?: { label: string; apply(p: Project): Project };
}
export interface MixSound { channelData: Float32Array[]; sampleRate: number; loudness: LoudnessReading; bands: Float32Array }

const commands = (list: DawCommand[]) => (p: Project) => list.reduce(applyCommand, p);
const editChannel = (p: Project, id: string, fn: (c: MixerChannel) => MixerChannel): Project => ({ ...p, mixer: { channels: p.mixer.channels.map((c) => (c.id === id ? fn(c) : c)) } });
const round = (n: number) => Math.round(n * 10) / 10;

/** Tone moves on the master, before its limiter: the EQ that is there if it has these crossovers, else a new one in front. */
export function masterEq(p: Project, change: { low?: number; mid?: number; high?: number }, lowFreq = 400, highFreq = 2500): Project {
  return editChannel(p, MASTER_ID, (c) => {
    const at = c.effects.findIndex((e) => e.type === "eq3" && e.enabled && (e.params.lowFreq ?? 400) === lowFreq && (e.params.highFreq ?? 2500) === highFreq);
    const eq = at >= 0 ? c.effects[at]! : { id: newId("fx"), type: "eq3" as const, enabled: true, params: { lowFreq, highFreq } as Record<string, number> };
    const params = { ...eq.params };
    for (const k of ["low", "mid", "high"] as const) if (change[k]) params[k] = Math.max(-24, Math.min(24, round((params[k] ?? 0) + change[k]!)));
    const next = { ...eq, params };
    return { ...c, effects: at >= 0 ? c.effects.map((e, i) => (i === at ? next : e)) : [next, ...c.effects] };
  });
}

const hasParts = (project: Project, ch: Channel) => project.patterns.some((p) => (p.steps[ch.id]?.length ?? 0) > 0 || (p.notes[ch.id]?.length ?? 0) > 0);

function silentOnes(project: Project): Finding[] {
  const solos = [...project.channels.filter((c) => c.soloed), ...project.mixer.channels.filter((c) => c.soloed), ...project.tracks.filter((t) => t.soloed && t.id !== "mix-check")];
  if (solos.length) {
    return [{
      id: "solo", title: "Solo is on", detail: `Only ${solos.map((s) => s.name).join(", ")} can be heard, in the export too.`,
      fix: { label: "Turn solo off", apply: (p) => ({ ...p, channels: p.channels.map((c) => ({ ...c, soloed: false })), tracks: p.tracks.map((t) => ({ ...t, soloed: false })), mixer: { channels: p.mixer.channels.map((c) => ({ ...c, soloed: false })) } }) },
    }];
  }
  return project.channels.filter((c) => hasParts(project, c)).flatMap((c): Finding[] => {
    const strip = project.mixer.channels.find((m) => m.id === c.mixerChannelId);
    const say = (detail: string, fix?: Finding["fix"]): Finding[] => [{ id: "silent", title: `${c.name} can't be heard`, detail, fix }];
    if (c.instrument.type === "sampler" && !c.instrument.assetId) return say("It has notes, but no sample to play. Pick one on the Beat page.");
    if (c.muted) return say("It has notes, but it is muted.", { label: "Unmute", apply: commands([{ type: "setChannelMuted", channelId: c.id, muted: false }]) });
    if (c.volumeDb <= -40) return say("It has notes, but its volume is all the way down.", { label: "Turn it up to -9 dB", apply: commands([{ type: "setChannelVolume", channelId: c.id, volumeDb: -9 }]) });
    if (strip?.muted) return say(`It has notes, but its mixer channel "${strip.name}" is muted.`, { label: "Unmute", apply: commands([{ type: "setTrackMuted", mixerChannelId: strip.id, muted: false }]) });
    if (strip && strip.volumeDb <= -40) return say(`It has notes, but its mixer channel "${strip.name}" is all the way down.`, { label: "Turn it up to -9 dB", apply: commands([{ type: "setTrackVolume", mixerChannelId: strip.id, volumeDb: -9 }]) });
    return [];
  });
}

/** Two parts holding notes below C3 at the same time for much of the section. */
export function bassClash(project: Project, events: EventList, region: { fromTick: number; toTick: number }): [Channel, Channel] | null {
  const held = new Map<string, Uint8Array>(), steps = Math.max(1, Math.ceil((region.toTick - region.fromTick) / TICKS_PER_STEP));
  for (const e of events.notes) {
    if (e.pitch >= 48 || e.tick < region.fromTick || e.tick >= region.toTick) continue;
    let on = held.get(e.channelId);
    if (!on) held.set(e.channelId, (on = new Uint8Array(steps)));
    const from = Math.round((e.tick - region.fromTick) / TICKS_PER_STEP);
    on.fill(1, from, Math.max(from + 1, Math.round((e.tick + e.durTicks - region.fromTick) / TICKS_PER_STEP)));
  }
  const count = (x: Uint8Array) => x.reduce((a, b) => a + b, 0);
  const lows = [...held].sort((a, b) => count(b[1]) - count(a[1]));
  for (let i = 0; i < lows.length; i++) for (let j = i + 1; j < lows.length; j++) {
    const both = count(lows[i]![1].map((v, k) => v & lows[j]![1][k]!)), shorter = count(lows[j]![1]);
    if (shorter >= 4 && both / shorter > 0.4) {
      const pair = [lows[i]![0], lows[j]![0]].map((id) => project.channels.find((c) => c.id === id)).filter((c) => !!c) as Channel[];
      if (pair.length === 2 && pair.every((c) => c.volumeDb > -30)) {
        // the one that calls itself a bass keeps the low end
        const isBass = (c: Channel) => /bass|808|sub\b/i.test(c.name);
        return isBass(pair[1]!) && !isBass(pair[0]!) ? [pair[1]!, pair[0]!] : [pair[0]!, pair[1]!];
      }
    }
  }
  return null;
}

export function checkMix(project: Project, sound: MixSound, target: { id: TargetId; lufs: number }, region: { fromTick: number; toTick: number }): Finding[] {
  const { loudness: loud, bands } = sound, out: Finding[] = [...silentOnes(project)];
  const m = { ...mixMetrics(sound.channelData, sound.sampleRate) };
  const master = project.mixer.channels.find((c) => c.id === MASTER_ID)!;
  if (!Number.isFinite(loud.integrated)) return [{ id: "nothing", title: "Nothing to hear yet", detail: "Add some sounds, then check again." }, ...out];
  m.lufs = round(loud.integrated);

  const over = loud.truePeakDb;
  if (over > -0.1) {
    out.push({
      id: "clipping", title: "It clips", detail: `The peaks reach ${over > 0 ? "+" : ""}${over.toFixed(1)} dB. Anything over 0 crackles once it is an MP3 or on a phone.`,
      fix: { label: `Turn the master down ${(over + 1).toFixed(1)} dB`, apply: commands([{ type: "setTrackVolume", mixerChannelId: MASTER_ID, volumeDb: Math.max(-60, round(master.volumeDb - over - 1)) }]) },
    });
  } else if (Math.abs(m.lufs - target.lufs) > 1.5) {
    const quiet = m.lufs < target.lufs;
    const cmds = autoMixCommands(project, m, target.lufs, { tonal: false }).commands;
    out.push({
      id: quiet ? "quiet" : "loud", title: quiet ? "Too quiet" : "Louder than it needs to be",
      detail: `This part measures ${m.lufs} LUFS: ${loudnessAdvice(m.lufs, target.id, target.lufs).text}.${quiet ? "" : " Turning down costs nothing and gives the drums more room."}`,
      fix: cmds.length ? { label: `Set it for ${target.lufs} LUFS`, apply: commands(cmds) } : undefined,
    });
  }

  let both = 0, sum = 0;
  const [l, r = l] = sound.channelData as [Float32Array, Float32Array?];
  for (let i = 0; i < l.length; i++) { const a = l[i]!, b = r![i]!; both += (a * a + b * b) / 2; sum += ((a + b) / 2) ** 2; }
  const lost = 10 * Math.log10((sum + 1e-12) / (both + 1e-12)); // -3 dB is normal for wide sounds
  if (lost < -5) {
    const wide = project.mixer.channels.filter((c) => c.effects.some((e) => e.type === "widener" && e.enabled && (e.params.width ?? 0.7) > 0.5));
    out.push({
      id: "mono", title: "Parts vanish in mono", detail: `On a phone or a club system the song drops ${(-lost).toFixed(0)} dB, because left and right cancel out.${wide.length ? "" : " Look for a widener, or a sample whose sides are flipped."}`,
      fix: wide.length ? {
        label: `Make ${wide.map((c) => c.name).join(", ")} less wide`,
        apply: (p) => wide.reduce((q, w) => editChannel(q, w.id, (c) => ({ ...c, effects: c.effects.map((e) => (e.type === "widener" ? { ...e, params: { ...e.params, width: 0.5 } } : e)) })), p),
      } : undefined,
    });
  }

  if (m.low > TONE_RANGE.low[1]) {
    const bass = project.mixer.channels.find((c) => c.kind !== "master" && /^(bass|808|sub)\b/i.test(c.name));
    out.push({
      id: "sub", title: "The low end takes over", detail: `${Math.round(m.low * 100)}% of the energy is below 150 Hz. The rest gets quieter to make room for it.`,
      fix: bass ? { label: `${bass.name} down 2 dB`, apply: commands([{ type: "setTrackVolume", mixerChannelId: bass.id, volumeDb: Math.max(-60, round(bass.volumeDb - 2)) }]) }
        : { label: "Bass down 2 dB on the master", apply: (p) => masterEq(p, { low: -2 }, 120) },
    });
  }
  if (levelBetween(bands, 2000, 5000) > levelBetween(bands, 200, 2000) + 3) {
    out.push({ id: "harsh", title: "Harsh around 2 to 5 kHz", detail: "Ears are most sensitive there, so it gets tiring fast.", fix: { label: "Soften it 2 dB on the master", apply: (p) => masterEq(p, { mid: -2 }, 1000, 5000) } });
  }
  if (m.high < TONE_RANGE.high[0] && m.low <= TONE_RANGE.low[1]) {
    out.push({ id: "dull", title: "Dull on top", detail: `Only ${(m.high * 100).toFixed(1)}% of the energy is above 5 kHz, so it sounds like there is a blanket over it.`, fix: { label: "Add 1.5 dB of highs on the master", apply: (p) => masterEq(p, { high: 1.5 }) } });
  }

  const clash = bassClash(project, buildEventList(project), region);
  if (clash) {
    const [keep, lower] = clash;
    out.push({
      id: "bass", title: "Two basses at once", detail: `${keep.name} and ${lower.name} play low notes at the same time and blur each other.`,
      fix: { label: `${lower.name} down 3 dB`, apply: commands([{ type: "setChannelVolume", channelId: lower.id, volumeDb: Math.max(-60, round(lower.volumeDb - 3)) }]) },
    });
  }
  return out;
}
