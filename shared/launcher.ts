/** The Live page's rules, without the page: which channels go in which column, what a scene starts, what follows a slot,
 *  and how a performance becomes clips of the song. Pure. */
import { newId, type Channel, type Clip, type LiveColumn, type LiveGrid, type LiveScene, type Pattern, type Project } from "./project";
import { ticksPerBar, ticksPerBeat, TICKS_PER_STEP, type TimeSignature } from "./time";

export const MAX_SCENES = 100, MAX_COLUMNS = 16;

export const QUANTIZE: { id: LiveGrid["quantize"]; label: string }[] = [
  { id: "none", label: "At once" }, { id: "1/4", label: "Next beat" }, { id: "1/2", label: "Next 1/2 bar" },
  { id: "1", label: "Next bar" }, { id: "2", label: "Next 2 bars" }, { id: "4", label: "Next 4 bars" },
];
export function quantizeTicks(q: LiveGrid["quantize"], sig: TimeSignature): number {
  if (q === "none") return 1;
  if (q === "1/4") return ticksPerBeat(sig);
  return Math.max(1, Math.round(ticksPerBar(sig) * (q === "1/2" ? 0.5 : Number(q))));
}

// ── columns ─────────────────────────────────────────────────────────────────────────────────
const ROLES: { name: string; color: string; is(c: Channel): boolean }[] = [
  { name: "Drums", color: "#e8663c", is: (c) => c.instrument.type.startsWith("drum") || /kick|snare|clap|hat|hihat|perc|rim|tom|crash|ride|shaker|drum|break/i.test(c.name) },
  { name: "Bass", color: "#ffd166", is: (c) => /bass|808|sub\b/i.test(what(c)) },
  { name: "Chords", color: "#4cc2ff", is: (c) => /chord|pad|keys|piano|organ|string|rhodes|epiano|choir/i.test(what(c)) },
  { name: "Samples", color: "#8ef58a", is: (c) => c.instrument.type === "sampler" },
  { name: "Melody", color: "#ff7bd5", is: () => true },
];
/** a channel's name says best what it is for; its sound decides only for names that say nothing */
const what = (c: Channel): string => (/bass|808|sub\b|chord|pad|keys|melody|lead|counter|arp|pluck|bell/i.test(c.name) || c.instrument.type !== "synth" ? c.name : `${c.name} ${c.instrument.synthId} ${c.instrument.presetId}`);

export function autoColumns(channels: readonly Channel[]): LiveColumn[] {
  const groups = ROLES.map((r) => ({ id: newId("col"), name: r.name, color: r.color, channelIds: [] as string[] }));
  for (const c of channels) groups[ROLES.findIndex((r) => r.is(c))]!.channelIds.push(c.id);
  return groups.filter((g) => g.channelIds.length);
}
/** The song's grid as it can be used now: what points at deleted channels or patterns is left out. */
export function gridOf(p: Project): LiveGrid {
  if (!p.live) return { columns: autoColumns(p.channels), scenes: [], quantize: "1" };
  const channels = new Set(p.channels.map((c) => c.id)), patterns = new Set(p.patterns.map((x) => x.id));
  return {
    ...p.live,
    columns: p.live.columns.map((c) => (c.channelIds.every((id) => channels.has(id)) ? c : { ...c, channelIds: c.channelIds.filter((id) => channels.has(id)) })),
    scenes: p.live.scenes.map((s) => (Object.values(s.slots).every((id) => !id || patterns.has(id)) ? s : { ...s, slots: Object.fromEntries(Object.entries(s.slots).filter(([, id]) => id && patterns.has(id))) })),
  };
}
/** channels that no column plays */
export function looseChannels(p: Project, grid: LiveGrid): Channel[] {
  const used = new Set(grid.columns.flatMap((c) => c.channelIds));
  return p.channels.filter((c) => !used.has(c.id));
}
/** give them a column: the one named after their role, or a new one */
export function sortIn(p: Project, grid: LiveGrid): LiveGrid {
  const columns = grid.columns.map((c) => ({ ...c, channelIds: [...c.channelIds] }));
  for (const g of autoColumns(looseChannels(p, grid))) {
    const same = columns.find((c) => c.name === g.name) ?? (columns.length >= MAX_COLUMNS ? columns[columns.length - 1] : undefined);
    if (same) same.channelIds.push(...g.channelIds); else columns.push(g);
  }
  return { ...grid, columns };
}

/** does this pattern hold anything for these channels? */
export const hasPart = (x: Pattern, channelIds: readonly string[]): boolean => channelIds.some((id) => x.steps[id]?.length || x.notes[id]?.some((n) => !n.muted));

// ── filling the grid ────────────────────────────────────────────────────────────────────────
const sceneOf = (name: string, slots: Record<string, string | null>): LiveScene => ({ id: newId("scn"), name, slots });

