/**
 * What changed between two states of a song, in plain words ("+12 notes in Melody 2", "Tempo 140→145").
 * Used by the version history, the undo panel and the Home shelf. Pure.
 */
import type { Clip, EffectInstance, EffectType, Note, Pattern, Project, Step } from "./project";

export interface Change {
  /** how much it says about the edit: the biggest come first */
  weight: number;
  /** "+12 notes in Melody 2" */
  text: string;
  /** the same change as an action, for undo steps: "Add 12 notes" */
  step: string;
}

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const short = (s: string) => (s.length > 28 ? `${s.slice(0, 27)}…` : s);
const byId = <T extends { id: string }>(list: readonly T[]) => new Map(list.map((x) => [x.id, x]));

interface ListDiff<T> { added: T[]; removed: T[]; changed: Array<[T, T]> }
function diffList<T extends { id: string }>(a: readonly T[], b: readonly T[]): ListDiff<T> {
  if (a === b) return { added: [], removed: [], changed: [] };
  const was = byId(a), is = byId(b);
  return {
    added: b.filter((x) => !was.has(x.id)),
    removed: a.filter((x) => !is.has(x.id)),
    changed: b.flatMap((x): Array<[T, T]> => { const o = was.get(x.id); return o && !same(o, x) ? [[o, x]] : []; }),
  };
}

const where = (names: string[]) => { const u = [...new Set(names)]; return u.length === 1 ? ` in ${short(u[0]!)}` : u.length ? ` in ${u.length} parts` : ""; };

function addRemove(out: Change[], label: string, d: { added: Array<{ name?: string }>; removed: Array<{ name?: string }> }, weight: number) {
  const one = (list: Array<{ name?: string }>) => (list.length === 1 && list[0]!.name ? `${label} "${short(list[0]!.name)}"` : plural(list.length, label));
  if (d.added.length) out.push({ weight: weight + d.added.length, text: `${one(d.added)} added`, step: `Add ${one(d.added)}` });
  if (d.removed.length) out.push({ weight: weight + d.removed.length, text: `${one(d.removed)} deleted`, step: `Delete ${one(d.removed)}` });
}

/** effects by the names on their windows, where the stored type isn't already a word */
const FX_NAMES: Partial<Record<EffectType, string>> = { eq3: "EQ", eq8: "EQ 8", shaper: "volume shaper", midside: "mid/side", ott: "OTT", deesser: "de-esser", bitcrusher: "bit crusher", lofi: "lo-fi", multiband: "multiband compressor", autopan: "auto pan", pingpong: "ping-pong delay", autowah: "auto-wah", pitchshift: "pitch shift", ringmod: "ring mod" };
const fxNames = (list: EffectInstance[]) => list.slice(0, 3).map((e) => FX_NAMES[e.type] ?? e.type).join(", ") + (list.length > 3 ? ` and ${list.length - 3} more` : "");
/** what was turned on one effect */
function fxMove(a: EffectInstance, b: EffectInstance): string {
  if (a.enabled !== b.enabled) return b.enabled ? " on" : " off";
  if (b.type === "eq8") {
    const bands = [...new Set(Object.keys(b.params).filter((k) => a.params[k] !== b.params[k]).flatMap((k) => /^b(\d)/.exec(k)?.[1] ?? []))];
    if (bands.length === 1) {
      const n = bands[0]!, gain = b.params[`b${n}gain`], hz = b.params[`b${n}freq`];
      const what = [gain !== undefined && gain !== a.params[`b${n}gain`] ? db(gain) : "", hz !== undefined && hz !== a.params[`b${n}freq`] ? `${Math.round(hz)} Hz` : ""].filter(Boolean).join(" at ");
      return ` band ${n}${what ? `: ${what}` : ""}`;
    }
    if (bands.length) return `: ${bands.length} bands`;
  }
  return same({ ...a, mix: 0 }, { ...b, mix: 0 }) ? " dry/wet" : same({ ...a, sync: 0 }, { ...b, sync: 0 }) ? " tempo sync" : "";
}

