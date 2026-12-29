/**
 * Forge's front panel. Beginners get sounds, the wave to drag and four macros; Intermediate adds oscillators, filter
 * and envelopes; Expert shows everything. "All controls" opens the rest at any level.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Channel } from "../../../shared/project";
import { engine } from "../../engine/engine";
import { forgeAvailable, FORGE_ID, type ForgeInstance, type ForgeNow } from "../../engine/forge";
import { levelledGain, useForgeCore } from "../../engine/forge/core";
import { completeForgeParams, DEST_NAMES, FILTER_NAMES, forgeParam, LFO_SHAPES, MATRIX_SLOTS, MODE_NAMES, NOISE_NAMES, ROUTE_NAMES, SOURCE_NAMES, SUB_SHAPES, SYNC_NAMES, TABLE_NAMES, WARP_NAMES } from "../../engine/forge/params";
import { FORGE_PRESETS, forgePresetNote, MACRO_NAMES } from "../../engine/forge/presets";
import { surprise } from "../../engine/forge/surprise";
import { useStudio } from "../../state/store";
import { atLeast, useLevel } from "../shell/Level";
import { Icon } from "../shell/Icons";
import { Knob } from "./Knob";
import { EnvView, FilterView, LfoView, WaveView } from "./views";

type P = Record<string, number>;
/** which modulation destination a knob is */
const DEST_OF: Record<string, number> = { aPos: 1, bPos: 2, aFine: 4, bFine: 5, aLevel: 6, bLevel: 7, subLevel: 8, noiseLevel: 9, aDet: 10, bDet: 11, aWarpAmt: 12, bWarpAmt: 13, f1Cut: 14, f1Res: 15, f2Cut: 16, f2Res: 17, gain: 19, l1Rate: 20, l2Rate: 21, l3Rate: 22, drive: 23, chMix: 24, dMix: 25, rMix: 26, f1Drive: 27 };
const CATEGORIES = [...new Set(FORGE_PRESETS.map((p) => p.category))];

/** Turn a channel into Forge, starting from a sound of the same kind. */
export function openInForge(channel: Channel, category: string | undefined): void {
  const preset = FORGE_PRESETS.find((p) => p.category === category) ?? FORGE_PRESETS.find((p) => p.id === "forge-keys-velvet")!;
  useStudio.getState().update((p) => ({ ...p, channels: p.channels.map((c) => (c.id === channel.id ? { ...c, instrument: { type: "synth", synthId: FORGE_ID, presetId: preset.id, params: completeForgeParams(preset.params) } } : c)) }));
}