/** one scene a pattern, each column holding its part of it */
export function scenesFromPatterns(p: Project, grid: LiveGrid): LiveScene[] {
  return p.patterns.flatMap((x) => {
    const slots = Object.fromEntries(grid.columns.filter((c) => hasPart(x, c.channelIds)).map((c) => [c.id, x.id]));
    return Object.keys(slots).length ? [sceneOf(x.name, slots)] : [];
  }).slice(0, MAX_SCENES);
}
/** one scene a section of the song, each column holding the pattern that plays longest there. Without sections: one wherever the patterns change. */
export function scenesFromSections(p: Project, grid: LiveGrid): LiveScene[] {
  const clips = p.clips.filter((c) => c.kind === "pattern" && !c.muted && !p.tracks.find((t) => t.id === c.trackId)?.muted);
  const ends = [...new Set(clips.flatMap((c) => [c.startTick, c.startTick + c.lengthTicks]))].sort((a, b) => a - b);
  const parts = p.sections.length
    ? [...p.sections].sort((a, b) => a.startTick - b.startTick).map((s) => ({ name: s.name, from: s.startTick, to: s.startTick + s.lengthTicks }))
    : ends.slice(1).map((to, i) => ({ name: `Part ${i + 1}`, from: ends[i]!, to }));
  const seen = new Set<string>();
  return parts.flatMap(({ name, from, to }) => {
    const slots: Record<string, string | null> = {};
    for (const col of grid.columns) {
      const time = new Map<string, number>();
      for (const c of clips) {
        const both = Math.min(to, c.startTick + c.lengthTicks) - Math.max(from, c.startTick), x = p.patterns.find((y) => y.id === c.patternId);
        if (both > 0 && x && hasPart(x, col.channelIds)) time.set(x.id, (time.get(x.id) ?? 0) + both);
      }
      const best = [...time].sort((a, b) => b[1] - a[1])[0];
      if (best) slots[col.id] = best[0];
    }
    const key = JSON.stringify(slots);
    if (key === "{}" || (!p.sections.length && seen.has(key))) return [];
    seen.add(key);
    return [sceneOf(name, slots)];
  }).slice(0, MAX_SCENES);
}

// ── changing the grid ───────────────────────────────────────────────────────────────────────
export interface SlotRef { sceneId: string; columnId: string }
export const slotKey = (s: SlotRef): string => `${s.sceneId}|${s.columnId}`;
const patchScene = (g: LiveGrid, id: string, fn: (s: LiveScene) => LiveScene): LiveGrid => ({ ...g, scenes: g.scenes.map((s) => (s.id === id ? fn(s) : s)) });
export const setSlot = (g: LiveGrid, at: SlotRef, patternId: string | null): LiveGrid => patchScene(g, at.sceneId, (s) => {
  const { [at.columnId]: _old, ...slots } = s.slots, { [at.columnId]: _was, ...follow } = s.follow ?? {};
  return patternId ? { ...s, slots: { ...slots, [at.columnId]: patternId } } : { ...s, slots, follow };
});
/** Put a slot somewhere else, with what follows it. Moving onto a full slot swaps the two. */
export function placeSlot(g: LiveGrid, from: SlotRef, to: SlotRef, copy: boolean): LiveGrid {
  const at = (r: SlotRef) => { const s = g.scenes.find((x) => x.id === r.sceneId); return { pattern: s?.slots[r.columnId] ?? null, follow: s?.follow?.[r.columnId] }; };
  const a = at(from), b = at(to);
  if (!a.pattern || slotKey(from) === slotKey(to)) return g;
  const put = (x: LiveGrid, r: SlotRef, v: typeof a) => patchScene(setSlot(x, r, null), r.sceneId, (s) => (v.pattern ? { ...s, slots: { ...s.slots, [r.columnId]: v.pattern }, ...(v.follow ? { follow: { ...s.follow, [r.columnId]: v.follow } } : {}) } : s));
  return copy ? put(g, to, a) : put(put(g, to, a), from, b);
}
/** put a channel in a column, or in none */
export const moveChannel = (g: LiveGrid, channelId: string, columnId: string | null): LiveGrid => ({
  ...g, columns: g.columns.map((c) => ({ ...c, channelIds: [...c.channelIds.filter((id) => id !== channelId), ...(c.id === columnId ? [channelId] : [])] })),
});

// ── playing ─────────────────────────────────────────────────────────────────────────────────
/** What a scene starts, and the columns its empty slots stop. */
export function sceneParts(g: LiveGrid, sceneId: string): { parts: SlotRef[]; halts: string[] } {
  const scene = g.scenes.find((s) => s.id === sceneId);
  if (!scene) return { parts: [], halts: [] };
  const full = (c: LiveColumn) => !!scene.slots[c.id];
  return { parts: g.columns.filter(full).map((c) => ({ sceneId, columnId: c.id })), halts: g.columns.filter((c) => !full(c)).map((c) => c.id) };
}
/** The scene whose slot comes after this one in its column, "stop", or null to let it play on. `before` = the scene that played there before. */
export function followUp(g: LiveGrid, at: SlotRef, before: string | null, random: () => number = Math.random): string | "stop" | null {
  const follow = g.scenes.find((s) => s.id === at.sceneId)?.follow?.[at.columnId];
  if (!follow) return null;
  if (follow.action === "stop") return "stop";
  const full = g.scenes.filter((s) => s.slots[at.columnId]).map((s) => s.id), i = full.indexOf(at.sceneId), others = full.filter((id) => id !== at.sceneId);
  if (!others.length) return null;
  if (follow.action === "back") return before && others.includes(before) ? before : null;
  return follow.action === "next" ? full[(i + 1) % full.length]! : others[Math.min(others.length - 1, Math.floor(random() * others.length))]!;
}

