/** Live: patterns as slots you start by hand. Columns are parts of the rack, rows are scenes. */
import { useEffect, useMemo, useRef, useState } from "react";
import { newId, type Channel, type Follow, type LiveColumn, type LiveScene, type Pattern, type Project } from "../../../shared/project";
import { autoColumns, gridOf, hasPart, looseChannels, MAX_COLUMNS, MAX_SCENES, moveChannel, partPattern, placeSlot, QUANTIZE, scenesFromPatterns, scenesFromSections, setSlot, slotKey, sortIn, type SlotRef, type WriteMode } from "../../../shared/launcher";
import { clamp, ticksPerBar, TICKS_PER_STEP } from "../../../shared/time";
import { engine } from "../../engine/engine";
import { learn, setMidi } from "../../state/live";
import { captureLive, COLUMN_KEYS, launchScene, launchSlot, stopColumns, toggleTake, updateGrid, useLauncher } from "../../state/launcher";
import type { LaunchTarget } from "../../state/midi-map";
import { useStudio, pickFields } from "../../state/store";
import { TouchFxButton } from "../live/TouchFxButton";
import { Menu, type MenuItem } from "../fx/Menu";
import { PageFrame } from "../shell/Chrome";
import { useEscape } from "../shell/escape";
import { Icon } from "../shell/Icons";
import { askText } from "../shell/Ask";

const COLORS = ["#e8663c", "#ffd166", "#8ef58a", "#5ad9c9", "#4cc2ff", "#7b6cff", "#ff7bd5"];
const nextColor = (c: string): string => COLORS[(COLORS.indexOf(c) + 1) % COLORS.length]!;
const FOLLOW: Record<Follow["action"], string> = { next: "the next slot", random: "any other slot", back: "the slot before it", stop: "silence" };
const finePointer = typeof matchMedia !== "undefined" && matchMedia("(pointer: fine)").matches;

