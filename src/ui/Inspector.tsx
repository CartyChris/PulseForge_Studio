/** Right inspector: context-sensitive properties for the current selection. */
import { useStudio, pickFields } from "../state/store";
import { tempoToNorm } from "../../shared/tempo";
import { automationReadout, automationTargets, targetKey, targetLabel } from "../state/automation-targets";
import { automationValueAt, withPoint } from "../../shared/automation";
import { getEngine, INSTRUMENT_PRESETS } from "../engine/instruments";
import { DEFAULT_SAMPLER_PARAMS } from "../engine/sampler";
import { clamp } from "../../shared/time";

export function Inspector() {
  const { project, selection, update, dispatch, setTab } = useStudio(pickFields("project", "selection", "update", "dispatch", "setTab"));
  const channel = project.channels.find((c) => c.id === selection.channelId);
  const clip = project.clips.find((c) => c.id === selection.clipIds[0]);
  const asset = project.assets.find((a) => a.id === selection.assetId);

  return (
    <>
      <div className="panel-header"><span>Inspector</span></div>
      <div className="panel-body" style={{ padding: 10 }}>
        <details>
          <summary className="dim small" style={{ cursor: "pointer" }}>Project Notes {project.notes ? "●" : ""}</summary>
          <textarea
            className="search-box" style={{ width: "100%", margin: "6px 0", minHeight: 70, resize: "vertical" }}
            placeholder="Session notes, ideas, mix TODOs — saved with the project and included in portable exports"
            value={project.notes}
            onChange={(e) => update((p) => ({ ...p, notes: e.target.value }), { undoable: false })}
          />
        </details>
        {channel && (
          <>
            <h3 className="section">Channel — {channel.name}</h3>
            {channel.instrument.type === "synth" && <SynthParams channelId={channel.id} />}
            {channel.instrument.type === "sampler" && <SamplerParams channelId={channel.id} />}
            {(channel.instrument.type === "drum-sound" || channel.instrument.type === "drum-kit") && (
              <p className="dim small">Drum channel · kit: {channel.instrument.kitId}</p>
            )}
            <button className="btn small" style={{ marginTop: 6 }} onClick={() => setTab("instrument")}>Open Instrument Editor</button>
          </>
        )}

        {clip && (
          <>
            <h3 className="section">Clip — {clip.name ?? clip.kind}</h3>
            <div className="knob-row"><label>Gain (dB)</label>
              <input type="range" aria-label="Gain (dB)" min={-48} max={24} step={0.5} value={clip.gainDb}
                onChange={(e) => dispatch({ type: "setClipGain", clipId: clip.id, gainDb: Number(e.target.value) })} />
              <span className="val">{clip.gainDb}</span></div>
            <div className="knob-row"><label>Fade in (ticks)</label>
              <input type="range" aria-label="Fade in (ticks)" min={0} max={clip.lengthTicks} step={12} value={clip.fadeInTicks}
                onChange={(e) => dispatch({ type: "setClipFades", clipId: clip.id, fadeInTicks: Number(e.target.value) })} />
              <span className="val">{clip.fadeInTicks}</span></div>
            <div className="knob-row"><label>Fade out (ticks)</label>
              <input type="range" aria-label="Fade out (ticks)" min={0} max={clip.lengthTicks} step={12} value={clip.fadeOutTicks}
                onChange={(e) => dispatch({ type: "setClipFades", clipId: clip.id, fadeOutTicks: Number(e.target.value) })} />
              <span className="val">{clip.fadeOutTicks}</span></div>
            {clip.kind === "audio" && (
              <>
                <div className="knob-row"><label>Pitch (st)</label>
                  <input type="range" aria-label="Pitch (st)" min={-24} max={24} step={1} value={clip.pitchSemitones}
                    onChange={(e) => update((p) => ({ ...p, clips: p.clips.map((c) => (c.id === clip.id ? { ...c, pitchSemitones: Number(e.target.value) } : c)) }))} />
                  <span className="val">{clip.pitchSemitones}</span></div>
                <div className="knob-row"><label>Stretch</label>
                  <input type="range" aria-label="Stretch" min={0.25} max={4} step={0.05} value={clip.stretch}
                    onChange={(e) => update((p) => ({ ...p, clips: p.clips.map((c) => (c.id === clip.id ? { ...c, stretch: Number(e.target.value) } : c)) }))} />
                  <span className="val">×{clip.stretch.toFixed(2)}</span></div>
                <label className="row small" title="On: pitch changes leave the length alone. Off: tape style, higher is also faster.">
                  <input type="checkbox" checked={clip.stretch !== 1 || !!clip.keepLength} disabled={clip.stretch !== 1}
                    onChange={(e) => update((p) => ({ ...p, clips: p.clips.map((c) => (c.id === clip.id ? { ...c, keepLength: e.target.checked } : c)) }))} />
                  Pitch keeps the length</label>
                <p className="faint small">Stretch changes the length and keeps the pitch.</p>
              </>
            )}
            {clip.kind === "automation" && clip.automationTarget && (
              <AutomationEditor clipId={clip.id} />
            )}
          </>
        )}

        {asset && !clip && (
          <>
            <h3 className="section">Asset — {asset.name}</h3>
            <p className="dim small">
              {asset.durationSec.toFixed(2)}s · {asset.sampleRate}Hz · source: {asset.source}<br />
              {asset.bpmEstimate && <>~{asset.bpmEstimate} BPM (local estimate)<br /></>}
              {asset.keyEstimate && <>~{asset.keyEstimate} (local estimate)<br /></>}
              {asset.tags.length > 0 && <>tags: {asset.tags.join(", ")}<br /></>}
            </p>
            {asset.licenseNote && <p className="warn small">{asset.licenseNote}</p>}
            {asset.aiMeta && (
              <p className="dim small">AI: {asset.aiMeta.providerId} {asset.aiMeta.model}<br />prompt: “{asset.aiMeta.prompt.slice(0, 120)}”</p>
            )}
          </>
        )}

        {!channel && !clip && !asset && <p className="faint small">Select a channel, clip, or asset to edit its properties.</p>}
      </div>
    </>
  );
}

