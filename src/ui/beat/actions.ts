/** Everything the rack can do to steps and rows. Reads the store when it acts, so fast clicks never work from an old copy. */
import type { Channel, Pattern, Step } from "../../../shared/project";
import { clamp, euclideanPattern } from "../../../shared/time";
import { accentEvery, clearSteps, copySteps, fillLastBeat, ghostNotes, kitFill, nudgeSteps, paintSteps, pasteSteps, patchSteps, polyrhythm, reverseSteps, shiftSteps, thin, type StepPatch } from "../../../shared/patterntools";
import { stepsPerBeat, trackLength } from "../../../shared/stepplay";
import { linkHats } from "../../../shared/choke";
import { useStudio } from "../../state/store";
import { engine } from "../../engine/engine";
import { getKitSound } from "../../engine/kits";
import { BRAIN_STYLES, type BrainStyle } from "../../engine/beat-brain";
import { randomRow } from "./randomize";
import { useRack, selRows, selSpan, type StepSel } from "./rack-store";
import { askNumber, askText } from "../shell/Ask";

const studio = () => useStudio.getState();
const project = () => studio().project;
const seed = () => 1 + Math.floor(Math.random() * 0x7fffffff);

export function currentPattern(): Pattern | undefined {
  const s = studio();
  return s.project.patterns.find((p) => p.id === s.selection.patternId) ?? s.project.patterns[0];
}
export const patchPattern = (id: string, fn: (p: Pattern) => Pattern): void =>
  studio().update((p) => {
    const now = p.patterns.find((x) => x.id === id);
    const next = now && fn(now);
    return !next || next === now ? p : { ...p, patterns: p.patterns.map((x) => (x === now ? next : x)) };
  });
/** Rewrite one row; returning the same array means nothing happened. `len` = where the row starts over. */
export const editRow = (channelId: string, fn: (steps: Step[], len: number, p: Pattern) => Step[]): void => {
  const pattern = currentPattern();
  if (!pattern) return;
  patchPattern(pattern.id, (p) => {
    const now = p.steps[channelId] ?? [];
    const next = fn(now, trackLength(p, channelId), p);
    return next === now ? p : { ...p, steps: { ...p.steps, [channelId]: next } };
  });
};
export const patchChannel = (id: string, patch: Partial<Channel>, undoable = true): void =>
  studio().update((p) => ({ ...p, channels: p.channels.map((c) => (c.id === id ? { ...c, ...patch } : c)) }), { undoable });

export const drumRoleOf = (ch: Channel): string => (ch.instrument.type === "drum-sound" ? getKitSound(ch.instrument.kitId, ch.instrument.soundId).role : ch.instrument.type);

// ── single steps ──
export function toggleStep(channelId: string, column: number): void {
  const p = currentPattern();
  if (!p) return;
  const i = column % trackLength(p, channelId);
  const on = (p.steps[channelId] ?? []).some((s) => s.index === i);
  editRow(channelId, (steps) => paintSteps(steps, [i], !on));
  if (!on) audition(channelId);
}
export function audition(channelId: string): void { void engine.auditionNote(channelId, 48, 0.3, 0.85); }

/** Columns lo..hi of a row on or off; columns past a short row's end mean the step they repeat. */
export function paintColumns(channelId: string, from: number, to: number, on: boolean): void {
  const cols = Array.from({ length: Math.abs(to - from) + 1 }, (_, k) => Math.min(from, to) + k);
  editRow(channelId, (steps, len) => paintSteps(steps, cols.map((c) => c % len), on));
}

// ── a selection (one step is a selection of one) ──
export const oneStep = (channelId: string, i: number): StepSel => ({ patternId: currentPattern()?.id ?? "", chA: channelId, chB: channelId, a: i, b: i });
export const inSel = (sel: StepSel | null, channelId: string, i: number): boolean => {
  if (!sel || sel.patternId !== currentPattern()?.id) return false;
  const [lo, hi] = selSpan(sel);
  return i >= lo && i <= hi && selRows(sel, project().channels).includes(channelId);
};
const eachRow = (sel: StepSel, fn: (steps: Step[], lo: number, hi: number, len: number, row: number) => Step[]): void => {
  const rows = selRows(sel, project().channels);
  const [lo, hi] = selSpan(sel);
  patchPattern(sel.patternId, (p) => {
    let steps = p.steps;
    rows.forEach((id, k) => {
      const now = p.steps[id] ?? [], len = trackLength(p, id);
      if (lo >= len) return; // only repeats of a short row in here
      const next = fn(now, lo, Math.min(hi, len - 1), len, k);
      if (next !== now) steps = { ...steps, [id]: next };
    });
    return steps === p.steps ? p : { ...p, steps };
  });
};
export function selectedSteps(sel: StepSel): Step[] {
  const p = project().patterns.find((x) => x.id === sel.patternId);
  const [lo, hi] = selSpan(sel);
  return p ? selRows(sel, project().channels).flatMap((id) => (p.steps[id] ?? []).filter((s) => s.index >= lo && s.index <= hi && s.index < trackLength(p, id))) : [];
}
export const patchSel = (sel: StepSel, patch: StepPatch): void => eachRow(sel, (st, lo, hi) => patchSteps(st, lo, hi, patch));
export const deleteSel = (sel: StepSel): void => eachRow(sel, (st, lo, hi) => (st.some((s) => s.index >= lo && s.index <= hi) ? clearSteps(st, lo, hi) : st));
export const louder = (sel: StepSel, by: number): void =>
  eachRow(sel, (st, lo, hi) => st.map((s) => (s.index >= lo && s.index <= hi ? { ...s, velocity: Math.round(clamp(s.velocity + by, 0.05, 1) * 100) / 100 } : s)));

