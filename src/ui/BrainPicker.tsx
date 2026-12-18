/**
 * Pick the AI: provider and model together, from anywhere. <BrainButton/> shows what's in use and
 * opens one shared sheet; <BrainPicker/> is that sheet (mounted once in App).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { api, isPageLocal, serverMode, type ModelInfo, type ProviderInfo } from "../api";
import { matches, modelLabel, modelMeta, primeBrains, shortModel, useBrain, useModels } from "../ai/models";
import { isClaudeArtifactHost, CLAUDE_SUB_ID, useClaudeHost } from "../ai/claude-host";
import { isClientBrain, isPhone } from "../ai/ondevice";
import { isLocalServer, localServerOn, localServerUrl, setLocalServer, type LocalServerId } from "../ai/local-servers";
import { useProducer } from "../ai/useProducer";
import { useStudio } from "../state/store";
import { fmtBytes } from "../../shared/gguf";
import { LocalModels } from "./LocalModels";
import { Portal } from "./shell/Portal";
import { Icon } from "./shell/Icons";

/** "✦ Ollama · qwen3:8b ▾" — what does the AI work, and the way to change it. */
export function BrainButton({ className = "btn small", label }: { className?: string; label?: string }) {
  const b = useBrain();
  const setOpen = useModels((s) => s.setOpen);
  useEffect(primeBrains, []);
  const text = `${b.auto && b.provider ? "Auto · " : ""}${b.name}`;
  return (
    <button className={`${className} brain-btn`} onClick={() => setOpen(true)} aria-haspopup="dialog" title={`AI: ${text}${b.model ? ` · ${b.model}` : ""}. Click to choose the AI and model`}>
      <Icon name="sparkles" size={13} />
      {label && <span className="dim">{label}</span>}
      <span className="ellipsis">{text}{b.model && <b> · {shortModel(b.model)}</b>}</span>
      <Icon name="chevronDown" size={12} />
    </button>
  );
}

export function BrainPicker() {
  const open = useModels((s) => s.open);
  return open ? <Sheet /> : null;
}

const GROUPS: Array<{ id: string; title: string; has: (p: ProviderInfo) => boolean }> = [
  { id: "local", title: "On your computer", has: (p) => isLocalServer(p.id) },
  { id: "device", title: "In this app", has: (p) => isClientBrain(p.id) },
  { id: "subs", title: "Your subscriptions", has: (p) => p.id.startsWith("cli-") || p.id === CLAUDE_SUB_ID },
  { id: "keys", title: "Your keys", has: (p) => !p.id.startsWith("cli-") && p.id !== CLAUDE_SUB_ID && !isLocalServer(p.id) && p.tier !== "keyless" && !isClientBrain(p.id) },
  { id: "free", title: "Free, no key", has: (p) => p.tier === "keyless" },
];