function SynthParams({ channelId }: { channelId: string }) {
  const { project, update } = useStudio(pickFields("project", "update"));
  const channel = project.channels.find((c) => c.id === channelId);
  if (!channel || channel.instrument.type !== "synth") return null;
  const inst = channel.instrument;
  const eng = getEngine(inst.synthId);
  const preset = INSTRUMENT_PRESETS.find((p) => p.id === inst.presetId);
  return (
    <>
      <p className="dim small">{eng.name}{preset ? ` · ${preset.name}` : ""}</p>
      {(eng.id === "forge" ? eng.params.slice(0, 5) : eng.params).map((p) => {
        const value = inst.params[p.key] ?? p.default;
        return (
          <div className="knob-row" key={p.key}>
            <label title={p.name}>{p.name}</label>
            <input type="range" data-param={p.key} aria-label={`${p.name} (Inspector)`} min={p.min} max={p.max} step={p.step ?? (p.max - p.min) / 200} value={value}
              onChange={(e) => {
                const v = Number(e.target.value);
                update((proj) => ({
                  ...proj,
                  channels: proj.channels.map((c) =>
                    c.id === channelId && c.instrument.type === "synth"
                      ? { ...c, instrument: { ...c.instrument, params: { ...c.instrument.params, [p.key]: v } } }
                      : c,
                  ),
                }));
              }} />
            <span className="val">{Number(value).toFixed(2)}</span>
          </div>
        );
      })}
      <p className="faint small">Changes are heard right away, even while a song plays.</p>
    </>
  );
}