/** the one thing that was changed about a set of notes or steps, or null when it was several */
function sameField<T extends object>(pairs: Array<[T, T]>, names: Partial<Record<keyof T, string>>): string | null {
  const fields = new Set(pairs.flatMap(([a, b]) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !same(a[k as keyof T], b[k as keyof T]))));
  return fields.size === 1 ? names[[...fields][0] as keyof T] ?? null : null;
}
const NOTE_FIELDS: Partial<Record<keyof Note, string>> = { muted: "mute", slide: "slide", pan: "pan", probability: "chance" };
const STEP_FIELDS: Partial<Record<keyof Step, string>> = { ratchet: "roll", pitch: "pitch", pan: "pan", every: "play every few rounds", probability: "chance", velocity: "velocity", micro: "timing" };

function patternChanges(out: Change[], pairs: Array<[Pattern, Pattern]>, channelName: (id: string) => string) {
  const n = { add: 0, del: 0, move: 0, pitch: 0, len: 0, vel: 0, other: 0 };
  const at: Record<keyof typeof n, string[]> = { add: [], del: [], move: [], pitch: [], len: [], vel: [], other: [] };
  const s = { add: 0, del: 0, edit: 0 };
  const sAt = { add: [] as string[], del: [] as string[], edit: [] as string[] };
  const oddNotes: Array<[Note, Note]> = [], oddSteps: Array<[Step, Step]> = [];
  const hit = <K extends string>(count: Record<K, number>, names: Record<K, string[]>, k: K, name: string, by = 1) => { if (by) { count[k] += by; names[k].push(name); } };
  for (const [a, b] of pairs) {
    if (a.name !== b.name) out.push({ weight: 4, text: `pattern renamed to "${short(b.name)}"`, step: `Rename pattern to "${short(b.name)}"` });
    if (a.lengthSteps !== b.lengthSteps) out.push({ weight: 8, text: `${short(b.name)} is ${b.lengthSteps} steps long`, step: `Pattern length ${b.lengthSteps} steps` });
    if (a.swing !== b.swing) out.push({ weight: 5, text: `swing ${Math.round(b.swing * 100)}% in ${short(b.name)}`, step: `Swing ${Math.round(b.swing * 100)}%` });
    for (const ch of new Set([...Object.keys(a.channelLengths ?? {}), ...Object.keys(b.channelLengths ?? {})])) {
      const len = b.channelLengths?.[ch], who = channelName(ch);
      if (a.channelLengths?.[ch] !== len) out.push({ weight: 7, text: len ? `${who} loops every ${len} steps in ${short(b.name)}` : `${who} is as long as ${short(b.name)} again`, step: len ? `Loop ${who} every ${len} steps` : `${who} full length` });
    }
    for (const ch of new Set([...Object.keys(a.notes), ...Object.keys(b.notes)])) {
      if (a.notes[ch] === b.notes[ch]) continue;
      const d = diffList<Note>(a.notes[ch] ?? [], b.notes[ch] ?? []);
      const name = channelName(ch);
      // rewritten with new ids (quantize, humanize, a generator): the same note under a new id is not a change
      const key = (x: Note) => `${x.pitch}|${x.startTick}|${x.lengthTicks}|${x.velocity}`;
      const spare = new Map<string, number>();
      for (const x of d.removed) spare.set(key(x), (spare.get(key(x)) ?? 0) + 1);
      let kept = 0;
      for (const x of d.added) { const left = spare.get(key(x)) ?? 0; if (left) { spare.set(key(x), left - 1); kept++; } }
      hit(n, at, "add", name, d.added.length - kept);
      hit(n, at, "del", name, d.removed.length - kept);
      for (const [x, y] of d.changed) {
        if (x.pitch === y.pitch && x.startTick === y.startTick && x.lengthTicks === y.lengthTicks && x.velocity === y.velocity) oddNotes.push([x, y]);
        hit(n, at, x.pitch !== y.pitch ? "pitch" : x.startTick !== y.startTick ? "move" : x.lengthTicks !== y.lengthTicks ? "len" : x.velocity !== y.velocity ? "vel" : "other", name);
      }
    }
    for (const ch of new Set([...Object.keys(a.steps), ...Object.keys(b.steps)])) {
      if (a.steps[ch] === b.steps[ch]) continue;
      const was = new Map((a.steps[ch] ?? []).map((x: Step) => [x.index, x])), is = new Map((b.steps[ch] ?? []).map((x: Step) => [x.index, x]));
      const name = channelName(ch);
      hit(s, sAt, "add", name, [...is.keys()].filter((i) => !was.has(i)).length);
      hit(s, sAt, "del", name, [...was.keys()].filter((i) => !is.has(i)).length);
      const edited = [...is].flatMap(([i, x]): Array<[Step, Step]> => { const o = was.get(i); return o && !same(o, x) ? [[o, x]] : []; });
      oddSteps.push(...edited);
      hit(s, sAt, "edit", name, edited.length);
    }
  }
  const note = (c: number) => plural(c, "note"), step = (c: number) => plural(c, "hit");
  const say = (count: number, text: string, act: string, names: string[]) => { if (count) out.push({ weight: 6 + count, text: text + where(names), step: act + where(names) }); };
  say(n.add, `+${note(n.add)}`, `Add ${note(n.add)}`, at.add);
  say(n.del, `−${note(n.del)}`, `Delete ${note(n.del)}`, at.del);
  say(n.pitch, `${note(n.pitch)} changed pitch`, `Change pitch of ${note(n.pitch)}`, at.pitch);
  say(n.move, `${note(n.move)} moved`, `Move ${note(n.move)}`, at.move);
  say(n.len, `${note(n.len)} resized`, `Resize ${note(n.len)}`, at.len);
  say(n.vel, `velocity of ${note(n.vel)}`, `Velocity of ${note(n.vel)}`, at.vel);
  const noteField = sameField(oddNotes, NOTE_FIELDS), stepField = sameField(oddSteps, STEP_FIELDS);
  say(n.other, noteField ? `${noteField} of ${note(n.other)}` : `${note(n.other)} edited`, noteField ? `${cap(noteField)} of ${note(n.other)}` : `Edit ${note(n.other)}`, at.other);
  say(s.add, `+${step(s.add)}`, `Add ${step(s.add)}`, sAt.add);
  say(s.del, `−${step(s.del)}`, `Remove ${step(s.del)}`, sAt.del);
  say(s.edit, stepField ? `${stepField} of ${step(s.edit)}` : `${step(s.edit)} edited`, stepField ? `${cap(stepField)} of ${step(s.edit)}` : `Edit ${step(s.edit)}`, sAt.edit);
}

