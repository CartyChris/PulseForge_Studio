/** Models that run on this device: your own .gguf files and the small downloadable ones. Load, unload, remove. */
import { useEffect, useRef, useState } from "react";
import { addGgufFile, addGgufLink, cancelImport, CTX_SIZES, ensureLocalModel, isPhone, LOCAL_MODELS, NANO_ID, nanoCheck, nanoDownload, ONDEVICE_ID, refreshCached, removeCached, unloadLocalModel, useOnDevice } from "../ai/ondevice";
import { useModels } from "../ai/models";
import { useProducer } from "../ai/useProducer";
import { useStudio } from "../state/store";
import { fitAdvice, fmtBytes } from "../../shared/gguf";
import { Icon } from "./shell/Icons";

const standalone = () => typeof navigator !== "undefined" && ((navigator as Navigator & { standalone?: boolean }).standalone === true || matchMedia?.("(display-mode: standalone)").matches);
const isIOS = () => typeof navigator !== "undefined" && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

interface Row { id: string; name: string; meta: string; bytes: number; mine: boolean; here: boolean; saved: boolean }

export function LocalModels({ query = "" }: { query?: string }) {
  const s = useOnDevice();
  const choice = useProducer((x) => x.choice);
  const pick = useModels((x) => x.pick);
  const toast = useStudio((x) => x.toast);
  const file = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState<string | null>(null);
  const [sure, setSure] = useState("");
  useEffect(() => { void refreshCached(); void nanoCheck(); }, []);

  const rows: Row[] = [
    ...s.mine.map((m) => ({ id: m.id, name: m.name, bytes: m.size, mine: true, here: true, saved: m.saved, meta: [m.params, m.quant, fmtBytes(m.size), m.arch, m.saved ? "" : "until you close the app"].filter(Boolean).join(" · ") })),
    ...LOCAL_MODELS.map((m) => ({ id: m.id, name: m.name.split(" ·")[0]!, bytes: m.mb * 1e6, mine: false, here: s.cached.includes(m.id), saved: true, meta: `${fmtBytes(m.mb * 1e6)} · ${m.note}` })),
  ].filter((r) => !query || `${r.name} ${r.meta}`.toLowerCase().includes(query.toLowerCase()));
  rows.sort((a, b) => Number(b.here) - Number(a.here) || Number(b.mine) - Number(a.mine));
  const busy = s.phase === "downloading" || s.phase === "loading";

  const load = async (r: Row) => {
    s.setModel(r.id);
    pick(ONDEVICE_ID);
    try {
      await ensureLocalModel(r.id);
      toast(`${r.name} is loaded. It now does the AI work, on this device`, "success");
    } catch (e) {
      const msg = String(e instanceof Error ? e.message : e);
      if (msg !== "cancelled") toast(`Couldn't load ${r.name}: ${msg.slice(0, 160)}`, "error");
    }
  };
  const add = async (f: File | undefined) => {
    if (!f) return;
    try {
      const { model, note } = await addGgufFile(f);
      pick(ONDEVICE_ID);
      toast(note ? `${model.name} added. ${note}` : `${model.name} is on this device. Press Load to start it`, note ? "info" : "success");
    } catch (e) { const msg = String(e instanceof Error ? e.message : e); if (msg !== "cancelled") toast(msg.slice(0, 220), "error"); }
  };
  const addFromLink = async () => {
    const url = (link ?? "").trim();
    if (!url) return;
    setLink(null);
    try { const m = await addGgufLink(url); pick(ONDEVICE_ID); toast(`${m.name} is on this device. Press Load to start it`, "success"); }
    catch (e) { const msg = String(e instanceof Error ? e.message : e); if (msg !== "cancelled") { toast(msg.slice(0, 240), "error"); setLink(url); } }
  };

  return (
    <div className="lm">
      {s.crashed && (
        <div className="lm-note warn" role="status">The app closed while loading <b>{s.crashed}</b>. If it closed by itself, that model needs more memory than this device allows: try a smaller one, or a smaller context below.
          <button className="icon-btn" aria-label="Dismiss" onClick={() => useOnDevice.setState({ crashed: "" })}><Icon name="close" size={13} /></button></div>
      )}
      <div className="row wrap" style={{ gap: 6 }}>
        {/* no `accept`: iOS greys out files whose type it doesn't know, which is every .gguf */}
        <input ref={file} type="file" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void add(f); }} />
        <button className="btn small primary" disabled={!!s.importing} onClick={() => file.current?.click()}><Icon name="plus" size={13} /> Add .gguf file</button>
        <button className={`btn small ${link !== null ? "on" : ""}`} disabled={!!s.importing} onClick={() => setLink(link === null ? "" : null)}>From a link</button>
      </div>
      {link !== null && (
        <div className="row" style={{ gap: 6, marginTop: 6 }}>
          <input className="bk-input" style={{ flex: 1 }} value={link} autoCapitalize="off" autoCorrect="off" spellCheck={false} inputMode="url" placeholder="https://huggingface.co/…/model-Q4_K_M.gguf" aria-label="Link to a .gguf file"
            onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void addFromLink(); }} />
          <button className="btn small" disabled={!link.trim()} onClick={() => void addFromLink()}>Download</button>
        </div>
      )}
      {s.importing && (
        <div className="lm-note">
          <div className="row"><span className="grow ellipsis">Adding {s.importing.name}…</span><button className="btn small ghost" onClick={cancelImport}>Cancel</button></div>
          <div className="progress"><div className="fill" style={{ width: `${s.importing.total ? Math.round((s.importing.loaded / s.importing.total) * 100) : 4}%` }} /></div>
          <span className="small faint">{fmtBytes(s.importing.loaded)}{s.importing.total ? ` of ${fmtBytes(s.importing.total)}` : ""} · keep the app open</span>
        </div>
      )}

      <div className="bk-list" role="group" aria-label="Models on this device">
        {rows.map((r) => {
          const loaded = s.loadedId === r.id;
          const picked = s.modelId === r.id && choice === ONDEVICE_ID;
          const working = busy && s.modelId === r.id;
          const fit = fitAdvice(r.bytes, isPhone());
          return (
            <div key={r.id} className={`bk-row ${picked ? "on" : ""}`}>
              <button className="bk-main" aria-pressed={picked} disabled={busy && !working} onClick={() => { if (r.here) { s.setModel(r.id); pick(ONDEVICE_ID); } else void load(r); }}>
                <span className="bk-name">{loaded && <span className="bk-dot" title="In memory" />}{r.name}{r.mine && <span className="pill">yours</span>}{picked && <Icon name="check" size={14} />}</span>
                <span className="bk-meta">{working ? (s.phase === "loading" ? "Loading into memory…" : `Downloading ${Math.round(s.progress * 100)}%`) : loaded ? `Loaded · ${s.gpu ? "GPU" : "CPU"} · ${s.loadedCtx} token context` : r.meta}</span>
                {!loaded && !working && fit.level !== "ok" && <span className={`bk-meta ${fit.level === "big" ? "caution" : ""}`}>{fit.text}</span>}
                {working && <span className="progress"><span className={`fill ${s.phase === "loading" ? "pulse" : ""}`} style={{ width: s.phase === "loading" ? "100%" : `${Math.round(s.progress * 100)}%`, display: "block" }} /></span>}
              </button>
              {working
                ? <button className="btn small" onClick={() => void unloadLocalModel()}>Cancel</button>
                : loaded
                  ? <button className="btn small" onClick={() => { void unloadLocalModel(); toast(`${r.name} unloaded: its memory is free again`); }}>Unload</button>
                  : <button className={`btn small ${r.here ? "primary" : ""}`} disabled={busy} onClick={() => void load(r)}>{r.here ? "Load" : "Get"}</button>}
              {r.here && !working && (sure === r.id
                ? <button className="btn small danger" onClick={() => { setSure(""); void removeCached(r.id); }}>Delete?</button>
                : <button className="icon-btn" aria-label={`Delete ${r.name} from this device`} title="Delete from this device" onClick={() => { setSure(r.id); setTimeout(() => setSure((x) => (x === r.id ? "" : x)), 4000); }}><Icon name="trash" size={14} /></button>)}
            </div>
          );
        })}
        {(s.nano === "available" || s.nano === "downloadable" || s.nano === "downloading") && !query && (
          <div className={`bk-row ${choice === NANO_ID ? "on" : ""}`}>
            <button className="bk-main" aria-pressed={choice === NANO_ID} disabled={s.nano !== "available"} onClick={() => pick(NANO_ID)}>
              <span className="bk-name">Gemini Nano{choice === NANO_ID && <Icon name="check" size={14} />}</span>
              <span className="bk-meta">{s.nano === "downloading" ? `Chrome is downloading it… ${Math.round(s.nanoProgress * 100)}%` : "Built into this Chrome"}</span>
            </button>
            {s.nano === "downloadable" && <button className="btn small" onClick={() => void nanoDownload()}>Get</button>}
          </div>
        )}
      </div>
      {s.phase === "error" && s.err && <div className="lm-note err" role="alert">{s.err}</div>}

      <details className="lm-opts">
        <summary className="small dim">Memory and speed</summary>
        <div className="row wrap" style={{ gap: 10, marginTop: 6 }}>
          <label className="small dim row">Context
            <select className="sel" value={s.ctx} onChange={(e) => s.setCtx(Number(e.target.value))} aria-label="Context size">
              {CTX_SIZES.map((n) => <option key={n} value={n}>{n} tokens{n === 2048 ? " (least memory)" : ""}</option>)}
            </select></label>
          <label className="small dim row"><input type="checkbox" checked={s.cpuOnly} onChange={(e) => s.setCpuOnly(e.target.checked)} /> CPU only (slower, steadier)</label>
          {s.loadedId && !s.cpuOnly && s.loadedCtx !== s.ctx && <span className="small faint">Unload and load again to apply.</span>}
        </div>
        <p className="small faint" style={{ margin: "6px 0 0" }}>
          {isIOS() && !standalone() ? "On iPhone, the home-screen app keeps its own files: add PulseForge to your home screen first, then add models inside that app. " : ""}
          Models stay on this device and work offline once loaded. {isPhone() ? "On a phone, instruct models of 0.3 to 1.5B parameters at Q4 work best." : ""}
        </p>
      </details>
    </div>
  );
}
