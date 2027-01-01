/** Mixer: channel strips with faders, pan, mute/solo, meters, effect chains,
 * sends, sidechain, buses, routing display, chain presets. */
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useStudio, pickFields } from "../state/store";
import { flowsInto } from "../state/commands";
import type { MixerChannel } from "../../shared/project";
import { MASTER_ID } from "../../shared/project";
import { addReturn, isReturn, setSend } from "../../shared/returns";
import { automate } from "./fx/edit";
import { later } from "./shell/later";
import { Fader } from "./fx/Fader";
import { FxList } from "./fx/FxList";
import { MixerAB } from "./fx/MixerAB";
import { NumField } from "./fx/NumField";
import { engine } from "../engine/engine";
import { atLeast, useLevel } from "./shell/Level";
import { learnable } from "./live/LivePanel";
import { askText } from "./shell/Ask";

const EffectEditor = later(() => import("./fx/EffectEditor").then((m) => m.EffectEditor));

/** Live FFT spectrum of the master bus, drawn outside React's render loop. */
function Spectrum() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const g = canvas.getContext("2d")!;
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const an = engine.getAnalyser();
      g.clearRect(0, 0, canvas.width, canvas.height);
      if (!an) return;
      const data = new Uint8Array(an.frequencyBinCount);
      an.getByteFrequencyData(data);
      const bars = 32;
      const bw = canvas.width / bars;
      for (let i = 0; i < bars; i++) {
        // log-ish bin mapping so lows don't dominate the display
        const bin = Math.min(data.length - 1, Math.floor(Math.pow(i / bars, 1.7) * data.length));
        const h = (data[bin]! / 255) * canvas.height;
        g.fillStyle = `hsl(${20 + (i / bars) * 30}, 80%, ${45 + (h / canvas.height) * 20}%)`;
        g.fillRect(i * bw + 1, canvas.height - h, bw - 2, h);
      }
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} width={80} height={36} title="Master spectrum" style={{ borderRadius: 3, background: "#090c12", border: "1px solid var(--line)" }} />;
}

/** One strip's level: re-renders itself 12 times a second, not the whole mixer. */
function StripMeter({ id }: { id: string }) {
  const [db, setDb] = useState(-Infinity);
  useEffect(() => { const t = setInterval(() => setDb(engine.getMeterDb(id)), 80); return () => clearInterval(t); }, [id]);
  const pct = db === -Infinity ? 0 : Math.max(0, Math.min(100, ((db + 60) / 66) * 100));
  return (
    <div className="meter-v" title={`${db === -Infinity ? "-∞" : db.toFixed(1)} dB`}>
      <div className="fill" style={{ height: `${pct}%` }} />
      {db > -0.5 && <div className="clip-dot" />}
    </div>
  );
}

const patchChannel = (id: string, patch: Partial<MixerChannel>, undoable = true) => {
  useStudio.getState().update((p) => ({ ...p, mixer: { channels: p.mixer.channels.map((c) => (c.id === id ? { ...c, ...patch } : c)) } }), { undoable });
  if (patch.volumeDb !== undefined) engine.setMixerParam(id, "volumeDb", patch.volumeDb);
  if (patch.pan !== undefined) engine.setMixerParam(id, "pan", patch.pan);
};

/** The same object for as long as `sig` stays the same, so memoized strips are not redrawn for a list that only looks new. */
function useSteady<T>(value: T, sig: string): T {
  const kept = useRef({ sig, value });
  if (kept.current.sig !== sig) kept.current = { sig, value };
  return kept.current.value;
}

interface StripProps {
  c: MixerChannel;
  /** names of the tracks playing into it */
  fed: string;
  selected: boolean;
  showRouting: boolean;
  /** every channel, for the menus that choose one: only names and wiring are up to date */
  routes: MixerChannel[];
  returns: MixerChannel[];
  onOpen(channelId: string, effectId: string): void;
}

