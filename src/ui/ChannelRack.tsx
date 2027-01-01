/** Channel Rack: FL-style step sequencer. The toolbar and the page live here; rows, step editing,
 * the graph lane and every way of drawing steps are in ./beat. */
import { useChatDraft } from "../ai/chat-draft";
import { continuePattern } from "../../shared/continue-pattern";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { FeelPanel } from "./FeelPanel";
import { useStudio, pickFields, usePlayhead } from "../state/store";
import type { Step } from "../../shared/project";
import { newId } from "../../shared/project";
import { TICKS_PER_STEP } from "../../shared/time";
import { stepsPerBar, stepsPerBeat, trackLength } from "../../shared/stepplay";
import { hatsUnlinked } from "../../shared/choke";
import { ShowAt, MoreTools, AiOnly } from "./shell/Level";
import { keyIsTaken } from "../keys";
import { copySel, cutHats, deleteSel, nudgeSel, pasteAt, patchPattern, selectedSteps, writeKitFill } from "./beat/actions";
import { rackKey, stroke } from "./beat/grid-input";
import { renderCount, selRows, selSpan, useRack } from "./beat/rack-store";
import { StepRow } from "./beat/StepRow";
import { StepLane } from "./beat/StepLane";
import { StepEditor } from "./beat/StepEditor";
import { ChannelMenu } from "./beat/ChannelMenu";
import { AddChannel } from "./beat/AddChannel";
import { MiniMap, showColumn, visibleColumns } from "./beat/MiniMap";
import { askText } from "./shell/Ask";
import { NumBox } from "./shell/NumBox";

const NO_STEPS: Step[] = [];

// groove clipboard: velocity/micro/swing feel copied from one channel, applied to others
let grooveClipboard: { velocity: number; micro: number; index: number }[] | null = null;

/** Light up the playing column, and turn the page for it. Straight to the DOM: a redraw of every row 8 times a second is what this avoids. */
function useStepLight(rack: RefObject<HTMLDivElement | null>, lengthSteps: number) {
  useEffect(() => {
    let last = -1;
    const light = (step: number, on: boolean) => { for (const el of rack.current?.querySelectorAll(`.step[data-i="${step}"]`) ?? []) el.classList.toggle("playing", on); };
    const show = (s: { ticks: number; playing: boolean }) => {
      const step = s.playing && lengthSteps ? Math.floor((s.ticks % (lengthSteps * TICKS_PER_STEP)) / TICKS_PER_STEP) : -1;
      if (step === last) return;
      if (last >= 0) light(last, false);
      last = step;
      if (step < 0) return;
      light(step, true);
      const v = lengthSteps > 32 && useRack.getState().follow && !stroke.on && rack.current ? visibleColumns(rack.current) : null;
      if (v && (step < v.first - 0.5 || step + 1 > v.first + v.count + 0.5)) showColumn(rack.current!, step);
    };
    const stop = usePlayhead.subscribe(show);
    return () => { stop(); if (last >= 0) light(last, false); };
  }, [rack, lengthSteps]);
}