export function copySel(sel: StepSel): void {
  const p = project().patterns.find((x) => x.id === sel.patternId);
  if (!p) return;
  const [lo, hi] = selSpan(sel);
  const rows = selRows(sel, project().channels).map((id) => copySteps((p.steps[id] ?? []).filter((s) => s.index < trackLength(p, id)), lo, hi));
  useRack.getState().set({ clip: { width: hi - lo + 1, rows } });
  studio().toast(`Copied ${hi - lo + 1} step${hi > lo ? "s" : ""}${rows.length > 1 ? ` of ${rows.length} channels` : ""}`);
}
/** Paste from this corner on; what lands is selected, so pasting again carries on after it. */
export function pasteAt(channelId: string, i: number): void {
  const { clip } = useRack.getState();
  const p = currentPattern();
  const ids = project().channels.map((c) => c.id), top = ids.indexOf(channelId);
  if (!clip || !p || top < 0) return;
  const bottom = Math.min(ids.length, top + clip.rows.length) - 1;
  const sel: StepSel = { patternId: p.id, chA: channelId, chB: ids[bottom]!, a: i, b: Math.min(p.lengthSteps, i + clip.width) - 1 };
  eachRow(sel, (st, lo, hi, len, k) => pasteSteps(st, clip.rows[k]!.filter((s) => s.index <= hi - lo), lo, hi - lo + 1, len));
  useRack.getState().set({ sel });
}
export function nudgeSel(sel: StepSel, by: number): void {
  const p = project().patterns.find((x) => x.id === sel.patternId);
  if (!p) return;
  const [lo, hi] = selSpan(sel);
  const whole = lo === 0 && hi >= p.lengthSteps - 1;
  if (!whole && (lo + by < 0 || hi + by >= p.lengthSteps)) return;
  eachRow(sel, (st, a, b, len) => nudgeSteps(st, a, b, by, len));
  if (!whole) useRack.getState().set({ sel: { ...sel, a: sel.a + by, b: sel.b + by } });
}

// ── whole rows ──
export function copyRow(from: string, to: string): void {
  const p = currentPattern();
  if (!p || from === to) return;
  patchPattern(p.id, (x) => {
    const lengths = { ...x.channelLengths };
    if (lengths[from]) lengths[to] = lengths[from]!; else delete lengths[to];
    return { ...x, steps: { ...x.steps, [to]: (x.steps[from] ?? []).map((s) => ({ ...s })) }, channelLengths: Object.keys(lengths).length ? lengths : undefined };
  });
  const name = (id: string) => project().channels.find((c) => c.id === id)?.name ?? "";
  studio().toast(`${name(from)}'s steps copied to ${name(to)}`);
}
/** Put a row where another one is. */
export const moveRow = (id: string, toId: string): void =>
  studio().update((p) => {
    const at = p.channels.findIndex((c) => c.id === id), to = p.channels.findIndex((c) => c.id === toId);
    if (at < 0 || to < 0 || at === to) return p;
    const channels = [...p.channels];
    channels.splice(to, 0, channels.splice(at, 1)[0]!);
    return { ...p, channels };
  });
export const moveRowBy = (id: string, by: number): void => {
  const ids = project().channels.map((c) => c.id), to = ids[ids.indexOf(id) + by];
  if (to) moveRow(id, to);
};
export async function renameChannel(ch: Channel): Promise<void> {
  const name = await askText("Channel name", ch.name);
  if (name) patchChannel(ch.id, { name });
}
export function deleteChannel(ch: Channel): void {
  if (!confirm(`Remove channel "${ch.name}"?`)) return;
  const without = <T,>(rec: Record<string, T>): Record<string, T> => { const { [ch.id]: _gone, ...rest } = rec; return rest; };
  studio().update((p) => ({
    ...p,
    channels: p.channels.filter((c) => c.id !== ch.id),
    patterns: p.patterns.map((x) => ({ ...x, steps: without(x.steps), notes: without(x.notes), ...(x.channelLengths ? { channelLengths: without(x.channelLengths) } : {}) })),
  }));
}
export const setRowLength = (channelId: string, steps: number | null): void => {
  const p = currentPattern();
  if (p) studio().dispatch({ type: "setChannelLength", patternId: p.id, channelId, lengthSteps: steps });
};
export function cutHats(): void {
  studio().update((p) => ({ ...p, channels: linkHats(p.channels) }));
  studio().toast("Hats cut each other: the open hat stops when a closed one plays", "success");
}