const patchPattern = (p: Project, id: string, patch: Partial<Pattern>): Project => ({ ...p, patterns: p.patterns.map((x) => (x.id === id ? { ...x, ...patch } : x)) });
const patchColumn = (id: string, patch: Partial<LiveColumn>) => updateGrid((g) => ({ ...g, columns: g.columns.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));
const patchScene = (id: string, patch: Partial<LiveScene>) => updateGrid((g) => ({ ...g, scenes: g.scenes.map((s) => (s.id === id ? { ...s, ...patch } : s)) }));

/** The part of a pattern this column plays, tiny. */
function Preview({ pattern, channels }: { pattern: Pattern; channels: Channel[] }) {
  const marks = useMemo(() => {
    const steps = pattern.lengthSteps, rows = channels.filter((c) => pattern.steps[c.id]?.length), out: { x: number; y: number; w: number; h: number }[] = [];
    const notes = channels.flatMap((c) => (pattern.notes[c.id] ?? []).filter((n) => !n.muted)).slice(0, 200);
    const top = notes.length && rows.length ? 50 : 100;
    rows.slice(0, 8).forEach((c, i, all) => { const h = top / all.length; for (const s of pattern.steps[c.id]!) if (s.index < steps) out.push({ x: (s.index / steps) * 100, y: i * h + h * 0.15, w: 70 / steps, h: h * 0.7 }); });
    if (notes.length) {
      const lo = Math.min(...notes.map((n) => n.pitch)), span = Math.max(6, Math.max(...notes.map((n) => n.pitch)) - lo + 1), from = 100 - (rows.length ? 50 : 100), room = 100 - from, loop = steps * TICKS_PER_STEP;
      for (const n of notes) if (n.startTick < loop) out.push({ x: (n.startTick / loop) * 100, y: from + room - ((n.pitch - lo + 1) / span) * room, w: Math.max(1, (Math.min(n.lengthTicks, loop - n.startTick) / loop) * 100 - 0.4), h: room / span });
    }
    return out;
  }, [pattern, channels]);
  return <svg className="lv-preview" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{marks.map((m, i) => <rect key={i} x={m.x} y={m.y} width={m.w} height={m.h} />)}</svg>;
}

/** Which slots play, wait or are about to stop, how far round they are, and the columns' levels: drawn past React, every frame. */
function useLights(root: React.RefObject<HTMLDivElement | null>, columns: LiveColumn[]): void {
  useEffect(() => {
    let raf = 0, metered = 0;
    const draw = (time: number) => {
      raf = requestAnimationFrame(draw);
      const box = root.current;
      if (!box || document.hidden) return;
      const { project } = useStudio.getState(), now = engine.playing ? engine.heardTick : 0;
      const on = new Map<string, { state: string; at: number }>();
      for (const c of engine.launched) {
        if (!c.slot || (c.endTick !== null && c.endTick <= now)) continue;
        const loop = (project.patterns.find((p) => p.id === c.patternId)?.lengthSteps ?? 16) * TICKS_PER_STEP;
        on.set(slotKey({ sceneId: c.slot, columnId: c.trackId }), c.startTick > now ? { state: "queued", at: 0 } : { state: c.endTick === null ? "playing" : "ending", at: ((now - c.startTick) % loop) / loop });
      }
      for (const el of box.querySelectorAll<HTMLElement>("[data-slot]")) {
        const is = on.get(el.dataset.slot!), state = is?.state ?? "";
        if ((el.dataset.state ?? "") !== state) { el.dataset.state = state; el.setAttribute("aria-pressed", String(state === "playing" || state === "ending")); }
        if (is) el.style.setProperty("--p", is.at.toFixed(3));
      }
      if (time - metered < 80) return;
      metered = time;
      for (const el of box.querySelectorAll<HTMLElement>("[data-meter]")) {
        const col = columns.find((c) => c.id === el.dataset.meter), db = col && engine.playing ? engine.channelsDb(col.channelIds) : -Infinity;
        el.style.width = `${clamp(((db + 60) / 66) * 100, 0, 100)}%`;
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [root, columns]);
}

function ColumnFoot({ column, index, channels }: { column: LiveColumn; index: number; channels: Channel[] }) {
  const update = useStudio((s) => s.update);
  const own = channels.filter((c) => column.channelIds.includes(c.id));
  const patch = (fn: (c: Channel) => Partial<Channel>) => update((p) => ({ ...p, channels: p.channels.map((c) => (column.channelIds.includes(c.id) ? { ...c, ...fn(c) } : c)) }));
  // the fader shows the loudest channel, and moves them all by as much
  const volume = own.length ? Math.max(...own.map((c) => c.volumeDb)) : 0;
  const muted = own.length > 0 && own.every((c) => c.muted), soloed = own.length > 0 && own.every((c) => c.soloed);
  return (
    <div className="lv-foot" role="group" aria-label={`${column.name} controls`}>
      <div className="row">
        <button className="btn small lv-stop" aria-label={`Stop ${column.name}`} title={`Stop ${column.name}${COLUMN_KEYS[index] ? ` (⇧${COLUMN_KEYS[index].toUpperCase()})` : ""}`} onClick={() => stopColumns([column.id])}><Icon name="stop" size={12} /></button>
        <button className={`ms-btn m ${muted ? "active" : ""}`} aria-pressed={muted} aria-label={`Mute ${column.name}`} title="Mute" disabled={!own.length} onClick={() => patch(() => ({ muted: !muted }))}>M</button>
        <button className={`ms-btn s ${soloed ? "active" : ""}`} aria-pressed={soloed} aria-label={`Solo ${column.name}`} title="Solo" disabled={!own.length} onClick={() => patch(() => ({ soloed: !soloed }))}>S</button>
      </div>
      <div className="lv-meter" aria-hidden="true"><i data-meter={column.id} /></div>
      <input type="range" min={-60} max={12} step={0.5} value={volume} disabled={!own.length} aria-label={`${column.name} volume`} title={`${volume.toFixed(1)} dB`}
        onChange={(e) => { const by = Number(e.target.value) - volume; patch((c) => ({ volumeDb: clamp(c.volumeDb + by, -60, 12) })); }} />
    </div>
  );
}

interface OpenMenu { anchor: HTMLElement; label: string; items: MenuItem[] }

export function LivePage() {
  const { project, update, select, setTab, toast } = useStudio(pickFields("project", "update", "select", "setTab", "toast"));
  const { rec, mode, cue, canCapture, carry, performing } = useLauncher();
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [sorting, setSorting] = useState(false);
  const [over, setOver] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const live = useMemo(() => gridOf(project), [project]);
  const { columns, scenes } = live;
  useLights(root, columns);
  useEscape(() => useLauncher.setState({ carry: null }), !!carry);
  const loose = project.live ? looseChannels(project, live) : [];
  const cued = scenes.find((s) => s.id === cue)?.id ?? scenes[0]?.id;
  const byColumn = useMemo(() => new Map(columns.map((c) => [c.id, project.channels.filter((x) => c.channelIds.includes(x.id))])), [columns, project.channels]);

  const fill = (from: "patterns" | "song") => {
    const g = columns.length ? live : { ...live, columns: autoColumns(project.channels) };
    const made = (from === "patterns" ? scenesFromPatterns : scenesFromSections)(project, g);
    if (!made.length) return toast(from === "patterns" ? "Your patterns are empty: make a beat first" : "The Song has no patterns on it yet");
    updateGrid(() => ({ ...g, scenes: [...g.scenes, ...made].slice(0, MAX_SCENES) }));
  };
  const addScene = () => {
    if (scenes.length >= MAX_SCENES) return toast(`${MAX_SCENES} scenes is the most a song can have`);
    updateGrid((g) => ({ ...g, scenes: [...g.scenes, { id: newId("scn"), name: `Scene ${g.scenes.length + 1}`, slots: {} }] }));
  };
  const addColumn = () => {
    if (columns.length >= MAX_COLUMNS) return toast(`${MAX_COLUMNS} columns is the most a song can have`);
    updateGrid((g) => ({ ...g, columns: [...g.columns, { id: newId("col"), name: `Part ${g.columns.length + 1}`, color: COLORS[g.columns.length % COLORS.length]!, channelIds: [] }] }));
    setSorting(true);
  };
  const open = (patternId: string, column: LiveColumn, tab?: "channel-rack" | "piano-roll") => {
    const own = byColumn.get(column.id) ?? [], first = own[0];
    select({ patternId, ...(first ? { channelId: first.id } : {}) });
    setTab(tab ?? (first && !first.instrument.type.startsWith("drum") ? "piano-roll" : "channel-rack"));
  };
  const newClip = (at: SlotRef, column: LiveColumn) => {
    const id = newId("pat");
    update((p) => ({ ...p, patterns: [...p.patterns, { id, name: `${column.name} ${p.patterns.filter((x) => x.name.startsWith(column.name)).length + 1}`, color: column.color, lengthSteps: 16, steps: {}, notes: {}, swing: 0 }], live: setSlot(gridOf(p), at, id) }));
    open(id, column);
  };
  const linkPad = (target: LaunchTarget) => { learn(target); void setMidi(true); };

  // ── menus ──
  const show = (anchor: HTMLElement, label: string, items: MenuItem[]) => setMenu({ anchor, label, items });
  /** a menu that opens another one: once this one has closed */
  const then = (fn: () => void) => () => { setTimeout(fn, 0); };
  const patternMenu = (anchor: HTMLElement, at: SlotRef, column: LiveColumn) => {
    const own = project.patterns.filter((x) => hasPart(x, column.channelIds)), rest = project.patterns.filter((x) => !own.includes(x));
    show(anchor, "Choose a pattern", [...own, ...rest].map((x) => ({ label: own.includes(x) ? x.name : `${x.name} (nothing for ${column.name})`, run: () => updateGrid((g) => setSlot(g, at, x.id)) })));
  };
  const followMenu = (anchor: HTMLElement, at: SlotRef) => {
    const set = (f: Follow | null) => updateGrid((g) => ({ ...g, scenes: g.scenes.map((s) => { if (s.id !== at.sceneId) return s; const { [at.columnId]: _was, ...rest } = s.follow ?? {}; return { ...s, follow: f ? { ...rest, [at.columnId]: f } : rest }; }) }));
    show(anchor, "What comes after it", [
      { label: "Nothing: it plays on", run: () => set(null) },
      ...(Object.keys(FOLLOW) as Follow["action"][]).map((action) => ({ label: `Then ${FOLLOW[action]}…`, run: then(() => show(anchor, "After how long", [1, 2, 4, 8, 16].map((bars) => ({ label: `After ${bars} bar${bars === 1 ? "" : "s"}`, run: () => set({ bars, action }) })))) })),
    ]);
  };
  const slotMenu = (anchor: HTMLElement, at: SlotRef, column: LiveColumn, scene: number, place: number) => {
    const pattern = project.patterns.find((x) => x.id === live.scenes.find((s) => s.id === at.sceneId)?.slots[column.id]);
    const pad: MenuItem = { label: "Link to a MIDI pad", run: () => linkPad({ kind: "launch", what: "slot", scene, column: place }) };
    const choose: MenuItem = { label: pattern ? "Another pattern…" : "Choose a pattern…", disabled: !project.patterns.length, run: then(() => patternMenu(anchor, at, column)) };
    const fresh: MenuItem = { label: "New clip here", run: () => newClip(at, column) };
    if (!pattern) return show(anchor, `Empty slot, ${column.name}`, [choose, fresh, pad]);
    show(anchor, pattern.name, [
      { label: "Open in Beat", run: () => open(pattern.id, column, "channel-rack") }, { label: "Open in Melody", run: () => open(pattern.id, column, "piano-roll") },
      choose, { label: "What comes after it…", run: then(() => followMenu(anchor, at)) },
      { label: "Duplicate to a new pattern", run: () => update((p) => {
        const source = p.patterns.find((x) => x.id === pattern.id)!, id = newId("pat"); // a copy to change, so never one that is already there
        const { patternId, project: made } = partPattern({ ...p, patterns: [] }, { ...source, id }, column.channelIds, `${source.name} copy`);
        const copy = made.patterns.find((x) => x.id === patternId) ?? { ...source, id, name: `${source.name} copy` };
        return { ...p, patterns: [...p.patterns, copy], live: setSlot(gridOf(p), at, copy.id) };
      }) },
      { label: "Move to…", run: () => useLauncher.setState({ carry: { from: at, copy: false } }) }, { label: "Copy to…", run: () => useLauncher.setState({ carry: { from: at, copy: true } }) },
      { label: "Rename", run: async () => { const name = await askText("Pattern name", pattern.name); if (name) update((p) => patchPattern(p, pattern.id, { name })); } },
      { label: "Next colour", run: () => update((p) => patchPattern(p, pattern.id, { color: nextColor(pattern.color) })) },
      pad, { label: "Clear the slot", run: () => updateGrid((g) => setSlot(g, at, null)) },
    ]);
  };
  const sceneMenu = (anchor: HTMLElement, scene: LiveScene, i: number) => show(anchor, scene.name, [
    { label: "Rename", run: async () => { const name = await askText("Scene name", scene.name); if (name) patchScene(scene.id, { name }); } },
    { label: "Duplicate", disabled: scenes.length >= MAX_SCENES, run: () => updateGrid((g) => ({ ...g, scenes: [...g.scenes.slice(0, i + 1), { ...scene, id: newId("scn"), name: `${scene.name} 2` }, ...g.scenes.slice(i + 1)] })) },
    ...[-1, 1].map((by) => ({ label: by < 0 ? "Move up" : "Move down", disabled: !scenes[i + by], run: () => updateGrid((g) => { const list = [...g.scenes]; [list[i], list[i + by]] = [list[i + by]!, list[i]!]; return { ...g, scenes: list }; }) })),
    { label: "Link to a MIDI pad", run: () => linkPad({ kind: "launch", what: "scene", scene: i, column: 0 }) },
    { label: "Delete the scene", run: () => updateGrid((g) => ({ ...g, scenes: g.scenes.filter((s) => s.id !== scene.id) })) },
  ]);
  const columnMenu = (anchor: HTMLElement, column: LiveColumn, i: number) => show(anchor, column.name, [
    { label: "Rename", run: async () => { const name = await askText("Column name", column.name); if (name) patchColumn(column.id, { name }); } },
    { label: "Next colour", run: () => patchColumn(column.id, { color: nextColor(column.color) }) },
    { label: "Choose its channels", run: () => setSorting(true) },
    ...[-1, 1].map((by) => ({ label: by < 0 ? "Move left" : "Move right", disabled: !columns[i + by], run: () => updateGrid((g) => { const list = [...g.columns]; [list[i], list[i + by]] = [list[i + by]!, list[i]!]; return { ...g, columns: list }; }) })),
    { label: "Link its stop to a MIDI pad", run: () => linkPad({ kind: "launch", what: "stop", scene: 0, column: i }) },
    { label: "Delete the column", run: () => { stopColumns([column.id]); updateGrid((g) => ({ ...g, columns: g.columns.filter((c) => c.id !== column.id) })); } },
  ]);
  const chipMenu = (anchor: HTMLElement, channel: Channel) => show(anchor, channel.name, [
    ...columns.map((c) => ({ label: `Put in ${c.name}`, disabled: c.channelIds.includes(channel.id), run: () => updateGrid((g) => moveChannel(g, channel.id, c.id)) })),
    { label: "Leave out", run: () => updateGrid((g) => moveChannel(g, channel.id, null)) },
  ]);

  // ── dragging: slots onto slots, channels onto columns ──
  const dragged = (e: React.DragEvent, kind: "slot" | "channel"): string => e.dataTransfer.getData(`application/x-pf-${kind}`);
  const dropSlot = (e: React.DragEvent, to: SlotRef) => {
    setOver("");
    const [sceneId, columnId] = dragged(e, "slot").split("|");
    if (!sceneId || !columnId) return;
    e.preventDefault();
    const copy = e.altKey || e.ctrlKey;
    updateGrid((g) => placeSlot(g, { sceneId, columnId }, to, copy));
  };
  const tap = (el: HTMLElement, at: SlotRef, column: LiveColumn, full: boolean, i: number, place: number) => {
    if (carry) { useLauncher.setState({ carry: null }); updateGrid((g) => placeSlot(g, carry.from, at, carry.copy)); return; }
    if (full) launchSlot(at); else slotMenu(el, at, column, i, place);
  };
  /** arrows walk from slot to slot; the letters and numbers work wherever the focus is */
  const walk = (e: React.KeyboardEvent) => {
    const el = e.target as HTMLElement, at = el.dataset?.slot;
    if (!at || !/^Arrow/.test(e.key)) return;
    const [sceneId, columnId] = at.split("|"), row = scenes.findIndex((s) => s.id === sceneId), col = columns.findIndex((c) => c.id === columnId);
    const to = { s: scenes[row + (e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0)], c: columns[col + (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0)] };
    e.preventDefault(); e.stopPropagation();
    if (to.s && to.c) root.current?.querySelector<HTMLElement>(`[data-slot="${CSS.escape(slotKey({ sceneId: to.s.id, columnId: to.c.id }))}"]`)?.focus();
  };

  const chip = (c: Channel) => (
    <button key={c.id} className="chip lv-chip" draggable={finePointer} title="Drag it to a column, or click to choose one" onClick={(e) => chipMenu(e.currentTarget, c)}
      onDragStart={(e) => e.dataTransfer.setData("application/x-pf-channel", c.id)}><i style={{ background: c.color }} /><span>{c.name}</span></button>
  );
  const bar = ticksPerBar(project.timeSignature);

  return (
    <PageFrame title="Live" icon="live" sub="Start patterns by hand" tip={<>Tap a slot to start it on the next bar; another slot in the same column takes its place. The <b>▶</b> at the left starts a whole row. Hold or right-click a slot for more. Press <b>Record into Song</b> and what you play becomes your arrangement.</>}>
      <div className="lv-page">
        <div className="lv-bar">
          <label className="row small dim">Starts on <select className="sel" aria-label="When started slots come in" value={live.quantize} onChange={(e) => updateGrid((g) => ({ ...g, quantize: e.target.value as typeof g.quantize }))}>{QUANTIZE.map((q) => <option key={q.id} value={q.id}>{q.label}</option>)}</select></label>
          <button className="btn small" onClick={() => stopColumns()} title="Stop every column (0). Space stops the clock too"><Icon name="stop" size={12} /> Stop all</button>
          <span className="lv-rec">
            <button className={`btn small ${rec !== "off" ? "danger on" : ""}`} aria-pressed={rec !== "off"} onClick={toggleTake} title="Everything you start and stop is written on the Song page, on the beat">
              <Icon name="record" size={13} /> {rec === "off" ? "Record into Song" : rec === "armed" ? "Ready: start a slot" : "Recording: press to finish"}</button>
            <select className="sel" aria-label="Where the recording goes" value={mode} onChange={(e) => useLauncher.setState({ mode: e.target.value as WriteMode })}>
              <option value="after">After the song</option><option value="replace">Instead of its patterns</option><option value="over">On top, where I played it</option>
            </select>
          </span>
          <button className="btn small" disabled={!canCapture || rec !== "off"} onClick={() => captureLive()} title="Write the last 8 bars you played into the Song, though you weren't recording">Capture 8 bars</button>
          <TouchFxButton />
          <div className="spacer" />
          {scenes.length > 0 && <button className="btn small" onClick={(e) => show(e.currentTarget, "Add scenes", [{ label: "Empty scene", run: addScene }, { label: "Fill from my patterns", run: () => fill("patterns") }, { label: "Fill from my song's sections", disabled: !project.clips.length, run: () => fill("song") }])}><Icon name="plus" size={13} /> Scenes</button>}
          {scenes.length > 0 && <button className={`btn small ${sorting ? "primary" : ""}`} aria-pressed={sorting} onClick={() => setSorting(!sorting)}>Columns</button>}
        </div>
        {carry && <div className="lv-note" role="status">{carry.copy ? "Copying" : "Moving"} a slot: tap where it should go. <button className="btn small" onClick={() => useLauncher.setState({ carry: null })}>Cancel</button></div>}
        {loose.length > 0 && scenes.length > 0 && (
          <div className="lv-note" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { const id = dragged(e, "channel"); if (id) updateGrid((g) => moveChannel(g, id, null)); }}>
            <span>In no column, so not heard here:</span> {loose.map(chip)} <button className="btn small" onClick={() => updateGrid((g, p) => sortIn(p, g))}>Sort them in</button>
          </div>
        )}
        {!scenes.length ? (
          <div className="empty lv-empty">
            <h3>Jam your song into being</h3>
            <p className="dim">Each pattern becomes a slot. Start and stop them while the beat runs, then record what you played into the Song.</p>
            <div className="row">
              <button className="btn primary" onClick={() => fill("patterns")}>Fill from my patterns</button>
              <button className="btn" disabled={!project.clips.length} onClick={() => fill("song")}>Fill from my song's sections</button>
              <button className="btn ghost" onClick={addScene}>Start empty</button>
            </div>
          </div>
        ) : (
          <div className="lv-scroll" ref={root} onKeyDown={walk}>
            <div className={`lv-grid ${performing ? "on" : ""}`} style={{ "--cols": columns.length } as React.CSSProperties}>
              <div className="lv-corner" />
              {columns.map((c, i) => (
                <div key={c.id} className={`lv-head ${over === c.id ? "over" : ""}`} style={{ "--c": c.color } as React.CSSProperties}
                  onDragOver={(e) => { if (e.dataTransfer.types.includes("application/x-pf-channel")) { e.preventDefault(); setOver(c.id); } }} onDragLeave={() => setOver("")}
                  onDrop={(e) => { setOver(""); const id = dragged(e, "channel"); if (id) { e.preventDefault(); updateGrid((g) => moveChannel(g, id, c.id)); } }}>
                  <button className="lv-name" title={`${c.name}: rename, colour, channels`} onClick={(e) => columnMenu(e.currentTarget, c, i)} onContextMenu={(e) => { e.preventDefault(); columnMenu(e.currentTarget, c, i); }}>
                    <span>{c.name}</span>{COLUMN_KEYS[i] && <kbd>{COLUMN_KEYS[i].toUpperCase()}</kbd>}</button>
                  {sorting && <div className="lv-chips">{byColumn.get(c.id)!.map(chip)}{!c.channelIds.length && <span className="small faint">Drag channels here</span>}</div>}
                </div>
              ))}
              <div className="lv-head"><button className="btn small ghost" onClick={addColumn} aria-label="Add a column" title="Add a column"><Icon name="plus" size={14} /></button></div>

              {scenes.map((s, i) => (
                <div key={s.id} className="lv-row" role="group" aria-label={s.name}>
                  <div className={`lv-scene ${s.id === cued ? "cued" : ""}`}>
                    <button className="lv-go" aria-label={`Start scene ${s.name}`} title={`Start the whole row${i < 9 ? ` (${i + 1})` : ""}`} onClick={() => launchScene(s.id)} onContextMenu={(e) => { e.preventDefault(); sceneMenu(e.currentTarget, s, i); }}><Icon name="play" size={14} />{i < 9 && <kbd>{i + 1}</kbd>}</button>
                    <button className="lv-scene-name" title={`${s.name}: rename, duplicate, move`} onClick={(e) => sceneMenu(e.currentTarget, s, i)} onContextMenu={(e) => { e.preventDefault(); sceneMenu(e.currentTarget, s, i); }}>{s.name}</button>
                  </div>
                  {columns.map((c, place) => {
                    const at = { sceneId: s.id, columnId: c.id }, key = slotKey(at), pattern = project.patterns.find((x) => x.id === s.slots[c.id]), rule = s.follow?.[c.id];
                    const label = pattern ? `${pattern.name}, ${c.name}, ${s.name}` : `Empty slot, ${c.name}, ${s.name}`;
                    return (
                      <button key={c.id} className={`lv-slot ${pattern ? "full" : ""} ${over === key ? "over" : ""} ${carry && slotKey(carry.from) === key ? "carried" : ""}`} data-slot={key} aria-label={label} aria-pressed={false}
                        title={pattern ? `${pattern.name}${rule ? `. After ${rule.bars} bar${rule.bars === 1 ? "" : "s"}: ${FOLLOW[rule.action]}` : ""}` : "Empty: click to put a pattern here"}
                        style={{ "--c": pattern?.color ?? c.color } as React.CSSProperties} draggable={finePointer && !!pattern}
                        onClick={(e) => tap(e.currentTarget, at, c, !!pattern, i, place)} onContextMenu={(e) => { e.preventDefault(); slotMenu(e.currentTarget, at, c, i, place); }}
                        onDragStart={(e) => { e.dataTransfer.setData("application/x-pf-slot", key); e.dataTransfer.effectAllowed = "copyMove"; }}
                        onDragOver={(e) => { if (e.dataTransfer.types.includes("application/x-pf-slot")) { e.preventDefault(); setOver(key); } }} onDragLeave={() => setOver("")} onDrop={(e) => dropSlot(e, at)}>
                        {pattern ? <>
                          <Preview pattern={pattern} channels={byColumn.get(c.id)!} />
                          <span className="lv-label">{pattern.name}</span>
                          <span className="lv-len">{+((pattern.lengthSteps * TICKS_PER_STEP) / bar).toFixed(2)} bar{pattern.lengthSteps * TICKS_PER_STEP === bar ? "" : "s"}{rule ? ` · ${rule.bars} then ${rule.action}` : ""}</span>
                          <i className="lv-round" aria-hidden="true" />
                        </> : <Icon name="plus" size={13} />}
                      </button>
                    );
                  })}
                  <span />
                </div>
              ))}
              <div className="lv-corner foot"><button className="btn small ghost" onClick={addScene}><Icon name="plus" size={13} /> Scene</button></div>
              {columns.map((c, i) => <ColumnFoot key={c.id} column={c} index={i} channels={project.channels} />)}
              <span className="lv-foot" />
            </div>
          </div>
        )}
      </div>
      {menu && <Menu key={menu.label} anchor={menu.anchor} label={menu.label} items={menu.items} onClose={() => setMenu(null)} />}
    </PageFrame>
  );
}