export function ChannelRack() {
  const { project, selection, select, update, dispatch, toast, setTab, level } = useStudio(pickFields("project", "selection", "select", "update", "dispatch", "toast", "setTab", "level"));
  const { sel, tool, graph: graphPref, focus, drop, clip, set: setRack, setGraph } = useRack();
  const [addOpen, setAddOpen] = useState(false);
  const [feelOpen, setFeelOpen] = useState(false);
  const [menu, setMenu] = useState<{ id: string; at: DOMRect } | null>(null);
  const rackRef = useRef<HTMLDivElement>(null);
  const openMenu = useCallback((id: string, at: DOMRect) => setMenu({ id, at }), []);
  const graph = graphPref ?? level !== "beginner";
  const pattern = project.patterns.find((p) => p.id === selection.patternId) ?? project.patterns[0];

  useStepLight(rackRef, pattern?.lengthSteps ?? 0);
  useEffect(() => {
    const api = (window as unknown as { __pulseforge?: Record<string, unknown> }).__pulseforge;
    if (api) api.rackRenders = renderCount;
    const onKey = (e: KeyboardEvent) => {
      if (!keyIsTaken(document.activeElement as HTMLElement | null, e.key) && rackKey(e)) { e.preventDefault(); e.stopPropagation(); }
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); useRack.getState().set({ sel: null, editor: null, drop: null, tool: "draw" }); };
  }, []);

  if (!pattern) {
    return (
      <div className="rack">
        <p className="dim">No pattern yet.</p>
        <button className="btn primary" onClick={() => {
          dispatch({ type: "createPattern", name: "Pattern 1", lengthSteps: 16 });
        }}>Create Pattern</button>
      </div>
    );
  }

  const beat = stepsPerBeat(project.timeSignature), bar = stepsPerBar(project.timeSignature);
  const chosen = sel?.patternId === pattern.id ? sel : null;
  const chosenRows = new Set(chosen ? selRows(chosen, project.channels) : []);
  const tabRow = focus && focus.i < pattern.lengthSteps && project.channels.some((c) => c.id === focus.ch) ? focus.ch : project.channels[0]?.id;
  const tabStep = focus?.ch === tabRow ? focus!.i : 0;
  const current = project.channels.find((c) => c.id === selection.channelId);
  const menuFor = menu && project.channels.find((c) => c.id === menu.id);
  const count = chosen ? selectedSteps(chosen).length : 0;

  return (
    <div className={`rack tool-${tool}`} ref={rackRef}>
      <div className="rack-toolbar">
        <select className="sel" value={pattern.id} aria-label="Pattern"
          onChange={(e) => select({ patternId: e.target.value })}>
          {project.patterns.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button className="btn small" title="New pattern" onClick={() => {
          dispatch({ type: "createPattern", name: `Pattern ${project.patterns.length + 1}`, lengthSteps: 16 });
          const latest = useStudio.getState().project.patterns.at(-1);
          if (latest) select({ patternId: latest.id });
        }}>+ New</button>
        <button className="btn small" title="Give this pattern a name" onClick={async () => {
          const name = await askText("Pattern name", pattern.name);
          if (name) patchPattern(pattern.id, (p) => ({ ...p, name }));
        }}>Rename</button>
        <button className="btn small" title="Continue: write the next pattern as an answer to this one (same groove, hats and fill varied, melody answered in key). Undo with ⌘Z." onClick={() => {
          const next = continuePattern(pattern, project.channels, Date.now(), TICKS_PER_STEP);
          update((p) => {
            const at = p.patterns.findIndex((x) => x.id === pattern.id);
            const list = [...p.patterns];
            list.splice(at + 1, 0, next);
            return { ...p, patterns: list };
          });
          select({ patternId: next.id });
          toast(`“${next.name}” written. Press again for another take.`, "success");
        }}>Continue ▸</button>
        <ShowAt min="intermediate">
        <button className="btn small" title="Clone pattern with contents" onClick={() => {
          const clone = { ...pattern, id: newId("pat"), name: `${pattern.name} clone`, steps: { ...pattern.steps }, notes: { ...pattern.notes } };
          update((p) => ({ ...p, patterns: [...p.patterns, clone] }));
          select({ patternId: clone.id });
        }}>Clone</button>
        <label className="row small dim">Length
          <NumBox min={1} max={256} value={pattern.lengthSteps} label="Pattern length in steps" onChange={(v) => patchPattern(pattern.id, (p) => ({ ...p, lengthSteps: Math.round(v) }))} /> steps
        </label>
        </ShowAt>
        <label className="row small dim" title="Swing delays every off-16th">Swing
          <input type="range" min={0} max={1} step={0.01} value={pattern.swing}
            onChange={(e) => patchPattern(pattern.id, (p) => ({ ...p, swing: Number(e.target.value) }))} />
          <span className="mono small">{Math.round(pattern.swing * 100)}%</span>
        </label>
        <button className="btn small" title="Feel templates: swing, push, drag and accents you can save from one channel and lay over another" onClick={() => setFeelOpen(true)}>Feel…</button>
        <div className="seg rack-tool" role="radiogroup" aria-label="What dragging on the grid does">
          <button role="radio" aria-checked={tool === "draw"} className={tool === "draw" ? "on" : ""} title="Click or drag to paint steps, right-drag to erase, Alt-drag to copy a row. Shift-drag selects." onClick={() => setRack({ tool: "draw", sel: null })}>Draw</button>
          <button role="radio" aria-checked={tool === "select"} className={tool === "select" ? "on" : ""} title="Drag across steps to select them, then edit, copy or move them together" onClick={() => setRack({ tool: "select" })}>Select</button>
        </div>
        <button className={`btn small ${graph ? "on" : ""}`} aria-pressed={graph} title="Show the graph: draw velocity, chance, timing, pitch, pan and rolls" onClick={() => setGraph(!graph)}>Graph</button>
        <button className="btn small" title="Write a drum fill on the last beat: snare build, toms, hats out of the way" onClick={writeKitFill}>Fill</button>
        {hatsUnlinked(project.channels) && <button className="btn small" title="The open hat stops when a closed one plays, like a real hi-hat. Changes how this song sounds; ⌘Z undoes." onClick={cutHats}>Hats cut each other</button>}
        <MoreTools>
        <button className="btn small" title="Copy the selected channel's groove (velocities + micro-timing)"
          disabled={!selection.channelId}
          onClick={() => {
            grooveClipboard = (pattern.steps[selection.channelId!] ?? []).map(({ index, velocity, micro }) => ({ index, velocity, micro }));
            toast(`Groove copied (${grooveClipboard.length} steps)`);
          }}>Copy Groove</button>
        <button className="btn small" title="Apply the copied groove feel to the selected channel's existing steps"
          disabled={!selection.channelId}
          onClick={() => {
            if (!grooveClipboard?.length) return toast("Copy a groove first", "error");
            const gv = new Map(grooveClipboard.map((g) => [g.index, g]));
            const steps = (pattern.steps[selection.channelId!] ?? []).map((s) => {
              const g = gv.get(s.index);
              return g ? { ...s, velocity: g.velocity, micro: g.micro } : s;
            });
            dispatch({ type: "setSteps", patternId: pattern.id, channelId: selection.channelId!, steps });
            toast("Groove applied", "success");
          }}>Paste Groove</button>
        <AiOnly><button className="btn small" title="Ask the AI Assistant to continue/extend this pattern"
          onClick={() => {
            const desc = project.channels
              .map((ch) => {
                const on = (pattern.steps[ch.id] ?? []).map((s) => s.index + 1).join(",");
                return on ? `${ch.name}: steps ${on}` : null;
              })
              .filter(Boolean)
              .join("; ");
            setTab("ai-assistant");
            useChatDraft.setState({ mode: "edit", text: `Continue this ${pattern.lengthSteps}-step drum pattern with a complementary variation as a new pattern. Current pattern "${pattern.name}" (${project.bpm} BPM): ${desc || "empty"}` });
          }}>AI ▸ Continue</button></AiOnly>
        </MoreTools>
        <div className="spacer" />
        <button className="btn small primary" onClick={() => setAddOpen(true)}>+ Add Channel</button>
      </div>

      {pattern.lengthSteps > 32 && project.channels.length > 0 && <MiniMap pattern={pattern} channels={project.channels} bar={bar} rack={rackRef} />}

      {!project.channels.length && (
        <p className="dim">No channels yet — add a drum kit or instrument to start building a beat.</p>
      )}

      <div id="rack-grid" role="grid" aria-label={`Steps of ${pattern.name}`} aria-multiselectable="true">
        {project.channels.map((ch) => (
          <StepRow key={ch.id} ch={ch} steps={pattern.steps[ch.id] ?? NO_STEPS} noteCount={(pattern.notes[ch.id] ?? []).length}
            length={pattern.lengthSteps} own={trackLength(pattern, ch.id)} beat={beat} bar={bar}
            sel={chosen && chosenRows.has(ch.id) ? selSpan(chosen).join("-") : ""} tab={ch.id === tabRow ? tabStep : -1}
            selected={selection.channelId === ch.id} drop={drop && drop.to === ch.id && drop.from !== ch.id ? (drop.copy ? "copy" : "move") : ""} onMenu={openMenu} />
        ))}
      </div>

      {(chosen || (graph && current)) && (
        <div className="rack-foot">
          {chosen && (
            <div className="sel-bar" role="toolbar" aria-label="Selected steps">
              <span className="small">{count} hit{count === 1 ? "" : "s"} selected</span>
              <button className="btn small primary" disabled={!count} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setRack({ editor: { sel: chosen, x: r.left, y: r.top - 380, back: e.currentTarget } }); }}>Edit…</button>
              <button className="btn small" aria-label="Move selection earlier" title="Move one step earlier (Alt ←)" onClick={() => nudgeSel(chosen, -1)}>←</button>
              <button className="btn small" aria-label="Move selection later" title="Move one step later (Alt →)" onClick={() => nudgeSel(chosen, 1)}>→</button>
              <button className="btn small" title="⌘C" onClick={() => copySel(chosen)}>Copy</button>
              <button className="btn small" title="Paste from the start of the selection (⌘V)" disabled={!clip} onClick={() => pasteAt(selRows(chosen, project.channels)[0]!, selSpan(chosen)[0])}>Paste</button>
              <button className="btn small" title="Delete" disabled={!count} onClick={() => deleteSel(chosen)}>Delete</button>
              <button className="btn small" aria-label="Clear the selection" title="Esc" onClick={() => setRack({ sel: null })}>✕</button>
            </div>
          )}
          {graph && current && <StepLane ch={current} steps={pattern.steps[current.id] ?? NO_STEPS} own={trackLength(pattern, current.id)} length={pattern.lengthSteps} />}
        </div>
      )}

      <StepEditor />
      {menu && menuFor && <ChannelMenu ch={menuFor} at={menu.at} own={trackLength(pattern, menuFor.id)} length={pattern.lengthSteps} patternId={pattern.id} onClose={() => setMenu(null)} />}
      {feelOpen && <FeelPanel onClose={() => setFeelOpen(false)} />}
      {addOpen && <AddChannel onClose={() => setAddOpen(false)} />}
    </div>
  );
}