/** One channel. Memoized: moving a fader redraws that strip, not all of them. */
const Strip = memo(function Strip({ c, fed, selected, showRouting, routes, returns, onOpen }: StripProps) {
  const select = useStudio((s) => s.select), update = useStudio((s) => s.update), dispatch = useStudio((s) => s.dispatch);
  return (
      <div className={`strip ${c.kind === "master" ? "master" : ""} ${selected ? "selected" : ""}`}
        onClick={() => select({ mixerChannelId: c.id })}>
        <span className="sname" title={`${c.name}${fed ? ` ← ${fed}` : ""} → ${c.kind === "master" ? "output" : c.outputId ?? "Master"} — double-click to rename`}
          onDoubleClick={async () => {
            const name = await askText("Channel name", c.name);
            if (name) patchChannel(c.id, { name });
          }}>
          {c.kind === "bus" ? "⊕ " : ""}{c.name}
        </span>
        {c.kind === "master" && <Spectrum />}
        {fed && <span className="faint" style={{ fontSize: 10, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={`Fed by: ${fed}`}>← {fed}</span>}

        <FxList channel={c} onOpen={(effectId) => onOpen(c.id, effectId)} />

        <div className="fader-area">
          <Fader name={c.name} value={c.volumeDb} {...learnable({ kind: "volume", id: c.id, name: c.name })} onChange={(volumeDb) => patchChannel(c.id, { volumeDb })} />
          <StripMeter id={c.id} />
        </div>
        <span className="row" style={{ gap: 3 }}>{!showRouting ? <span className="db">{c.volumeDb.toFixed(1)} dB</span> : <NumField className="db" label={`${c.name} volume in dB`} value={c.volumeDb} min={-60} max={12} step={0.5} show={(v) => `${v.toFixed(1)} dB`} onChange={(v) => patchChannel(c.id, { volumeDb: Math.round(v * 10) / 10 })} />}
          {showRouting && <button className="mini-btn" style={{ padding: "0 3px" }} title="Automate the volume: draw it over the song" aria-label={`Automate ${c.name} volume`}
            onClick={(e) => { e.stopPropagation(); automate({ kind: "mixer-volume", mixerChannelId: c.id }, (c.volumeDb + 60) / 72); }}>∿</button>}</span>
        <input className="pan-knob" type="range" {...learnable({ kind: "pan", id: c.id, name: c.name })} min={-1} max={1} step={0.05} value={c.pan}
          aria-label={`${c.name} pan`} title={`Pan ${c.pan === 0 ? "C" : c.pan < 0 ? `${Math.round(-c.pan * 100)}L` : `${Math.round(c.pan * 100)}R`}`}
          onChange={(e) => patchChannel(c.id, { pan: Number(e.target.value) })} />

        <div className="row" style={{ gap: 3 }}>
          <button className={`ms-btn m ${c.muted ? "active" : ""}`} title="Mute" aria-pressed={c.muted} aria-label={`Mute ${c.name}`}
            onClick={(e) => { e.stopPropagation(); dispatch({ type: "setTrackMuted", mixerChannelId: c.id, muted: !c.muted }); }}>M</button>
          {c.kind !== "master" && (
            <button className={`ms-btn s ${c.soloed ? "active" : ""}`} title="Solo" aria-pressed={c.soloed} aria-label={`Solo ${c.name}`}
              onClick={(e) => { e.stopPropagation(); patchChannel(c.id, { soloed: !c.soloed }); }}>S</button>
          )}
        </div>

        {c.kind === "track" && returns.map((r) => {
          const level = c.sends.find((s) => s.toChannelId === r.id)?.levelDb ?? -60;
          return (
            <label key={r.id} className="row" style={{ width: "100%", gap: 2 }} title={`${r.name}: ${level <= -60 ? "off" : `${level} dB`}`} onClick={(e) => e.stopPropagation()}>
              <span style={{ fontSize: 10, width: 38, overflow: "hidden", whiteSpace: "nowrap" }} className={level <= -60 ? "faint" : "dim"}>{r.name}</span>
              <input type="range" style={{ flex: 1, minWidth: 0, height: 10 }} min={-60} max={6} step={1} value={level} aria-label={`${c.name} to ${r.name}`}
                onChange={(e) => update((p) => setSend(p, c.id, r.id, Number(e.target.value)))} />
            </label>
          );
        })}
        {c.kind !== "master" && showRouting && (
          <>
            <select className="sel" style={{ fontSize: 10, maxWidth: "100%" }} value={c.outputId ?? MASTER_ID} title="Where this channel goes" aria-label={`${c.name} output`}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => patchChannel(c.id, { outputId: e.target.value === MASTER_ID ? null : e.target.value })}>
              {routes.filter((x) => x.id !== c.id && x.kind !== "track" && (x.id === c.outputId || !flowsInto(routes, x.id, c.id))).map((x) => (
                <option key={x.id} value={x.id}>→ {x.name}</option>
              ))}
            </select>
            <select className="sel" style={{ fontSize: 10, maxWidth: "100%" }} value="" title="Add send to a bus" aria-label={`Send ${c.name} to a bus`}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                if (e.target.value) dispatch({ type: "addSend", fromMixerChannelId: c.id, toMixerChannelId: e.target.value, levelDb: -12 });
                e.target.value = "";
              }}>
              <option value="">+ send…</option>
              {routes.filter((x) => x.kind === "bus" && x.id !== c.id).map((x) => (
                <option key={x.id} value={x.id}>{x.name}</option>
              ))}
            </select>
            {c.sends.filter((s) => !returns.some((r) => r.id === s.toChannelId)).map((s) => {
              const target = routes.find((x) => x.id === s.toChannelId);
              return (
                <div key={s.toChannelId} className="row" style={{ width: "100%", gap: 2 }} title={`Send to ${target?.name}: ${s.levelDb} dB (right-click or press and hold removes)`}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    patchChannel(c.id, { sends: c.sends.filter((x) => x.toChannelId !== s.toChannelId) });
                  }}>
                  <span style={{ fontSize: 10 }} className="dim">{target?.name?.slice(0, 6)}</span>
                  <input type="range" style={{ flex: 1, height: 10 }} min={-60} max={6} step={1} value={s.levelDb}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => patchChannel(c.id, { sends: c.sends.map((x) => (x.toChannelId === s.toChannelId ? { ...x, levelDb: Number(e.target.value) } : x)) })} />
                </div>
              );
            })}
            <select className="sel" style={{ fontSize: 10, maxWidth: "100%" }} value={c.sidechainFromId ?? ""} aria-label={`${c.name} ducks under`} title="Sidechain duck: this channel ducks when the source plays"
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => dispatch({ type: "setSidechain", mixerChannelId: c.id, fromMixerChannelId: e.target.value || null })}>
              <option value="">no sidechain</option>
              {routes.filter((x) => x.id !== c.id && x.kind !== "master").map((x) => (
                <option key={x.id} value={x.id}>duck by {x.name}</option>
              ))}
            </select>
            {c.sidechainFromId && (
              <div className="col" style={{ width: "100%", gap: 1 }} onClick={(e) => e.stopPropagation()}>
                <label className="row" style={{ fontSize: 10, gap: 2 }} title={`Duck depth: down to ${Math.round((1 - c.sidechainDepth) * 100)}% when the source hits`}>
                  <span className="dim" style={{ width: 30 }}>depth</span>
                  <input type="range" style={{ flex: 1, height: 10 }} min={0.2} max={1} step={0.05} value={c.sidechainDepth}
                    onChange={(e) => patchChannel(c.id, { sidechainDepth: Number(e.target.value) })} />
                </label>
                <label className="row" style={{ fontSize: 10, gap: 2 }} title={`Attack: ${c.sidechainAttack === undefined ? "soft (same as release)" : `grabs in ${Math.round(c.sidechainAttack * 1000)} ms`}`}>
                  <span className="dim" style={{ width: 22 }}>atk</span>
                  <input type="range" style={{ flex: 1, height: 10 }} min={0.001} max={0.1} step={0.001} value={c.sidechainAttack ?? 0.1} aria-label={`${c.name} duck attack`}
                    onChange={(e) => patchChannel(c.id, { sidechainAttack: Number(e.target.value) })} />
                </label>
                <label className="row" style={{ fontSize: 10, gap: 2 }} title={`Release: back to full in ${Math.round(c.sidechainRelease * 1000)} ms`}>
                  <span className="dim" style={{ width: 22 }}>rel</span>
                  <input type="range" style={{ flex: 1, height: 10 }} min={0.03} max={0.6} step={0.01} value={c.sidechainRelease}
                    onChange={(e) => patchChannel(c.id, { sidechainRelease: Number(e.target.value) })} />
                </label>
              </div>
            )}
          </>
        )}
      </div>
  );
});

