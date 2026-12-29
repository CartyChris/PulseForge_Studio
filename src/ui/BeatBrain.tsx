/**
 * Beat Brain UI — heuristic generators (no AI, no network): a whole drum beat for the Beat page and
 * a melody or bassline for the piano roll. Generation runs in the Rust/WASM core (TypeScript mirror
 * as fallback), sampling many candidates and keeping the best-scoring one.
 */
import { useEffect, useState } from "react";
import { useStudio } from "../state/store";
import { Portal, clampToWindow } from "./shell/Portal";
import { Icon } from "./shell/Icons";
import { writeDrumRows } from "./GrooveLibrary";
import { newId, type Step } from "../../shared/project";
import { NOTE_NAMES, SCALES, TICKS_PER_STEP } from "../../shared/time";
import { BRAIN_STYLES, ROLES, ROLE_NAMES, brainBackend, generateBeat, generateMelody, loadBeatBrain, scaleMask, type BrainStyle } from "../engine/beat-brain";
import { useEscape } from "./shell/escape";

const STYLE_LABEL: Record<BrainStyle, string> = { trap: "Trap", "boom-bap": "Boom bap", house: "House", drill: "Drill", lofi: "Lo-fi", dnb: "Drum & bass", afrobeats: "Afrobeats", techno: "Techno" };
const STYLE_KIT: Record<BrainStyle, string> = { trap: "trap-808", "boom-bap": "boom-bap", house: "house", drill: "drill-uk", lofi: "lofi-dust", dnb: "dnb", afrobeats: "afrobeats", techno: "techno" };
const STYLE_SWING: Record<BrainStyle, number> = { trap: 0, "boom-bap": 0.18, house: 0.06, drill: 0, lofi: 0.22, dnb: 0, afrobeats: 0.1, techno: 0 };

const newSeed = () => (crypto.getRandomValues(new Uint32Array(1))[0]! >>> 0) || 1;

function readPref<T>(key: string, fallback: T): T {
  try { const v = localStorage.getItem(key); return v === null ? fallback : (JSON.parse(v) as T); } catch { return fallback; }
}
function writePref(key: string, v: unknown) { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} }

/** Generate a whole beat into the current pattern. Returns a toast message. */
export function generateBeatIntoPattern(style: BrainStyle, density: number, complexity: number, seed = newSeed(), useKit = false): string {
  const s = useStudio.getState();
  const pattern = s.project.patterns.find((p) => p.id === s.selection.patternId) ?? s.project.patterns[0];
  if (!pattern) return "Create a pattern first";
  const steps = Math.min(64, Math.max(16, Math.floor(pattern.lengthSteps / 16) * 16));
  const styleIdx = BRAIN_STYLES.indexOf(style);
  const t0 = performance.now();
  const grid = generateBeat(styleIdx, steps, seed, density, complexity, 160);
  const ms = performance.now() - t0;
  const rows: Record<string, Step[]> = {};
  for (let r = 0; r < ROLES; r++) {
    const hits: Step[] = [];
    for (let i = 0; i < steps; i++) { const v = grid[r * steps + i]!; if (v > 0) hits.push({ index: i, velocity: Math.round((v / 127) * 100) / 100, probability: 1, micro: 0 }); }
    if (hits.length) rows[ROLE_NAMES[r]!] = hits;
  }
  writeDrumRows(rows, Math.max(pattern.lengthSteps, steps), { kitId: STYLE_KIT[style], useKit, swing: STYLE_SWING[style], clearOthers: true });
  return `${STYLE_LABEL[style]} beat #${seed.toString(36)} — best of 160 takes in ${ms.toFixed(1)} ms (${brainBackend() === "wasm" ? "Rust/WASM" : "TypeScript"}) · undo with ⌘Z`;
}

/** Generate a melody (mode 0) or bassline (mode 1) for a channel in the current pattern. */
export function generateNotesInto(channelId: string, patternId: string, mode: 0 | 1, density: number, seed = newSeed()): string {
  const s = useStudio.getState();
  const pattern = s.project.patterns.find((p) => p.id === patternId);
  if (!pattern) return "No pattern selected";
  const root = Math.max(0, NOTE_NAMES.indexOf(s.project.key as (typeof NOTE_NAMES)[number]));
  const scale = SCALES[s.project.scale] ?? SCALES.minor!;
  const steps = Math.min(64, Math.max(16, Math.floor(pattern.lengthSteps / 16) * 16));
  const notes = generateMelody(mode, scaleMask(scale), root, mode === 1 ? 36 : 60, steps, seed, density, 160);
  s.update((p) => ({
    ...p,
    patterns: p.patterns.map((x) => (x.id !== pattern.id ? x : {
      ...x,
      notes: { ...x.notes, [channelId]: notes.map((n) => ({ id: newId("n"), pitch: n.midi, startTick: n.step * TICKS_PER_STEP, lengthTicks: Math.max(6, n.len * TICKS_PER_STEP - (mode === 0 ? 3 : 1)), velocity: Math.round((n.vel / 127) * 100) / 100, pan: 0, probability: 1 })) },
    })),
  }));
  return `${mode === 1 ? "Bassline" : "Melody"} #${seed.toString(36)} in ${s.project.key} ${s.project.scale}: ${notes.length} notes, best of 160 (${brainBackend() === "wasm" ? "Rust/WASM" : "TypeScript"}) · undo with ⌘Z`;
}