// ── writing parts ──
const inRow = (fn: (steps: Step[], len: number) => Step[]) => (channelId: string): void =>
  // steps parked past a short row's end are left alone
  editRow(channelId, (steps, len) => [...fn(steps.filter((s) => s.index < len), len), ...steps.filter((s) => s.index >= len)]);

export const generators = {
  euclidean: async (channelId: string) => {
    const pulses = await askNumber("How many hits?", 5, "They are spread as evenly as they can be: the rhythm under a lot of African and Latin music");
    if (pulses === null) return;
    const rot = await askNumber("Start how many steps later?", 0, "0 puts the first hit on the first step");
    if (rot === null) return;
    inRow((_, len) => euclideanPattern(len, pulses, rot).flatMap((on, i) => (on ? [{ index: i, velocity: 0.85, probability: 1, micro: 0 }] : [])))(channelId);
  },
  randomize: (channelId: string) => {
    const ch = project().channels.find((c) => c.id === channelId);
    if (!ch) return;
    let style: BrainStyle = "boom-bap";
    try { const v = JSON.parse(localStorage.getItem("pf_brain_style") ?? "null"); if (BRAIN_STYLES.includes(v)) style = v; } catch {}
    inRow((_, len) => randomRow(drumRoleOf(ch), len, seed(), style))(channelId);
  },
  humanize: inRow((steps) => steps.map((s) => ({
    ...s,
    velocity: clamp(s.velocity + (Math.random() - 0.5) * 0.25, 0.2, 1),
    micro: Math.round(clamp(s.micro + (Math.random() - 0.5) * 6, -12, 12)),
  }))),
  fill: (channelId: string) => {
    inRow((steps, len) => fillLastBeat(steps, len, stepsPerBeat(project().timeSignature), seed()))(channelId);
    studio().toast("Fill written on the last beat");
  },
  ghosts: (channelId: string) => {
    inRow((steps, len) => ghostNotes(steps, len, 0.3, seed()))(channelId);
    studio().toast("Ghost notes added between hits");
  },
  shift: (channelId: string, by: number) => inRow((steps, len) => shiftSteps(steps, by, len))(channelId),
  poly: async (channelId: string) => {
    const n = await askNumber("A hit every how many steps?", 3, "3 rolls against the four-step beat");
    if (n !== null && n >= 1) inRow((_, len) => polyrhythm(len, n))(channelId);
  },
  accent: inRow((steps) => accentEvery(steps, 4, 0.2)),
  thin: inRow((steps) => thin(steps, 0.4, seed())),
  reverse: inRow((steps, len) => reverseSteps(steps, len)),
  /** keep the beats, move some of the hits between them */
  variation: inRow((steps, len) => {
    const out = steps.filter((s) => s.index % 4 === 0);
    for (const s of steps.filter((x) => x.index % 4 !== 0)) out.push(Math.random() < 0.6 ? s : { ...s, index: Math.floor(Math.random() * len) });
    const seen = new Set<number>();
    return out.filter((s) => !seen.has(s.index) && seen.add(s.index));
  }),
};

/** Drum fill for the whole kit on the last beat, one undo step. */
export function writeKitFill(): void {
  const p = currentPattern();
  if (!p) return;
  const drums = project().channels.filter((c) => c.instrument.type === "drum-sound");
  const byRole = new Map<string, string>();
  for (const c of drums) { const r = drumRoleOf(c); if (!byRole.has(r)) byRole.set(r, c.id); }
  if (!byRole.size) return studio().toast("Add some drum channels first", "error");
  const rows = Object.fromEntries([...byRole].map(([r, id]) => [r, (p.steps[id] ?? []).filter((s) => s.index < trackLength(p, id))]));
  const fill = kitFill(rows, p.lengthSteps, stepsPerBeat(project().timeSignature), seed());
  patchPattern(p.id, (x) => ({ ...x, steps: { ...x.steps, ...Object.fromEntries(Object.entries(fill).filter(([r]) => trackLength(x, byRole.get(r)!) === x.lengthSteps).map(([r, st]) => [byRole.get(r)!, st!])) } }));
  studio().toast("Fill written on the last beat. Press again for another, ⌘Z to undo.", "success");
}