function SamplerParams({ channelId }: { channelId: string }) {
  const { project, update } = useStudio(pickFields("project", "update"));
  const channel = project.channels.find((c) => c.id === channelId);
  if (!channel || channel.instrument.type !== "sampler") return null;
  const inst = channel.instrument;
  const params = { ...DEFAULT_SAMPLER_PARAMS, ...inst.params };
  const asset = project.assets.find((a) => a.id === inst.assetId);
  const numRows: Array<[keyof typeof params, string, number, number, number]> = [
    ["rootNote", "Root note (MIDI)", 12, 108, 1],
    ["startNorm", "Start", 0, 1, 0.001],
    ["endNorm", "End", 0, 1, 0.001],
    ["attack", "Attack", 0, 2, 0.005],
    ["decay", "Decay", 0, 4, 0.01],
    ["sustain", "Sustain", 0, 1, 0.01],
    ["release", "Release", 0, 4, 0.01],
    ["filterHz", "Filter (Hz)", 40, 20000, 10],
    ["gainDb", "Gain (dB)", -48, 24, 0.5],
    ["pan", "Pan", -1, 1, 0.05],
    ["polyphony", "Polyphony", 1, 32, 1],
    ["portamento", "Portamento", 0, 2, 0.01],
    ["velocityAmount", "Velocity amt", 0, 1, 0.01],
  ];
  const set = (key: string, v: number | boolean) =>
    update((proj) => ({
      ...proj,
      channels: proj.channels.map((c) =>
        c.id === channelId && c.instrument.type === "sampler"
          ? { ...c, instrument: { ...c.instrument, params: { ...c.instrument.params, [key]: v } as any } }
          : c,
      ),
    }));
  return (
    <>
      <p className="dim small">Sampler · {asset?.name ?? "no sample loaded"}</p>
      {numRows.map(([key, label, min, max, step]) => (
        <div className="knob-row" key={key}>
          <label title={label}>{label}</label>
          <input type="range" aria-label={`${label} (Inspector)`} min={min} max={max} step={step} value={Number(params[key])}
            onChange={(e) => set(key, clamp(Number(e.target.value), min, max))} />
          <span className="val">{Number(params[key]).toFixed(step >= 1 ? 0 : 2)}</span>
        </div>
      ))}
      {(["loop", "mono", "reverse", "pitchTrack"] as const).map((key) => (
        <label className="row small dim" key={key}>
          <input type="checkbox" checked={Boolean(params[key])} onChange={(e) => set(key, e.target.checked)} /> {key}
        </label>
      ))}
    </>
  );
}

function AutomationEditor({ clipId }: { clipId: string }) {
  const { project, update } = useStudio(pickFields("project", "update"));
  const clip = project.clips.find((c) => c.id === clipId);
  if (!clip?.automationTarget) return null;
  const patch = (p: Partial<typeof clip>) => update((prj) => ({ ...prj, clips: prj.clips.map((c) => (c.id === clipId ? { ...c, ...p } : c)) }));
  const choices = automationTargets(project);
  const value = targetKey(clip.automationTarget);
  return (
    <>
      <div className="knob-row"><label>Controls</label>
        <select className="sel" style={{ flex: 1, minWidth: 0 }} value={value} aria-label="What this automation controls"
          onChange={(e) => {
            const t = choices.find((c) => c.key === e.target.value);
            if (t) patch({
              automationTarget: t.target, name: `Auto: ${t.label}`,
              // a half-way point would be 210 BPM: the tempo starts from the song's own
              ...(t.target.kind === "bpm" ? { automationPoints: clip.automationPoints.map((p) => ({ ...p, value: tempoToNorm(project.bpm) })) } : {}),
            });
          }}>
          {!choices.some((c) => c.key === value) && <option value={value}>{targetLabel(project, clip.automationTarget)}</option>}
          {[...new Set(choices.map((c) => c.group))].map((g) => (
            <optgroup key={g} label={g}>{choices.filter((c) => c.group === g).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</optgroup>
          ))}
        </select>
      </div>
      <p className="faint small">Draw it on the Song page: click the clip to add a point, drag points, drag a line to bend it, double-click a point to remove it.</p>
      {clip.automationPoints.map((pt, i) => (
        <div className="knob-row" key={i}>
          <label>Beat {(pt.tick / 96 + 1).toFixed(2).replace(/\.?0+$/, "")}</label>
          <input type="range" min={0} max={1} step={clip.automationTarget!.kind === "bpm" ? 0.5 / 380 : 0.01} value={pt.value} aria-label={`Point ${i + 1} value`}
            onChange={(e) => patch({ automationPoints: clip.automationPoints.map((x, j) => (j === i ? { ...x, value: Number(e.target.value) } : x)) })} />
          <span className="val">{automationReadout(project, clip.automationTarget!, pt.value)}</span>
          <button className="mini-btn" aria-label={`Remove point ${i + 1}`} disabled={clip.automationPoints.length < 2}
            onClick={() => patch({ automationPoints: clip.automationPoints.filter((_, j) => j !== i) })}>✕</button>
        </div>
      ))}
      <button className="btn small" onClick={() => {
        const tick = clip.offsetTicks + Math.round(clip.lengthTicks / 2);
        patch({ automationPoints: withPoint(clip.automationPoints, { tick, value: automationValueAt(clip.automationPoints, tick), curve: 0 }) });
      }}>+ point</button>
    </>
  );
}