function Sheet() {
  const { setOpen, load, pick } = useModels();
  const { choice, providers, refreshProviders } = useProducer();
  const setTab = useStudio((s) => s.setTab);
  const [q, setQ] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const close = () => setOpen(false);

  useEffect(() => {
    void refreshProviders();
    if (!isPhone()) search.current?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [refreshProviders, setOpen]);

  const configured = useMemo(() => providers.filter((p) => p.configured || isLocalServer(p.id)), [providers]);
  const missing = useMemo(() => providers.filter((p) => !p.configured && !isLocalServer(p.id) && !isClientBrain(p.id)), [providers]);
  // searching looks through every connected provider's models, so fetch the lists once
  const searching = q.trim().length > 1;
  useEffect(() => { if (searching) for (const p of configured) if (!isClientBrain(p.id)) void load(p.id); }, [searching, configured, load]);

  // phones lead with what runs on the phone; a computer leads with what runs on the computer
  const groups = useMemo(() => {
    const deviceFirst = serverMode === "serverless" || isPhone();
    return [...GROUPS].sort((a, b) => (deviceFirst ? Number(b.id === "device") - Number(a.id === "device") : 0));
  }, []);

  return (
    <Portal>
      <div className="modal-backdrop bk-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
        <div className="modal bk-sheet" role="dialog" aria-modal="true" aria-label="Choose the AI and model">
          <div className="bk-top">
            <div className="row"><h2 style={{ margin: 0 }}>Choose your AI</h2><div className="spacer" />
              <button className="icon-btn" title="Look again for models" aria-label="Refresh" onClick={() => { void refreshProviders(); for (const id of Object.keys(useModels.getState().lists)) void load(id, true); }}><Icon name="loop" size={15} /></button>
              <button className="icon-btn" onClick={close} aria-label="Close"><Icon name="close" /></button></div>
            <input ref={search} className="bk-input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search providers and models…" aria-label="Search providers and models" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
          </div>
          {!searching && (
            <div className="bk-list">
              <Simple on={choice === "auto"} name="Auto" meta="The best AI you have connected, falling back when one is busy" onPick={() => pick("auto")} />
              <Simple on={choice === "offline"} name="Offline producer" meta="No AI: PulseForge's own genre engine" onPick={() => pick("offline")} />
            </div>
          )}
          {groups.map((g) => {
            const list = configured.filter(g.has);
            if (g.id === "device") {
              if (isClaudeArtifactHost()) return null;
              return <section key={g.id}><h3 className="section">{isPhone() ? "On this device" : g.title}</h3><LocalModels query={searching ? q.trim() : ""} /></section>;
            }
            if (!list.length) return null;
            return <section key={g.id}><h3 className="section">{g.title}</h3>{list.map((p) => <Provider key={p.id} p={p} q={searching ? q.trim() : ""} />)}</section>;
          })}
          {!searching && missing.length > 0 && (
            <section>
              <h3 className="section">Not connected yet</h3>
              <p className="small dim" style={{ margin: "0 0 8px" }}>{missing.slice(0, 7).map((p) => p.name).join(", ")}{missing.length > 7 ? ` and ${missing.length - 7} more` : ""}</p>
              <button className="btn small" onClick={() => { close(); setTab("connections"); }}><Icon name="plug" size={13} /> Connect another AI</button>
            </section>
          )}
        </div>
      </div>
    </Portal>
  );
}

function Simple({ on, name, meta, onPick }: { on: boolean; name: string; meta: string; onPick: () => void }) {
  return (
    <div className={`bk-row ${on ? "on" : ""}`}>
      <button className="bk-main" aria-pressed={on} onClick={onPick}><span className="bk-name">{name}{on && <Icon name="check" size={14} />}</span><span className="bk-meta">{meta}</span></button>
    </div>
  );
}

const SHOWN = 12;

function Provider({ p, q }: { p: ProviderInfo; q: string }) {
  const { lists, chosen, load, pick } = useModels();
  const choice = useProducer((s) => s.choice);
  const failed = useProducer((s) => s.failed[p.id]);
  const claudeModel = useClaudeHost((s) => s.model);
  const local = isLocalServer(p.id);
  const [toggled, setOpen] = useState<boolean | null>(null);
  const [all, setAll] = useState(false);
  const [custom, setCustom] = useState("");
  const needsAddress = local && isPageLocal(p.id) && !localServerOn(p.id as LocalServerId);
  const l = lists[p.id];
  const down = local && !needsAddress && !!l && !l.loading && l.source !== "live";
  const open = toggled ?? (choice === p.id || p.id === CLAUDE_SUB_ID || (local && !needsAddress && !down));
  const expanded = open || !!q;
  useEffect(() => { if ((expanded || local) && !needsAddress) void load(p.id); }, [expanded, local, needsAddress, p.id, load]);

  const models = l?.models ?? [];
  const named = matches(q, p.name);
  const found = q && !named ? models.filter((m) => matches(q, m.id, m.label, p.name)) : models;
  if (q && !named && !found.length) return null;
  const current = p.id === CLAUDE_SUB_ID ? claudeModel : chosen[p.id] ?? "";
  const using = choice === p.id;
  const shown = all || found.length <= SHOWN + 2 ? found : found.slice(0, SHOWN);
  const label = modelLabel(p, chosen);
  const appName = p.id === "ollama" ? "Ollama" : "LM Studio";
  const status = l?.loading && !models.length ? "checking…" : down ? "not running" : failed ? "didn't answer last time" : "";

  return (
    <div className={`bk-prov ${using ? "on" : ""}`}>
      <div className="bk-row bk-head">
        <button className="bk-main" aria-pressed={using} onClick={() => { if (needsAddress) setOpen(true); else pick(p.id); }}>
          <span className="bk-name">{p.name}{using && <Icon name="check" size={14} />}{status && <span className="pill warn" title={failed ?? l?.message}>{status}</span>}</span>
          <span className="bk-meta">{down && !isPageLocal(p.id) ? `Start ${appName} on this computer to use it` : label ? `Model: ${label}` : needsAddress ? "Connect it to use your own models" : local ? "Pick a model below" : "Default model"}</span>
        </button>
        <button className="btn small ghost" aria-expanded={expanded} onClick={() => setOpen(!expanded)}>Models <Icon name="chevronDown" size={12} style={{ transform: expanded ? "rotate(180deg)" : undefined }} /></button>
      </div>
      {expanded && (
        <div className="bk-models">
          {isPageLocal(p.id) && <LocalServerAddress id={p.id as LocalServerId} onDone={() => { void useProducer.getState().refreshProviders(); void load(p.id, true); }} />}
          {l?.loading && !models.length && <p className="small dim">Looking for models…</p>}
          {l?.message && !needsAddress && <p className="small warn-text">{down && !isPageLocal(p.id) ? `${appName} isn't answering. Start it, then press refresh at the top.` : l.message}</p>}
          {!needsAddress && !(down && !isPageLocal(p.id)) && (
            <div role="group" aria-label={`${p.name} models`}>
              {!q && !local && p.id !== CLAUDE_SUB_ID && <ModelRow on={using && !current} name="Default" meta="Let the provider choose" onPick={() => pick(p.id, "")} />}
              {shown.map((m) => (
                <ModelRow key={m.id} m={m} on={using && current === m.id} chosen={current === m.id} name={m.id} meta={modelMeta(m, fmtBytes)} onPick={() => pick(p.id, m.id)}
                  extra={p.id === "ollama" ? <OllamaLoad m={m} /> : null} />
              ))}
              {shown.length < found.length && <button className="btn small ghost" onClick={() => setAll(true)}>Show all {found.length}</button>}
              {current && !models.some((m) => m.id === current) && !q && <ModelRow on={using} name={current} meta="Typed by you" onPick={() => pick(p.id, current)} />}
              {!l?.loading && !models.length && !q && local && !l?.message && <p className="small dim">No models yet. {p.id === "ollama" ? "Pull one in Terminal, for example: ollama pull qwen3:4b" : "Download one in LM Studio."}</p>}
              {!q && p.id !== CLAUDE_SUB_ID && (
                <form className="row bk-custom" onSubmit={(e) => { e.preventDefault(); if (custom.trim()) { pick(p.id, custom.trim()); setCustom(""); } }}>
                  <input className="bk-input" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder={local ? "or type a model name" : "or type any model id"} aria-label={`Type a model id for ${p.name}`} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
                  <button className="btn small" disabled={!custom.trim()}>Use</button>
                </form>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ModelRow({ m, on, chosen, name, meta, onPick, extra }: { m?: ModelInfo; on: boolean; chosen?: boolean; name: string; meta: string; onPick: () => void; extra?: React.ReactNode }) {
  return (
    <div className={`bk-row bk-model ${on ? "on" : ""}`}>
      <button className="bk-main" aria-pressed={on} onClick={onPick}>
        <span className="bk-name">{m?.loaded && <span className="bk-dot" title="In memory now" />}{name}{(on || chosen) && <Icon name="check" size={14} style={on ? undefined : { opacity: 0.4 }} />}</span>
        {meta && <span className="bk-meta">{meta}</span>}
      </button>
      {extra}
    </div>
  );
}

/** Put an Ollama model in memory now, so the first beat doesn't wait for it. */
function OllamaLoad({ m }: { m: ModelInfo }) {
  const toast = useStudio((s) => s.toast);
  const [busy, setBusy] = useState(false);
  return (
    <button className="btn small ghost" disabled={busy} onClick={async () => {
      setBusy(true);
      try { await api.setOllamaLoaded(m.id, !m.loaded); await useModels.getState().load("ollama", true); }
      catch (e) { toast(`Ollama: ${String(e instanceof Error ? e.message : e).slice(0, 160)}`, "error"); }
      setBusy(false);
    }}>{busy ? "…" : m.loaded ? "Unload" : "Load"}</button>
  );
}

/** Hosted app: where your own Ollama / LM Studio is. */
function LocalServerAddress({ id, onDone }: { id: LocalServerId; onDone: () => void }) {
  const on = localServerOn(id);
  const [url, setUrl] = useState(localServerUrl(id));
  const [edit, setEdit] = useState(!on);
  if (on && !edit) {
    return <p className="small faint row" style={{ margin: "2px 0 6px" }}><span className="ellipsis">{localServerUrl(id)}</span><button className="btn small ghost" onClick={() => setEdit(true)}>Change</button><button className="btn small ghost" onClick={() => { setLocalServer(id, null); setEdit(true); onDone(); }}>Disconnect</button></p>;
  }
  return (
    <>
      <form className="row bk-custom" onSubmit={(e) => { e.preventDefault(); setLocalServer(id, url); setUrl(localServerUrl(id)); setEdit(false); onDone(); }}>
        <input className="bk-input" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Address" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        <button className="btn small primary">Connect</button>
      </form>
      <p className="small faint" style={{ margin: "4px 0 0" }}>
        {id === "ollama"
          ? isPhone()
            ? "Your phone can use the Ollama on your computer through an https address (for example Tailscale Serve), with this site allowed in OLLAMA_ORIGINS."
            : <>Uses the Ollama on this computer, straight from your browser. Ollama must allow this site: run <code>launchctl setenv OLLAMA_ORIGINS "{location.origin}"</code> in Terminal, then reopen Ollama.</>
          : "In LM Studio → Developer, start the server and turn on “Enable CORS”."}
      </p>
    </>
  );
}

/** Model (and voice) for an audio provider, remembered like the rest. */
export function AudioModelPicker({ provider, kind, voice, onVoice }: { provider: ProviderInfo; kind: "sound" | "music" | "speech"; voice: string; onVoice: (id: string) => void }) {
  const { chosen, setModel } = useModels();
  const [voices, setVoices] = useState<Array<{ id: string; name: string; note?: string }> | null>(null);
  const [msg, setMsg] = useState("");
  const hasVoices = provider.id === "elevenlabs" || provider.id === "fish-audio";
  useEffect(() => {
    setVoices(null); setMsg("");
    if (!hasVoices || kind !== "speech" || !provider.configured) return;
    let on = true;
    api.voices(provider.id).then((r) => on && setVoices(r.voices)).catch((e) => on && setMsg(String(e instanceof Error ? e.message : e).slice(0, 140)));
    return () => { on = false; };
  }, [provider.id, provider.configured, kind, hasVoices]);
  // ElevenLabs lists speech and music models together
  const models = (provider.models ?? []).filter((m) => provider.id !== "elevenlabs" || (kind === "music" ? m.startsWith("music_") : m.startsWith("eleven_") && m.startsWith("eleven_text_to_sound") === (kind === "sound")));
  const key = `${provider.id}:${kind}`;
  return (
    <>
      {models.length > 0 && (
        <label className="small dim row">Model
          <select className="sel" value={chosen[key] ?? ""} onChange={(e) => setModel(key, e.target.value)} aria-label="Audio model">
            <option value="">Default</option>{models.map((m) => <option key={m} value={m}>{m}</option>)}
          </select></label>
      )}
      {hasVoices && kind === "speech" && (voices
        ? <label className="small dim row">Voice
            <select className="sel" style={{ maxWidth: 200 }} value={voice} onChange={(e) => onVoice(e.target.value)} aria-label="Voice">
              <option value="">Default</option>{voices.map((v) => <option key={v.id} value={v.id}>{v.name}{v.note ? ` (${v.note})` : ""}</option>)}
            </select></label>
        : msg ? <span className="small faint" title={msg}>Voices unavailable</span> : <span className="small faint">Loading voices…</span>)}
    </>
  );
}