export function Mixer() {
  const { project, selection, update, dispatch, toast } = useStudio(pickFields("project", "selection", "update", "dispatch", "toast"));
  // routing, sends and sidechain appear from Intermediate up (Quick Mix covers beginners)
  const showRouting = atLeast(useLevel(), "intermediate");
  const [fxEditor, setFxEditor] = useState<{ channelId: string; effectId: string } | null>(null);

  const openFx = useCallback((channelId: string, effectId: string) => setFxEditor({ channelId, effectId }), []);

  const channels = [...project.mixer.channels.filter((c) => c.kind !== "master"), project.mixer.channels.find((c) => c.id === MASTER_ID)!].filter(Boolean);

  const feeding = (chanId: string) =>
    project.tracks.filter((t) => t.mixerChannelId === chanId).map((t) => t.name).join(", ");

  // one-tap "duck bass under kick": finds the channels by name (Kick/808/Drums → Bass/Sub/808 bass)
  const findCh = (re: RegExp) => project.mixer.channels.find((c) => c.kind !== "master" && re.test(c.name));
  const kickCh = findCh(/kick|bd\b/i) ?? findCh(/drum/i);
  const bassCh = findCh(/bass|sub/i);
  const wiring = JSON.stringify(project.mixer.channels.map((c) => [c.id, c.name, c.kind, c.outputId, c.sends.map((x) => x.toChannelId), isReturn(c)]));
  const routes = useSteady(project.mixer.channels, wiring);
  const returns = useSteady(project.mixer.channels.filter(isReturn), wiring);
  const canDuck = !!kickCh && !!bassCh && kickCh.id !== bassCh.id;
  const ducked = canDuck && bassCh!.sidechainFromId === kickCh!.id;

  return (
    <>
      <div className="mixer-tools" style={{ overflowX: "auto" }}>
        {showRouting && <MixerAB />}
        {canDuck && <button className={`btn small ${ducked ? "primary" : ""}`} aria-pressed={ducked}
          title={ducked ? `${bassCh!.name} ducks under ${kickCh!.name}. Click to turn off.` : `Make ${bassCh!.name} duck under ${kickCh!.name} (pumping sidechain, keeps the low end clean)`}
          onClick={() => dispatch({ type: "setSidechain", mixerChannelId: bassCh!.id, fromMixerChannelId: ducked ? null : kickCh!.id })}>
          {ducked ? "✓ Bass ducks under the kick" : "Duck the bass under the kick"}
        </button>}
      </div>
      <div className="mixer">
      {channels.map((c) => <Strip key={c.id} c={c} fed={feeding(c.id)} selected={selection.mixerChannelId === c.id} showRouting={showRouting} routes={routes} returns={returns} onOpen={openFx} />)}

      <div className="strip" style={{ justifyContent: "center", borderStyle: "dashed" }}>
        {(["reverb", "delay"] as const).map((k) => (
          <button key={k} className="btn small" title={`Add one shared ${k}. Every channel gets a slider for how much it sends there.`}
            onClick={() => { update((p) => addReturn(p, k)); toast(`Shared ${k} added. Each channel now has a ${k} slider.`, "success"); }}>+ {k === "reverb" ? "Reverb" : "Delay"}</button>
        ))}
        <button className="btn small" onClick={() => dispatch({ type: "createBus", name: `Bus ${project.mixer.channels.filter((c) => c.kind === "bus").length + 1}` })}>+ Bus</button>
        <span className="dim" style={{ fontSize: 10, textAlign: "center" }}>sends & groups route here</span>
      </div>

      {fxEditor && <EffectEditor channelId={fxEditor.channelId} effectId={fxEditor.effectId} onClose={() => setFxEditor(null)} />}
      </div>
    </>
  );
}
