/** Instrument Editor: full parameter surface + preset switch + on-screen keyboard. */
import { useEffect, useState } from "react";
import { useStudio, pickFields } from "../state/store";
import { getEngine, INSTRUMENT_PRESETS } from "../engine/instruments";
import { engine } from "../engine/engine";
import { DEFAULT_SAMPLER_PARAMS, SAMPLER_CONTROLS, type SamplerParams } from "../engine/sampler";
import { SoundControls } from "./SoundControls";
import { HoldKeys } from "./HoldKeys";
import { SampleZones } from "./SampleZones";
import { idb } from "../storage/db";
import { FORGE_ID } from "../engine/forge";
import { ForgePanel, openInForge } from "./forge/ForgePanel";
import { askText } from "./shell/Ask";

interface UserPreset { name: string; engineId: string; params: Record<string, number> }
const USER_PRESETS_KEY = "userPresets";

export function InstrumentEditor() {
  const { project, selection, select, update, toast } = useStudio(pickFields("project", "selection", "select", "update", "toast"));
  const [userPresets, setUserPresets] = useState<UserPreset[]>([]);
  useEffect(() => { idb.get<UserPreset[]>("kv", USER_PRESETS_KEY).then((v) => setUserPresets(v ?? [])); }, []);
  const channel = project.channels.find((c) => c.id === selection.channelId) ?? project.channels[0];

  if (!channel) {
    return <div className="rack"><p className="dim">Add a channel on the Beat page first (+ Add Channel).</p></div>;
  }

  const inst = channel.instrument;

  const setParam = (key: string, v: number) => {
    update((p) => ({
      ...p,
      channels: p.channels.map((c) =>
        c.id === channel.id && c.instrument.type === "synth"
          ? { ...c, instrument: { ...c.instrument, params: { ...c.instrument.params, [key]: v } } }
          : c,
      ),
    }));
    engine.setInstrumentParam(channel.id, key, v);
  };

  const setSampler = (patch: Partial<SamplerParams>) => {
    update((p) => ({
      ...p,
      channels: p.channels.map((c) =>
        c.id === channel.id && c.instrument.type === "sampler"
          ? { ...c, instrument: { ...c.instrument, params: { ...c.instrument.params, ...patch } } }
          : c,
      ),
    }));
  };
  const sampler: SamplerParams | null = inst.type === "sampler" ? { ...DEFAULT_SAMPLER_PARAMS, ...inst.params } : null;

  return (
    <div className="rack">
      <div className="rack-toolbar">
        <select className="sel" value={channel.id} onChange={(e) => select({ channelId: e.target.value })} aria-label="Channel">
          {project.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {inst.type === "synth" && (
          <select className="sel" value={inst.presetId} aria-label="Preset"
            onChange={(e) => {
              const preset = INSTRUMENT_PRESETS.find((p) => p.id === e.target.value);
              if (!preset) return;
              update((p) => ({
                ...p,
                channels: p.channels.map((c) =>
                  c.id === channel.id ? { ...c, instrument: { type: "synth", synthId: preset.engineId, presetId: preset.id, params: preset.params } } : c,
                ),
              }));
            }}>
            {!INSTRUMENT_PRESETS.some((p) => p.id === inst.presetId) && <option value={inst.presetId}>Your own sound</option>}
            {INSTRUMENT_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.category} / {p.name}</option>)}
          </select>
        )}
        {inst.type === "synth" && (
          <>
            <button className="btn small" title="Save current parameters as a user preset" onClick={async () => {
              const name = await askText("Name this preset", `${channel.name} patch`, "You find it again under My presets, on every channel with this instrument");
              if (!name) return;
              const next = [...userPresets.filter((u) => u.name !== name), { name, engineId: inst.synthId, params: { ...inst.params } }];
              await idb.put("kv", next, USER_PRESETS_KEY); window.dispatchEvent(new Event("pf-user-presets"));
              setUserPresets(next);
              toast(`Preset "${name}" saved`, "success");
            }}>Save Preset</button>
            {inst.synthId !== FORGE_ID && <button className="btn small" title="Swap this channel to Forge, the studio's wavetable synth, starting from a sound of the same kind" onClick={() => { openInForge(channel, INSTRUMENT_PRESETS.find((p) => p.id === inst.presetId)?.category); toast("This channel now plays Forge. Undo brings the old sound back", "success"); }}>Open in Forge</button>}
            {userPresets.some((u) => u.engineId === inst.synthId) && (
              <select className="sel" value="" aria-label="User presets" onChange={(e) => {
                const u = userPresets.find((x) => x.name === e.target.value);
                if (!u) return;
                update((p) => ({
                  ...p,
                  channels: p.channels.map((c) =>
                    c.id === channel.id && c.instrument.type === "synth"
                      ? { ...c, instrument: { ...c.instrument, presetId: "", params: { ...Object.fromEntries(getEngine(u.engineId).params.map((d) => [d.key, d.default])), ...u.params } } } : c),
                }));
                toast(`Loaded "${u.name}"`);
              }}>
                <option value="" disabled>My presets…</option>
                {userPresets.filter((u) => u.engineId === inst.synthId).map((u) => <option key={u.name} value={u.name}>{u.name}</option>)}
              </select>
            )}
          </>
        )}
      </div>

      {inst.type === "synth" && inst.synthId === FORGE_ID && <ForgePanel key={channel.id} channel={channel} params={inst.params} presetId={inst.presetId} />}
      {inst.type === "synth" && inst.synthId !== FORGE_ID && <SoundControls params={getEngine(inst.synthId).params} values={inst.params} onChange={setParam} />}
      {sampler && (
        <>
          <SoundControls params={SAMPLER_CONTROLS} values={Object.fromEntries(SAMPLER_CONTROLS.map((d) => [d.key, Number(sampler[d.key as keyof SamplerParams])]))}
            onChange={(key, v) => setSampler({ [key]: typeof DEFAULT_SAMPLER_PARAMS[key as keyof SamplerParams] === "boolean" ? v > 0.5 : v })} />
          <SampleZones assets={project.assets} mainRoot={inst.type === "sampler" && inst.assetId ? sampler.rootNote : null} zones={sampler.zones} onChange={(zones) => setSampler({ zones })} />
        </>
      )}
      {(inst.type === "drum-sound" || inst.type === "drum-kit") && <p className="dim">A drum: hear it below, and place its hits on the Beat page.</p>}

      <div className="card" style={{ maxWidth: 640, marginTop: 12 }}>
        <h3>Keyboard</h3>
        <p className="dim small" style={{ margin: "-4px 0 8px" }}>Keys sound while you hold them; slide across to play a run. Turn on Typing keyboard in the top bar to play from your computer keys.</p>
        <HoldKeys channelId={channel.id} />
      </div>
    </div>
  );
}