export function ForgePanel({ channel, params, presetId }: { channel: Channel; params: P; presetId: string }) {
  const update = useStudio((s) => s.update), toast = useStudio((s) => s.toast), level = useLevel(), core = useForgeCore();
  const p = completeForgeParams(params), current = useRef(p);
  current.current = p;
  const preset = FORGE_PRESETS.find((x) => x.id === presetId);
  const [category, setCategory] = useState(preset?.category ?? "Bass");
  const [wave, setWave] = useState<"a" | "b">("a");
  const [all, setAll] = useState(false);
  const [env, setEnv] = useState<1 | 2 | 3>(1);
  const [lfo, setLfo] = useState<1 | 2 | 3>(1);
  const [filterNo, setFilterNo] = useState<1 | 2>(1);
  /** modulation source picked up (tapped or being dragged) */
  const [armed, setArmed] = useState<number | null>(null);
  const [ghost, setGhost] = useState<{ x: number; y: number } | null>(null);
  const mid = all || atLeast(level, "intermediate"), full = all || atLeast(level, "expert");
  useEffect(() => { if (preset) setCategory(preset.category); }, [preset]);

  const live = useRef<ForgeNow | null>(null);
  useEffect(() => {
    let raf = 0;
    const poll = () => { raf = requestAnimationFrame(poll); if (!document.hidden) live.current = (engine.instrumentOf(channel.id) as ForgeInstance | null)?.now?.() ?? null; };
    raf = requestAnimationFrame(poll);
    return () => cancelAnimationFrame(raf);
  }, [channel.id]);

  const write = (next: P, id = presetId) => update((proj) => ({ ...proj, channels: proj.channels.map((c) => (c.id === channel.id ? { ...c, instrument: { type: "synth", synthId: FORGE_ID, presetId: id, params: next } } : c)) }));
  const set = (patch: P) => write({ ...current.current, ...patch });
  const audition = (note: number) => { if (!engine.playing) void engine.auditionNote(channel.id, note, 0.7, 0.8); };
  const load = (id: string) => { const x = FORGE_PRESETS.find((q) => q.id === id)!; write(completeForgeParams(x.params), id); audition(forgePresetNote(id)); };
  const step = (by: number) => { const i = FORGE_PRESETS.findIndex((x) => x.id === presetId); load(FORGE_PRESETS[(i + by + FORGE_PRESETS.length) % FORGE_PRESETS.length]!.id); };
  const surpriseMe = () => {
    const s = surprise(category, Math.random), note = forgePresetNote(s.from);
    if (core) s.params.gain = levelledGain(core, s.params, note);
    write(s.params, ""); audition(note);
    toast("A new one. Undo brings the last sound back", "success");
  };

  const linked = (dest: number) => { let sum = 0; for (let m = 1; m <= MATRIX_SLOTS; m++) if (p[`m${m}Src`] && p[`m${m}Dst`] === dest) sum += p[`m${m}Amt`]!; return sum; };
  const link = (src: number, dest: number) => {
    setArmed(null); setGhost(null);
    const q = current.current, slots = Array.from({ length: MATRIX_SLOTS }, (_, i) => i + 1);
    if (slots.some((m) => q[`m${m}Src`] === src && q[`m${m}Dst`] === dest)) { toast(`${SOURCE_NAMES[src]} already moves ${DEST_NAMES[dest]}`); return; }
    const free = slots.find((m) => !q[`m${m}Src`] || !q[`m${m}Dst`]);
    if (!free) { toast(`All ${MATRIX_SLOTS} links are in use. Remove one from the list first`, "error"); return; }
    set({ [`m${free}Src`]: src, [`m${free}Dst`]: dest, [`m${free}Amt`]: 0.25 });
    toast(`${SOURCE_NAMES[src]} now moves ${DEST_NAMES[dest]}`, "success");
  };

  const k = (key: string, label: string, more: { size?: "big" | "small"; text?: string } = {}): ReactNode => (
    <Knob key={key} desc={forgeParam(key)} value={p[key]!} label={label} onChange={(v) => set({ [key]: v })} dest={DEST_OF[key]} linked={DEST_OF[key] ? linked(DEST_OF[key]!) : 0} armed={armed !== null} onLink={(d) => armed !== null && link(armed, d)} {...more} />
  );
  const choose = (key: string, label: string, names: string[], from = 0): ReactNode => (
    <label className="fg-sel" key={key}><span>{label}</span>
      <select className="sel" aria-label={forgeParam(key).name} value={p[key]} onChange={(e) => set({ [key]: Number(e.target.value) })}>{names.map((n, i) => i >= from && <option key={n} value={i}>{n}</option>)}</select>
    </label>
  );
  const toggle = (key: string, label: string): ReactNode => (
    <button type="button" role="switch" aria-checked={!!p[key]} className={`chip fg-switch ${p[key] ? "on" : ""}`} onClick={() => set({ [key]: p[key] ? 0 : 1 })}>{label}</button>
  );
  const tabs = <T extends number | string>(label: string, list: readonly (readonly [T, string])[], value: T, pick: (v: T) => void): ReactNode => (
    <div className="seg" role="group" aria-label={label}>{list.map(([v, n]) => <button key={String(v)} type="button" aria-pressed={v === value} className={v === value ? "on" : ""} onClick={() => pick(v)}>{n}</button>)}</div>
  );

  const source = (s: number) => (
    <button key={s} type="button" className={`chip fg-source ${armed === s ? "on" : ""}`} aria-pressed={armed === s} title="Drag onto a knob, or tap this and then the knob"
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId) && (ghost || Math.hypot(e.movementX, e.movementY) > 1)) { setArmed(s); setGhost({ x: e.clientX, y: e.clientY }); } }}
      onPointerUp={(e) => { if (!ghost) return; const at = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-dest]"); setGhost(null); if (at?.dataset.dest) link(s, Number(at.dataset.dest)); }}
      onPointerCancel={() => setGhost(null)}
      onClick={() => { if (!ghost) setArmed(armed === s ? null : s); }}>{SOURCE_NAMES[s]}</button>
  );

  const osc = (o: "a" | "b") => {
    const name = o.toUpperCase(), warp = p[`${o}Warp`]!;
    return (
      <section className="card fg-card" key={o} aria-label={`Oscillator ${name}`}>
        <h3>Oscillator {name} {toggle(`${o}On`, p[`${o}On`] ? "On" : "Off")}</h3>
        <div className="fg-row">{choose(`${o}Table`, "Wave", TABLE_NAMES)}{choose(`${o}Warp`, "Warp", WARP_NAMES)}{full && choose(`${o}Route`, "Goes to", ROUTE_NAMES)}</div>
        <div className="fg-knobs">
          {k(`${o}Pos`, "Position")}{k(`${o}Level`, "Level")}{warp > 0 && k(`${o}WarpAmt`, warp === 3 ? "FM amount" : "Warp")}
          {k(`${o}Oct`, "Octave")}{k(`${o}Semi`, "Semitones")}{k(`${o}Fine`, "Fine")}
          {k(`${o}Uni`, "Unison")}{k(`${o}Det`, "Detune")}{k(`${o}Spread`, "Spread")}{k(`${o}Pan`, "Pan")}
          {full && k(`${o}Phase`, "Start")}{full && k(`${o}Rand`, "Random")}
        </div>
      </section>
    );
  };

  const used = Array.from({ length: MATRIX_SLOTS }, (_, i) => i + 1).filter((m) => p[`m${m}Src`] && p[`m${m}Dst`]);
  const f = `f${filterNo}`, e = `e${env}`, l = `l${lfo}`;
  return (
    <div className={`fg ${armed !== null ? "linking" : ""}`} data-testid="forge">
      {engine.initialized && !forgeAvailable() && <p className="fg-note" role="status">This browser can't run Forge's engine, so a simpler synth is standing in.</p>}

      <section className="card fg-card fg-sounds" aria-label="Sounds">
        <h3><Icon name="bolt" size={16} /> Forge <span className="dim small">{preset?.name ?? "Your own sound"}</span>
          <span className="fg-right">
            <button type="button" className="icon-btn" aria-label="Previous sound" onClick={() => step(-1)}><Icon name="chevron" size={16} style={{ transform: "rotate(90deg)" }} /></button>
            <button type="button" className="icon-btn" aria-label="Next sound" onClick={() => step(1)}><Icon name="chevron" size={16} style={{ transform: "rotate(-90deg)" }} /></button>
            <button type="button" className="btn small" onClick={surpriseMe} title={`A fresh ${category} sound, in tune and at the same loudness`}><Icon name="dice" size={14} /> Surprise me</button>
          </span>
        </h3>
        <div className="fg-chips" role="group" aria-label="Kind of sound">{CATEGORIES.map((c) => <button key={c} type="button" aria-pressed={c === category} className={`chip ${c === category ? "on" : ""}`} onClick={() => setCategory(c)}>{c}</button>)}</div>
        <div className="fg-presets" role="listbox" aria-label={`${category} sounds`}>
          {FORGE_PRESETS.filter((x) => x.category === category).map((x) => <button key={x.id} type="button" role="option" aria-selected={x.id === presetId} className={`mini-btn ${x.id === presetId ? "on" : ""}`} onClick={() => load(x.id)}>{x.name}</button>)}
        </div>
      </section>

      <section className="card fg-card fg-hero" aria-label="Wave and macros">
        <div className="fg-row">
          {tabs("Oscillator shown", [["a", "Wave A"], ["b", "Wave B"]] as const, wave, setWave)}
          <span className="dim small">{TABLE_NAMES[p[`${wave}Table`]!]}{p[`${wave}On`] ? "" : " (off)"}. Drag to morph.</span>
        </div>
        <WaveView core={core} osc={wave} p={p} set={set} live={live} />
        <div className="fg-knobs fg-macros">{MACRO_NAMES.map((n, i) => k(`mac${i + 1}`, n, { size: "big" }))}{k("gain", "Volume", { size: "big" })}</div>
      </section>

      {mid && <>
        {osc("a")}{osc("b")}
        <section className="card fg-card" aria-label="Filter">
          <h3>Filter {tabs("Filter", [[1, "1"], [2, "2"]] as const, filterNo, setFilterNo)}{full && toggle("filtPar", "Side by side")}</h3>
          <div className="fg-row">{choose(`${f}Type`, "Type", FILTER_NAMES)}</div>
          <FilterView which={filterNo} p={p} set={set} live={live} />
          <div className="fg-knobs">{k(`${f}Cut`, "Cutoff")}{k(`${f}Res`, "Resonance")}{k(`${f}Drive`, "Drive")}{k(`${f}Env`, "Envelope 2")}{k(`${f}Key`, "Follow keys")}</div>
        </section>
        <section className="card fg-card" aria-label="Envelopes">
          <h3>Envelopes {tabs("Envelope", [[1, "Volume"], [2, "Filter"], [3, "Free"]] as const, env, setEnv)}</h3>
          <EnvView n={env} p={p} set={set} live={live} />
          <div className="fg-knobs">{k(`${e}A`, "Attack")}{k(`${e}D`, "Decay")}{k(`${e}S`, "Sustain")}{k(`${e}R`, "Release")}{k(`${e}C`, "Curve")}</div>
        </section>
        <section className="card fg-card" aria-label="Sub and noise">
          <h3>Sub and noise</h3>
          <div className="fg-row">{choose("subShape", "Sub", SUB_SHAPES)}{choose("noiseType", "Noise", NOISE_NAMES)}{full && choose("subRoute", "Sub goes to", ROUTE_NAMES)}{full && choose("noiseRoute", "Noise goes to", ROUTE_NAMES)}</div>
          <div className="fg-knobs">{k("subLevel", "Sub level")}{k("subOct", "Sub octave")}{k("noiseLevel", "Noise level")}{p.noiseType === 3 && k("noiseRate", "Hold rate")}</div>
        </section>
      </>}

      {full && <>
        <section className="card fg-card" aria-label="LFOs">
          <h3>LFO {tabs("LFO", [[1, "1"], [2, "2"], [3, "3"]] as const, lfo, setLfo)}</h3>
          <div className="fg-row">{choose(`${l}Shape`, "Shape", LFO_SHAPES)}{choose(`${l}Sync`, "Speed", SYNC_NAMES)}</div>
          <LfoView n={lfo} p={p} set={set} live={live} />
          <div className="fg-knobs">{!p[`${l}Sync`] && k(`${l}Rate`, "Speed")}{k(`${l}Fade`, "Fade-in")}{k(`${l}Phase`, "Start")}</div>
          <div className="fg-row">{toggle(`${l}Once`, "Runs once")}{toggle(`${l}Global`, "Same for all notes")}</div>
        </section>
        <section className="card fg-card fg-matrix" aria-label="Modulation">
          <h3>Modulation</h3>
          <p className="dim small">Drag a source onto any knob to make it move. Or tap the source, then the knob.</p>
          <div className="fg-chips">{SOURCE_NAMES.map((_, i) => i > 0 && source(i))}</div>
          <ul>{used.map((m) => (
            <li key={m}>
              <select className="sel" aria-label={`Link ${m} from`} value={p[`m${m}Src`]} onChange={(ev) => set({ [`m${m}Src`]: Number(ev.target.value) })}>{SOURCE_NAMES.map((n, i) => i > 0 && <option key={n} value={i}>{n}</option>)}</select>
              <span aria-hidden="true">→</span>
              <select className="sel" aria-label={`Link ${m} to`} value={p[`m${m}Dst`]} onChange={(ev) => set({ [`m${m}Dst`]: Number(ev.target.value) })}>{DEST_NAMES.map((n, i) => i > 0 && <option key={n} value={i}>{n}</option>)}</select>
              <input type="range" aria-label={`Link ${m} amount`} min={-1} max={1} step={0.01} value={p[`m${m}Amt`]} onChange={(ev) => set({ [`m${m}Amt`]: Number(ev.target.value) })} />
              <span className="num">{Math.round(p[`m${m}Amt`]! * 100)}</span>
              <button type="button" className="icon-btn" aria-label={`Remove link ${m}`} onClick={() => set({ [`m${m}Src`]: 0, [`m${m}Dst`]: 0, [`m${m}Amt`]: 0 })}><Icon name="close" size={14} /></button>
            </li>
          ))}</ul>
          {used.length < MATRIX_SLOTS && <button type="button" className="btn small" onClick={() => { const m = Array.from({ length: MATRIX_SLOTS }, (_, i) => i + 1).find((i) => !used.includes(i))!; set({ [`m${m}Src`]: 5, [`m${m}Dst`]: 14, [`m${m}Amt`]: 0.2 }); }}><Icon name="plus" size={14} /> Add a link</button>}
        </section>
        <section className="card fg-card fg-fx" aria-label="Finishing effects">
          <h3>Finishing</h3>
          <div className="fg-fxrow">{toggle("fxDrive", "Drive")}<div className="fg-knobs">{k("drive", "Drive")}{k("tone", "Tone")}</div></div>
          <div className="fg-fxrow">{toggle("fxChorus", "Chorus")}<div className="fg-knobs">{k("chMix", "Mix")}{k("chRate", "Speed")}{k("chDepth", "Depth")}</div></div>
          <div className="fg-fxrow">{toggle("fxDelay", "Delay")}<div className="fg-knobs">{k("dMix", "Mix")}{k("dFb", "Repeats")}</div>{choose("dSync", "Time", SYNC_NAMES, 1)}{toggle("dPing", "Side to side")}</div>
          <div className="fg-fxrow">{toggle("fxReverb", "Reverb")}<div className="fg-knobs">{k("rMix", "Mix")}{k("rSize", "Size")}{k("rDamp", "Softness")}</div></div>
        </section>
        <section className="card fg-card" aria-label="Playing">
          <h3>Playing</h3>
          <div className="fg-row">{choose("mode", "Mode", MODE_NAMES)}</div>
          <div className="fg-knobs">{k("voices", "Voices")}{k("glide", "Glide")}{k("bendRange", "Bend range")}{k("velAmt", "Velocity")}{k("velCurve", "Velocity curve")}</div>
        </section>
      </>}
      {!atLeast(level, "expert") && <button type="button" className="btn small ghost fg-more" aria-expanded={all} onClick={() => setAll(!all)}><Icon name="sliders" size={14} /> {all ? "Fewer controls" : "All controls"}</button>}
      {ghost && armed !== null && <div className="fg-ghost" style={{ left: ghost.x, top: ghost.y }} aria-hidden="true">{SOURCE_NAMES[armed]}</div>}
    </div>
  );
}