// ── writing it down ─────────────────────────────────────────────────────────────────────────
/** one pattern, started by hand: the engine's log of it */
export interface Performed { trackId: string; patternId: string; startTick: number; endTick: number | null; channelIds?: string[] }
/** after = behind the end of the song, replace = instead of its patterns, over = where it was played, on top of the song */
export type WriteMode = "after" | "replace" | "over";

/** Only these channels of a pattern, as a pattern of its own: the one there already is, when it holds exactly that. */
export function partPattern(p: Project, source: Pattern, channelIds: readonly string[], name: string, color = source.color): { project: Project; patternId: string } {
  const own = <T,>(r: Record<string, T> | undefined, keep: (v: T) => boolean): Record<string, T> => Object.fromEntries(Object.entries(r ?? {}).filter(([id, v]) => channelIds.includes(id) && keep(v)).sort(([a], [b]) => (a < b ? -1 : 1)));
  const steps = own(source.steps, (l) => l.length > 0), notes = own(source.notes, (l) => l.length > 0);
  const lengths = own(source.channelLengths, () => true);
  const same = (x: Pattern): string => JSON.stringify([
    x.lengthSteps, x.swing,
    Object.entries(x.steps).filter(([, l]) => l.length).sort(([a], [b]) => (a < b ? -1 : 1)),
    Object.entries(x.notes).filter(([, l]) => l.length).sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, l]) => [id, l.map(({ id: _id, ...n }) => n)]),
    Object.entries(x.channelLengths ?? {}).filter(([id]) => x.steps[id]?.length || x.notes[id]?.length).sort(([a], [b]) => (a < b ? -1 : 1)),
  ]);
  const part: Pattern = { ...source, id: newId("pat"), name, color, steps, notes, channelLengths: Object.keys(lengths).length ? lengths : undefined };
  const want = same(part), there = same(source) === want ? source : p.patterns.find((x) => same(x) === want);
  return there ? { project: p, patternId: there.id } : { project: { ...p, patterns: [...p.patterns, part] }, patternId: part.id };
}

const barUp = (tick: number, bar: number) => Math.ceil(tick / bar) * bar;
/** Where a take ends: the end of the bar you stopped in, or the bar line you just passed. */
export const takeEnd = (heard: number, sig: TimeSignature): number => { const bar = ticksPerBar(sig); return Math.max(bar, barUp(heard - TICKS_PER_STEP, bar)); };

/** The performance between two ticks as clips on one track a column. `at` is where in the song it begins; no clips = nothing sounded. */
export function writePerformance(p: Project, columns: readonly LiveColumn[], log: readonly Performed[], from: number, to: number, mode: WriteMode): { project: Project; clips: Clip[]; at: number } {
  const bar = ticksPerBar(p.timeSignature);
  const at = mode === "over" ? from : mode === "replace" ? 0 : barUp(Math.max(0, ...p.clips.map((c) => c.startTick + c.lengthTicks)), bar);
  let project = p;
  const clips: Clip[] = [], tracks = new Map<string, string>();
  for (const x of log) {
    const start = Math.max(from, x.startTick), end = Math.min(to, x.endTick ?? to), column = columns.find((c) => c.id === x.trackId);
    const source = p.patterns.find((y) => y.id === x.patternId), channelIds = x.channelIds ?? column?.channelIds;
    if (end <= start || !column || !source || !channelIds || !hasPart(source, channelIds)) continue;
    const part = partPattern(project, source, channelIds, `${source.name} (${column.name})`);
    project = part.project;
    let trackId = tracks.get(column.id) ?? project.tracks.find((t) => t.kind === "pattern" && !t.muted && t.name === column.name && ![...tracks.values()].includes(t.id))?.id;
    if (!trackId) {
      trackId = newId("trk");
      project = { ...project, tracks: [...project.tracks, { id: trackId, name: column.name, color: column.color, kind: "pattern", height: 56, muted: false, soloed: false, mixerChannelId: null, groupId: null, armed: false, inputDeviceId: null }] };
    }
    tracks.set(column.id, trackId);
    clips.push({
      id: newId("clip"), trackId, kind: "pattern", patternId: part.patternId, startTick: start - from + at, lengthTicks: end - start, offsetTicks: start - x.startTick,
      color: source.color, name: source.name, muted: false, gainDb: 0, fadeInTicks: 0, fadeOutTicks: 0, reversed: false, pitchSemitones: 0, stretch: 1, loopSource: false, automationPoints: [],
    });
  }
  if (!clips.length) return { project: p, clips, at };
  // recordings of a voice and drawn automation are not what was jammed over: they stay
  const kept = mode === "replace" ? project.clips.filter((c) => c.kind !== "pattern") : project.clips;
  return { project: { ...project, clips: [...kept, ...clips] }, clips, at };
}