function clipChanges(out: Change[], d: ListDiff<Clip>) {
  const c = (n: number) => plural(n, "clip");
  if (d.added.length) out.push({ weight: 10 + d.added.length, text: `+${c(d.added.length)}`, step: `Add ${c(d.added.length)}` });
  if (d.removed.length) out.push({ weight: 10 + d.removed.length, text: `−${c(d.removed.length)}`, step: `Delete ${c(d.removed.length)}` });
  let moved = 0, trimmed = 0, muted = 0, automation = 0, other = 0;
  for (const [a, b] of d.changed) {
    if (a.startTick !== b.startTick && a.lengthTicks === b.lengthTicks || a.trackId !== b.trackId) moved++;
    else if (a.lengthTicks !== b.lengthTicks || a.offsetTicks !== b.offsetTicks) trimmed++;
    else if (a.muted !== b.muted) muted++;
    else if (!same(a.automationPoints, b.automationPoints)) automation++;
    else other++;
  }
  if (moved) out.push({ weight: 7 + moved, text: `${c(moved)} moved`, step: `Move ${c(moved)}` });
  if (trimmed) out.push({ weight: 7 + trimmed, text: `${c(trimmed)} resized`, step: `Resize ${c(trimmed)}` });
  if (muted) out.push({ weight: 6 + muted, text: `${c(muted)} muted or unmuted`, step: `Mute ${c(muted)}` });
  if (automation) out.push({ weight: 6 + automation, text: "automation edited", step: "Edit automation" });
  if (other) out.push({ weight: 5 + other, text: `${c(other)} edited`, step: `Edit ${c(other)}` });
}