/** Beat page button + popover. */
export function BeatBrainButton() {
  const toast = useStudio((s) => s.toast);
  const [open, setOpen] = useState<DOMRect | null>(null);
  const [style, setStyle] = useState<BrainStyle>(() => readPref("pf_brain_style", "trap"));
  const [density, setDensity] = useState(() => readPref("pf_brain_density", 50));
  const [complexity, setComplexity] = useState(() => readPref("pf_brain_complexity", 50));
  const [useKit, setUseKit] = useState(false);
  const [backend, setBackend] = useState(brainBackend());
  useEffect(() => { void loadBeatBrain().then(() => setBackend(brainBackend())); }, []);
  const go = () => {
    writePref("pf_brain_style", style); writePref("pf_brain_density", density); writePref("pf_brain_complexity", complexity);
    toast(generateBeatIntoPattern(style, density, complexity, newSeed(), useKit), "success");
  };
  useEscape(() => setOpen(null), !!open);
  const pos = open ? clampToWindow(open.left, open.bottom + 6, 320, 360) : null;
  return (
    <>
      <button className="btn small" onClick={(e) => setOpen(open ? null : e.currentTarget.getBoundingClientRect())} aria-expanded={!!open}
        title="Beat Brain: generate a whole new beat from style rules + randomness, picking the best of 160 takes (no AI needed)">
        <Icon name="dice" size={14} /> Beat Brain
      </button>
      {open && pos && (
        <Portal>
          <div className="brain-scrim" onMouseDown={() => setOpen(null)} />
          <div className="brain-pop" style={{ left: pos.left, top: pos.top, width: 320 }} role="dialog" aria-label="Beat Brain">
            <div className="row"><b><Icon name="dice" size={14} /> Beat Brain</b><div className="spacer" /><span className="pill" title="Where the generator runs">{backend === "wasm" ? "Rust · WASM" : "TypeScript"}</span></div>
            <p className="small dim" style={{ margin: "6px 0 8px" }}>Rolls 160 beats from the style's rules and keeps the one with the best groove. Every roll is different; ⌘Z undoes.</p>
            <div className="chip-row">
              {BRAIN_STYLES.map((s) => <button key={s} className={`chip ${s === style ? "on" : ""}`} aria-pressed={s === style} onClick={() => setStyle(s)}>{STYLE_LABEL[s]}</button>)}
            </div>
            <label className="field small">Density <span className="faint">{density < 34 ? "sparse" : density < 67 ? "medium" : "busy"}</span>
              <input type="range" min={0} max={100} value={density} onChange={(e) => setDensity(Number(e.target.value))} /></label>
            <label className="field small">Complexity <span className="faint">{complexity < 34 ? "steady" : complexity < 67 ? "lively" : "wild"}</span>
              <input type="range" min={0} max={100} value={complexity} onChange={(e) => setComplexity(Number(e.target.value))} /></label>
            <label className="row small" title="Swap your drum sounds to the kit this style is built around"><input type="checkbox" checked={useKit} onChange={(e) => setUseKit(e.target.checked)} />Use the {STYLE_LABEL[style]} kit</label>
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn primary" onClick={go}><Icon name="dice" size={14} /> Roll a beat</button>
              <button className="btn" onClick={() => setOpen(null)}>Done</button>
            </div>
          </div>
        </Portal>
      )}
    </>
  );
}

/** Piano-roll buttons: melody + bassline for the open channel. */
export function NoteBrainButtons({ channelId, patternId }: { channelId: string; patternId: string }) {
  const toast = useStudio((s) => s.toast);
  useEffect(() => { void loadBeatBrain(); }, []);
  const dens = readPref("pf_brain_density", 50);
  return (
    <>
      <button className="btn small" title="Generate a melody in your key: a motif, its answer and a cadence — best of 160 takes (replaces this part's notes; ⌘Z undoes)"
        onClick={() => toast(generateNotesInto(channelId, patternId, 0, dens), "success")}><Icon name="dice" size={13} /> Melody</button>
      <button className="btn small" title="Generate a bassline in your key that leans on the root — best of 160 takes (replaces this part's notes; ⌘Z undoes)"
        onClick={() => toast(generateNotesInto(channelId, patternId, 1, dens), "success")}><Icon name="dice" size={13} /> Bassline</button>
    </>
  );
}
