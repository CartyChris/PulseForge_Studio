/** On-device AI card: download a small model into this browser, or use Chrome's Gemini Nano. */
import { isClaudeArtifactHost } from "../ai/claude-host";
import { useEffect } from "react";
import { useOnDevice, LOCAL_MODELS, ensureLocalModel, refreshCached, removeCached, nanoCheck, nanoDownload, nanoSupport, ONDEVICE_ID, NANO_ID, isPhone } from "../ai/ondevice";
import { useProducer } from "../ai/useProducer";
import { useStudio } from "../state/store";
import { Icon } from "./shell/Icons";

function OnDeviceAIInner() {
  const s = useOnDevice();
  const p = useProducer();
  const toast = useStudio((x) => x.toast);
  useEffect(() => { void nanoCheck(); void refreshCached(); }, []);
  const model = LOCAL_MODELS.find((m) => m.id === s.modelId)!;
  const cached = s.cached.includes(s.modelId);
  const busy = s.phase === "downloading" || s.phase === "loading";

  const get = async () => {
    try {
      await ensureLocalModel();
      p.setChoice(ONDEVICE_ID);
      toast(`${model.name.split(" ·")[0]} is ready — the producer now plans on this device`, "success");
    } catch (e) { toast(`Couldn't load the model: ${String(e instanceof Error ? e.message : e).slice(0, 140)}`, "error"); }
  };

  return (
    <div className="card ondevice">
      <h3><Icon name="bolt" /> On-device AI <span className="pill">free · private · no key</span></h3>
      <p className="small dim" style={{ marginTop: 0 }}>
        A small AI model that runs inside this browser — nothing is sent anywhere. It plans the beat
        (genre, tempo, key, sounds, feel) and PulseForge's genre templates write every note, so even the
        smallest model stays on-genre. Download once; it stays in this browser.
      </p>
      <div className="row wrap" style={{ gap: 8 }}>
        <select className="sel" value={s.modelId} disabled={busy} onChange={(e) => s.setModel(e.target.value)} aria-label="On-device model">
          {LOCAL_MODELS.map((m) => <option key={m.id} value={m.id}>{m.name} · {m.mb >= 1000 ? `${(m.mb / 1000).toFixed(1)} GB` : `${m.mb} MB`}{s.cached.includes(m.id) ? " ✓" : ""}</option>)}
        </select>
        {s.phase === "ready" && s.loadedId === s.modelId
          ? <button className={`btn small ${p.choice === ONDEVICE_ID ? "on" : "primary"}`} onClick={() => p.setChoice(ONDEVICE_ID)}>{p.choice === ONDEVICE_ID ? "✓ Planning beats" : "Use for beats"}</button>
          : <button className="btn small primary" disabled={busy} onClick={get}>{busy ? "Working…" : cached ? "Load" : `Download (${model.mb >= 1000 ? `${(model.mb / 1000).toFixed(1)} GB` : `${model.mb} MB`})`}</button>}
        {cached && !busy && <button className="btn small ghost" title="Delete the downloaded model from this browser" onClick={() => void removeCached(s.modelId)}>Remove</button>}
      </div>
      <div className="small faint" style={{ marginTop: 6 }}>{model.note} · {model.license}{isPhone() && model.mb > 500 ? " · large for a phone: try 350M" : ""}</div>
      {busy && (
        <div style={{ marginTop: 8 }}>
          <div className="progress"><div className="fill" style={{ width: `${Math.round(s.progress * 100)}%` }} /></div>
          <div className="small dim">{s.phase === "loading" ? "Starting the model…" : `Downloading ${Math.round(s.progress * 100)}%`}</div>
        </div>
      )}
      {s.phase === "ready" && <div className="small" style={{ marginTop: 6, color: "var(--green)" }}>● Ready · {s.gpu ? "WebGPU" : "CPU"}</div>}
      {s.phase === "error" && <div className="small" style={{ marginTop: 6, color: "var(--red)" }}>{s.err}</div>}

      <hr className="sep" />
      <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
        <b className="small">Gemini Nano</b><span className="pill">experimental · Chrome</span>
        {s.nano === "available" && <button className={`btn small ${p.choice === NANO_ID ? "on" : ""}`} onClick={() => p.setChoice(NANO_ID)}>{p.choice === NANO_ID ? "✓ Planning beats" : "Use for beats"}</button>}
        {s.nano === "downloadable" && <button className="btn small" onClick={() => void nanoDownload()}>Get Gemini Nano</button>}
        {s.nano === "downloading" && <span className="small dim">Chrome is downloading it… {Math.round(s.nanoProgress * 100)}%</span>}
      </div>
      <div className="small faint" style={{ marginTop: 4 }}>
        {s.nano === "unavailable" ? (s.nanoWhy || nanoSupport().why) : s.nano === "available" ? "Built into this Chrome: free and private, nothing to download here." : "Chrome's built-in model (desktop Chrome on Windows, macOS, Linux, ChromeOS)."}
      </div>
    </div>
  );
}


/** Hidden inside a Claude artifact: it may not download model weights from other hosts, and Claude is the brain there. */
export function OnDeviceAI() {
  return isClaudeArtifactHost() ? null : <OnDeviceAIInner />;
}