const db = (v: number) => `${v > 0 ? "+" : ""}${Math.round(v * 10) / 10} dB`;

/** Every difference, the most telling first. `modifiedAt` and view state don't count. */
export function diffProjects(a: Project, b: Project): Change[] {
  if (a === b) return [];
  const out: Change[] = [];
  const names = new Map([...a.channels, ...b.channels].map((c) => [c.id, c.name]));
  if (a.name !== b.name) out.push({ weight: 30, text: `renamed to "${short(b.name)}"`, step: `Rename to "${short(b.name)}"` });
  if (!same(a.live, b.live)) out.push({ weight: 6, text: "the Live page changed", step: "Change the Live page" });
  if (a.bpm !== b.bpm) out.push({ weight: 28, text: `tempo ${a.bpm}→${b.bpm}`, step: `Tempo ${a.bpm}→${b.bpm}` });
  if (a.key !== b.key || a.scale !== b.scale) out.push({ weight: 20, text: `key ${b.key} ${b.scale}`, step: `Key ${b.key} ${b.scale}` });
  if (!same(a.timeSignature, b.timeSignature)) out.push({ weight: 20, text: `time signature ${b.timeSignature.num}/${b.timeSignature.den}`, step: `Time signature ${b.timeSignature.num}/${b.timeSignature.den}` });
  if (a.swing !== b.swing) out.push({ weight: 12, text: `swing ${Math.round(b.swing * 100)}%`, step: `Song swing ${Math.round(b.swing * 100)}%` });

  const ch = diffList(a.channels, b.channels);
  addRemove(out, "instrument", ch, 16);
  for (const [x, y] of ch.changed) {
    const n = short(y.name);
    if (x.name !== y.name) out.push({ weight: 4, text: `${short(x.name)} renamed to ${n}`, step: `Rename ${short(x.name)} to ${n}` });
    if (!same(x.instrument, y.instrument)) {
      const swapped = JSON.stringify({ ...x.instrument, params: 0 }) !== JSON.stringify({ ...y.instrument, params: 0 });
      out.push({ weight: swapped ? 12 : 9, text: swapped ? `new sound on ${n}` : `${n} sound tweaked`, step: swapped ? `Change ${n}'s sound` : `Tweak ${n}'s sound` });
    }
    if (x.volumeDb !== y.volumeDb) out.push({ weight: 7, text: `${n} volume ${db(y.volumeDb)}`, step: `${n} volume` });
    if (x.pan !== y.pan) out.push({ weight: 6, text: `${n} pan`, step: `${n} pan` });
    if (x.muted !== y.muted) out.push({ weight: 7, text: `${n} ${y.muted ? "muted" : "unmuted"}`, step: `${y.muted ? "Mute" : "Unmute"} ${n}` });
    if (x.soloed !== y.soloed) out.push({ weight: 5, text: `${n} ${y.soloed ? "soloed" : "unsoloed"}`, step: `${y.soloed ? "Solo" : "Unsolo"} ${n}` });
    if (x.color !== y.color || x.mixerChannelId !== y.mixerChannelId) out.push({ weight: 3, text: `${n} settings`, step: `${n} settings` });
  }

  const choked = ch.changed.filter(([x, y]) => x.chokeGroup !== y.chokeGroup).map(([, y]) => y);
  if (choked.length) out.push({ weight: 7, text: `${choked.map((c) => short(c.name)).slice(0, 3).join(", ")} ${choked.every((c) => c.chokeGroup) ? "cut each other off" : "ring freely again"}`, step: `Choke group of ${choked.map((c) => short(c.name)).slice(0, 3).join(", ")}` });

  const pt = diffList(a.patterns, b.patterns);
  addRemove(out, "pattern", pt, 14);
  patternChanges(out, pt.changed, (id) => names.get(id) ?? "a part");
  clipChanges(out, diffList(a.clips, b.clips));

  const mx = diffList(a.mixer.channels, b.mixer.channels);
  addRemove(out, "mixer channel", mx, 9);
  for (const [x, y] of mx.changed) {
    const n = short(y.name);
    const fx = diffList(x.effects, y.effects);
    if (x.volumeDb !== y.volumeDb) out.push({ weight: 7, text: `${n} level ${db(y.volumeDb)}`, step: `${n} level` });
    if (x.pan !== y.pan) out.push({ weight: 6, text: `${n} mixer pan`, step: `${n} mixer pan` });
    if (x.muted !== y.muted) out.push({ weight: 7, text: `${n} ${y.muted ? "muted" : "unmuted"} in the mixer`, step: `${y.muted ? "Mute" : "Unmute"} ${n}` });
    if (x.soloed !== y.soloed) out.push({ weight: 5, text: `${n} solo`, step: `Solo ${n}` });
    if (fx.added.length) out.push({ weight: 9, text: `${fxNames(fx.added)} added to ${n}`, step: `Add ${fxNames(fx.added)} to ${n}` });
    if (fx.removed.length) out.push({ weight: 9, text: `${fxNames(fx.removed)} removed from ${n}`, step: `Remove ${fxNames(fx.removed)} from ${n}` });
    if (fx.changed.length) {
      const what = `${n} ${fxNames(fx.changed.map(([, e]) => e))}${fx.changed.length === 1 ? fxMove(...fx.changed[0]!) : ""}`;
      out.push({ weight: 7, text: what, step: what });
    }
    if (!fx.added.length && !fx.removed.length && !fx.changed.length && x.effects.map((e) => e.id).join() !== y.effects.map((e) => e.id).join()) out.push({ weight: 6, text: `effect order on ${n}`, step: `Effect order on ${n}` });
    if (!same(x.sends, y.sends)) out.push({ weight: 6, text: `${n} sends`, step: `${n} sends` });
    if (x.name !== y.name) out.push({ weight: 3, text: `mixer channel renamed to ${n}`, step: `Rename mixer channel to ${n}` });
    const sc = (c: typeof x) => `${c.sidechainFromId}|${c.sidechainDepth}|${c.sidechainRelease}|${c.sidechainAttack}`;
    if (sc(x) !== sc(y)) out.push({ weight: 7, text: `${n} sidechain`, step: `${n} sidechain` });
    if (x.outputId !== y.outputId || x.color !== y.color) out.push({ weight: 3, text: `${n} routing`, step: `${n} routing` });
  }

  const tr = diffList(a.tracks, b.tracks);
  addRemove(out, "track", tr, 8);
  if (tr.changed.length) out.push({ weight: 4, text: `${plural(tr.changed.length, "track")} changed`, step: `Edit ${plural(tr.changed.length, "track")}` });
  const as = diffList(a.assets, b.assets);
  addRemove(out, "sound", as, 11);
  if (as.changed.length) out.push({ weight: 2, text: `${plural(as.changed.length, "sound")} relabelled`, step: "Edit sound details" });
  const sec = diffList(a.sections, b.sections);
  addRemove(out, "section", sec, 9);
  if (sec.changed.length) out.push({ weight: 5, text: `${plural(sec.changed.length, "section")} changed`, step: `Edit ${plural(sec.changed.length, "section")}` });
  const mk = diffList(a.markers, b.markers);
  addRemove(out, "marker", mk, 4);
  if (mk.changed.length) out.push({ weight: 3, text: `${plural(mk.changed.length, "marker")} changed`, step: `Edit ${plural(mk.changed.length, "marker")}` });
  if (!same(a.takes, b.takes)) out.push({ weight: 8, text: "takes changed", step: "Edit takes" });
  if (a.notes !== b.notes) out.push({ weight: 3, text: "session notes edited", step: "Edit session notes" });
  if (!same(a.loop, b.loop)) out.push({ weight: 1, text: "loop region", step: "Loop region" });
  if (a.metronome !== b.metronome) out.push({ weight: 0, text: "metronome", step: `Metronome ${b.metronome ? "on" : "off"}` });
  // the same things in another order
  if (!out.length) {
    const order = (x: ReadonlyArray<{ id: string }>, y: ReadonlyArray<{ id: string }>) => x !== y && x.some((v, i) => v.id !== y[i]?.id);
    if (order(a.channels, b.channels)) out.push({ weight: 1, text: "instruments reordered", step: "Reorder instruments" });
    else if (order(a.patterns, b.patterns)) out.push({ weight: 1, text: "patterns reordered", step: "Reorder patterns" });
    else if (order(a.tracks, b.tracks)) out.push({ weight: 1, text: "tracks reordered", step: "Reorder tracks" });
    else if (a.countInBars !== b.countInBars || !same(a.ui, b.ui)) out.push({ weight: 0, text: "project settings", step: "Project settings" });
  }
  return out.sort((x, y) => y.weight - x.weight);
}

/** "+12 notes in Melody 2, tempo 140→145, 2 clips moved" */
export function describeChanges(a: Project, b: Project, max = 3): string {
  const all = diffProjects(a, b).filter((c, _i, list) => c.weight > 1 || list.length === 1);
  if (!all.length) return "No changes";
  const text = all.slice(0, max).map((c) => c.text).join(", ") + (all.length > max ? `, and ${all.length - max} more` : "");
  return text[0]!.toUpperCase() + text.slice(1);
}

/** One undo step as an action: "Add 4 notes in Keys", "Kick volume". */
export function stepLabel(a: Project, b: Project): string {
  const all = diffProjects(a, b);
  if (!all.length) return "No visible change";
  if (all.length > 6) return `Big change: ${all[0]!.step[0]!.toLowerCase()}${all[0]!.step.slice(1)} and ${all.length - 1} more`;
  return all[0]!.step + (all.length > 1 ? ` (+${all.length - 1} more)` : "");
}

/** How many things (instruments, patterns, tracks, clips, sounds, sections) this change takes away. */
export function removedCount(a: Project, b: Project): number {
  let n = 0;
  for (const k of ["channels", "patterns", "tracks", "clips", "assets", "sections"] as const) {
    if (a[k] === b[k]) continue;
    const is = new Set((b[k] as Array<{ id: string }>).map((x) => x.id));
    for (const x of a[k] as Array<{ id: string }>) if (!is.has(x.id)) n++;
  }
  return n;
}

/** The arrangement as a few boxes (row, start and width in thousandths of the song, colour): a small picture for lists. */
export type Thumb = Array<[row: number, x: number, w: number, color: string]>;
export function projectThumb(p: Project): Thumb {
  const hex = (c: string | undefined) => (c && /^#[0-9a-f]{3,8}$/i.test(c) ? c : "#4cc2ff");
  const clips = p.clips.filter((c) => c.kind !== "automation" && !c.muted);
  const end = Math.max(1, ...clips.map((c) => c.startTick + c.lengthTicks));
  if (clips.length) {
    const rows = p.tracks.filter((t) => clips.some((c) => c.trackId === t.id)).map((t) => t.id).slice(0, 8);
    const colour = new Map(p.patterns.map((x) => [x.id, x.color]));
    return clips.filter((c) => rows.includes(c.trackId)).slice(0, 80).map((c) => [rows.indexOf(c.trackId), Math.round((c.startTick / end) * 1000), Math.max(8, Math.round((c.lengthTicks / end) * 1000)), hex(c.color ?? p.tracks.find((t) => t.id === c.trackId)?.color ?? colour.get(c.patternId ?? ""))]);
  }
  // no arrangement yet: the first pattern that has something in it
  const pat = p.patterns.find((x) => Object.values(x.steps).some((s) => s.length) || Object.values(x.notes).some((s) => s.length));
  if (!pat) return [];
  const used = p.channels.filter((c) => pat.steps[c.id]?.length || pat.notes[c.id]?.length).slice(0, 8);
  const ticks = pat.lengthSteps * 24;
  return used.flatMap((c, row): Thumb => [
    ...(pat.steps[c.id] ?? []).map((s): Thumb[number] => [row, Math.round((s.index / pat.lengthSteps) * 1000), Math.max(8, Math.round(800 / pat.lengthSteps)), hex(c.color)]),
    ...(pat.notes[c.id] ?? []).map((n): Thumb[number] => [row, Math.round((n.startTick / ticks) * 1000), Math.max(8, Math.round((n.lengthTicks / ticks) * 1000)), hex(c.color)]),
  ]).slice(0, 80);
}
