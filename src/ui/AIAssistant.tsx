/** AI Production Assistant: provider setup, compose (structured songs), edit plans
 * (preview → accept/reject), analysis, lyrics, mix suggestions, Reversible Autopilot. */
import { useEffect, useRef, useState } from "react";
import { beforeSweep, useStudio, pickFields } from "../state/store";
import { api, type ProviderInfo } from "../api";
import { projectSummary, songStructure, insertComposition, type InsertOptions } from "../state/composition";
import type { Composition } from "../../shared/composition";
import type { EditPlan } from "../../shared/commands";
import { applyPulseTune } from "./PulseTune";
import { useChatDraft, type ChatMode } from "../ai/chat-draft";
import { useProducer, errText, usesCloud } from "../ai/useProducer";
import { isClientBrain } from "../ai/ondevice";
import { useBrain, useModels } from "../ai/models";
import { BrainButton } from "./BrainPicker";
import { detectAudioRequest } from "../ai/generate-audio";
import { useGenerate, previewAsset, placeOnSong, stopPreview, type GeneratedAssetInfo } from "../audio/sampling";
import { useEscape } from "./shell/escape";

type Mode = ChatMode;

interface ChatMsg {
  role: "user" | "ai" | "system";
  text: string;
  composition?: Composition;
  plan?: EditPlan;
  planApplied?: boolean;
  clips?: GeneratedAssetInfo[];
}

export function AIAssistant() {
  const { project, update, dispatchMany, undo, toast, setFlags, select, setTab } = useStudio(pickFields("project", "update", "dispatchMany", "undo", "toast", "setFlags", "select", "setTab"));
  const gen = useGenerate();
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const brain = useBrain();
  const provider = brain.provider;
  const [mode, setMode] = useState<Mode>("create"); // works with or without a provider
  const [input, setInput] = useState("");
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);
  const [busy, setBusy] = useState(false);
  const [autopilot, setAutopilot] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);

  // other panels can hand off a prefilled prompt (e.g. Channel Rack "AI Continue")
  const draft = useChatDraft();
  useEffect(() => {
    if (!draft.text) return;
    setInput(draft.text);
    if (draft.mode) setMode(draft.mode);
    useChatDraft.setState({ text: "", mode: null });
  }, [draft.text, draft.mode]);
  const scrollRef = useRef<HTMLDivElement>(null);

  const refresh = () => api.providers().then((r) => setProviders(r.providers)).catch(() => setProviders([]));
  useEffect(() => { refresh(); }, []);
  useEffect(() => { scrollRef.current?.scrollTo({ top: 999999 }); }, [msgs, busy]);

  const push = (m: ChatMsg) => setMsgs((x) => [...x, m]);

  const send = async () => {
    const prompt = input.trim();
    if (!prompt || busy) return;
    // audio requests ("make me a soul loop", "give me stems", or anything in Create-audio mode) go to the
    // generator: it uses your connected AI to plan when it can, and works offline when it can't
    const audioReq = detectAudioRequest(prompt, mode === "create");
    if (audioReq) {
      setInput("");
      push({ role: "user", text: prompt });
      setBusy(true);
      const what = audioReq.output === "stems" ? "a stem pack" : audioReq.output === "loop" ? `a ${audioReq.loopBars ?? 8}-bar loop` : "a full song";
      push({ role: "system", text: `Making ${what}${audioReq.parts?.length ? ` (${audioReq.parts.join(" + ")} only)` : ""}…` });
      const clips = await gen.start({ prompt, ...audioReq });
      const st = useGenerate.getState();
      push(clips.length
        ? { role: "ai", text: `${st.lastSummary}\n${clips.length} clip${clips.length > 1 ? "s" : ""} saved to your library, tagged with tempo and key.${st.notes.length ? `\n${st.notes.slice(0, 2).join(" ")}` : ""}`, clips }
        : { role: "system", text: `⚠ ${st.error ?? "Nothing was generated"}` });
      setBusy(false);
      return;
    }
    if (!provider) { toast("Choose an AI for this, or switch to Create audio, which works offline", "info"); return useModels.getState().setOpen(true); }
    setInput("");
    push({ role: "user", text: prompt });
    setBusy(true);
    setFlags({ cloudActive: usesCloud(provider.id), aiBusy: true });
    // on Auto, a brain that doesn't answer hands over to the next one instead of ending the chat
    const ask = async <T,>(call: (id: string) => Promise<T>, can?: (p: ProviderInfo) => boolean): Promise<T> => {
      const r = await useProducer.getState().ask(call, can);
      if (r.missed.length) push({ role: "system", text: `${r.missed.join(". ")}. Answered by ${r.brain.name}.` });
      return r.value;
    };
    try {
      const summary = projectSummary(project);
      if (mode === "compose" && isClientBrain(provider.id)) {
        // a phone-sized model can't write a whole score as JSON: it plans, the producer writes the notes
        push({ role: "system", text: `${brain.model || provider.name} is planning it; PulseForge writes the notes…` });
        const run = await useProducer.getState().start({ prompt, mode: "append" });
        push(run && !run.error ? { role: "ai", text: `${run.summary}\n\nAdded after your song (undo with ⌘Z).` } : { role: "system", text: `⚠ ${run?.error ?? "The producer is already busy"}` });
      } else if (mode === "compose") {
        const { composition } = await ask((id) => api.compose(id, prompt, summary), (p) => !isClientBrain(p.id));
        push({
          role: "ai",
          text: `“${composition.title}” — ${composition.genre || "untitled genre"}, ${composition.bpm} BPM, ${composition.key} ${composition.scale}\nSections: ${composition.sections.map((s) => `${s.name} (${s.lengthBars} bars)`).join(", ")}${composition.productionNotes ? `\n\n${composition.productionNotes}` : ""}`,
          composition,
        });
      } else if (mode === "edit") {
        const { plan } = await ask((id) => api.editPlan(id, prompt, summary));
        if (autopilot) {
          const ok = await applyPlanWithAudio(plan.commands);
          push({ role: "ai", text: `${plan.title}\n${plan.explanation}\n\n⚡ Autopilot applied ${plan.commands.length} commands (undo with ⌘Z).`, plan, planApplied: ok });
        } else {
          push({ role: "ai", text: `${plan.title}\n${plan.explanation}`, plan });
        }
      } else if (mode === "lyrics") {
        const { text } = await ask((id) => api.lyrics(id, prompt, `Song context: ${project.bpm} BPM, key ${project.key} ${project.scale}. Structure:\n${songStructure(project)}`));
        push({ role: "ai", text });
      } else if (mode === "mix") {
        const { text } = await ask((id) => api.suggestMix(id, prompt, summary));
        push({ role: "ai", text: `${text}\n\n(These are starting points, not objective truths — trust your ears. Use Edit mode to have me apply any of this as an undoable plan.)` });
      } else {
        const { text } = await ask((id) => api.analyzeProject(id, prompt, summary));
        push({ role: "ai", text });
      }
    } catch (e) {
      push({ role: "system", text: `⚠ ${errText(e).slice(0, 400)}` });
    }
    setBusy(false);
    setFlags({ cloudActive: false, aiBusy: false });
  };

  /** Apply a plan's commands: pulseTune commands run async audio DSP first (each
   * produces a new asset), then everything (with resolved asset refs) dispatches. */
  const applyPlanWithAudio = async (commands: EditPlan["commands"]): Promise<boolean> => {
    const tunes = commands.filter((c) => c.type === "pulseTune");
    const rest = commands.filter((c) => c.type !== "pulseTune");
    for (const t of tunes) {
      if (t.type !== "pulseTune") continue;
      await applyPulseTune(t.assetId, { rootPc: t.rootPc, scaleName: t.scaleName, strength: t.strength, retuneMs: t.retuneMs, humanize: t.humanize });
    }
    if (tunes.length) toast(`PulseTune created ${tunes.length} tuned asset(s) — originals untouched`, "success");
    return rest.length ? dispatchMany(rest, "the AI's edit plan") : true;
  };

  const applyPlan = async (i: number) => {
    const m = msgs[i];
    if (!m?.plan) return;
    try {
      const ok = await applyPlanWithAudio(m.plan.commands);
      if (ok) {
        setMsgs((x) => x.map((mm, j) => (j === i ? { ...mm, planApplied: true } : mm)));
        toast(`Applied "${m.plan.title}" — undo with ⌘Z`, "success");
      }
    } catch (e) {
      toast(`Plan failed: ${e}`, "error");
    }
  };

  const insertComp = (i: number, opts: InsertOptions) => {
    const m = msgs[i];
    if (!m?.composition) return;
    try {
      beforeSweep("adding the AI's composition");
      update((p) => insertComposition(p, m.composition!, opts));
      toast(`Inserted ${opts.mode === "full" ? "full composition" : opts.mode} — undo with ⌘Z`, "success");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  return (
    <div className="ai-pane">
      <div className="pr-toolbar">
        <BrainButton label="AI" />
        <button className="btn small" onClick={() => setSetupOpen(true)}>⚙ Setup</button>
        <div className="spacer" />
        <label className="row small dim" title="Autopilot applies edit plans immediately — still fully undoable, never deletes source audio, never spends money without the normal generation flow">
          <input type="checkbox" checked={autopilot} onChange={(e) => setAutopilot(e.target.checked)} />
          Reversible Autopilot
        </label>
        <button className="btn small" onClick={undo} title="Undo last change (incl. AI edits)">Undo last</button>
      </div>

      <div className="ai-scroll" ref={scrollRef}>
        {!msgs.length && (
          <div className="dim" style={{ maxWidth: 560 }}>
            <p><strong>AI Production Assistant.</strong> Everything here flows through validated, reversible commands — the AI can never run code or touch files, and every change lands in undo history.</p>
            <p>Modes:</p>
            <ul className="small">
              <li><strong>Compose</strong> — “write a moody 90 BPM hip-hop verse and chorus” → structured song rendered with built-in instruments</li>
              <li><strong>Edit</strong> — “make the drums quieter and add reverb to the vocals” → command plan you approve</li>
              <li><strong>Ask</strong> — project analysis & arrangement advice</li>
              <li><strong>Lyrics</strong> / <strong>Mix</strong> — words & mix suggestions</li>
            </ul>
            <p className="small faint">Pick any AI and model with the button above: your subscriptions, Ollama, or a model running on this device. Keys go in ⚙ Setup.</p>
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={`msg ${m.role === "user" ? "user" : ""}`}>
            <div className="bubble" style={m.role === "system" ? { borderColor: "var(--red)" } : undefined}>{m.text}</div>
            {m.composition && (
              <div className="plan-card">
                <strong className="small">Insert composition:</strong>
                <div className="row" style={{ flexWrap: "wrap", gap: 5, marginTop: 6 }}>
                  <button className="btn small primary" onClick={() => insertComp(i, { mode: "full" })}>Full song</button>
                  <button className="btn small" onClick={() => insertComp(i, { mode: "alternate", applyTempo: false })}>As alternate (append)</button>
                  <button className="btn small" onClick={() => insertComp(i, { mode: "drums-only" })}>Drums only</button>
                  <button className="btn small" onClick={() => insertComp(i, { mode: "notes-only" })}>Notes only</button>
                  {m.composition.sections.map((s) => (
                    <button key={s.name} className="btn small" onClick={() => insertComp(i, { mode: "sections", sectionNames: [s.name], applyTempo: false })}>+ {s.name}</button>
                  ))}
                  {project.patterns.length > 0 && (
                    <select className="sel" value="" onChange={(e) => {
                      if (e.target.value) insertComp(i, { mode: "replace-pattern", replacePatternId: e.target.value, sectionNames: [m.composition!.sections[0]!.name] });
                      e.target.value = "";
                    }}>
                      <option value="">replace pattern…</option>
                      {project.patterns.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  )}
                </div>
                {m.composition.sections.some((s) => s.lyrics) && (
                  <details style={{ marginTop: 6 }}>
                    <summary className="small dim">Lyrics</summary>
                    <pre className="small" style={{ whiteSpace: "pre-wrap" }}>{m.composition.sections.map((s) => `[${s.name}]\n${s.lyrics}${s.adLibs.length ? `\n(ad-libs: ${s.adLibs.join(", ")})` : ""}`).join("\n\n")}</pre>
                  </details>
                )}
              </div>
            )}
            {m.clips && (
              <div className="plan-card">
                {m.clips.map((c) => (
                  <div key={c.assetId} className="row wrap" style={{ padding: "3px 0" }}>
                    <span className="small" style={{ flex: 1, minWidth: 160 }}><b>{c.role === "song" ? "Full song" : c.role === "loop" ? "Loop" : `${c.role} stem`}</b> <span className="faint">{c.bpm} BPM · {c.key}</span></span>
                    <button className="btn small" onClick={() => { const a = useStudio.getState().project.assets.find((x) => x.id === c.assetId); if (a) void previewAsset(a); }}>▶</button>
                    <button className="btn small" onClick={stopPreview}>■</button>
                    <button className="btn small" onClick={() => { select({ assetId: c.assetId }); setTab("audio-editor"); }}>Chop it</button>
                    <button className="btn small" onClick={() => { placeOnSong(c.assetId); toast("Placed on the Song", "success"); }}>Add to song</button>
                  </div>
                ))}
              </div>
            )}
            {m.plan && (
              <div className="plan-card">
                <strong className="small">{m.plan.commands.length} commands{m.planApplied ? " — applied ✓" : ""}</strong>
                {m.plan.commands.slice(0, 20).map((c, j) => (
                  <div key={j} className="cmd">{JSON.stringify(c).slice(0, 110)}</div>
                ))}
                {m.plan.commands.length > 20 && <div className="cmd">… {m.plan.commands.length - 20} more</div>}
                {!m.planApplied && (
                  <div className="row" style={{ marginTop: 6 }}>
                    <button className="btn small primary" onClick={() => applyPlan(i)}>Accept & apply</button>
                    <button className="btn small" onClick={() => setMsgs((x) => x.map((mm, j) => (j === i ? { ...mm, plan: undefined } : mm)))}>Reject</button>
                    <span className="faint small">applies atomically; ⌘Z reverts</span>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
        {busy && <div className="dim small">thinking…</div>}
      </div>

      <div className="ai-composer-bar">
        <select className="sel" value={mode} onChange={(e) => setMode(e.target.value as Mode)} aria-label="Assistant mode">
          <option value="create">Create audio</option>
          <option value="compose">Compose</option>
          <option value="edit">Edit</option>
          <option value="ask">Ask</option>
          <option value="lyrics">Lyrics</option>
          <option value="mix">Mix</option>
        </select>
        <textarea
          placeholder={mode === "create" ? "Describe a song, loop or stems: “dark trap song”, “drumless soul loop”, “afrobeats stems”…" : mode === "compose" ? "Describe the song or section to compose…" : mode === "edit" ? "Describe the change to make…" : "Ask about your project…"}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
        />
        <button className="btn primary" disabled={busy || !input.trim()} onClick={send}>Send</button>
      </div>

      {setupOpen && <ProviderSetup providers={providers} onClose={() => { setSetupOpen(false); refresh(); void useProducer.getState().refreshProviders(); }} />}
    </div>
  );
}

export function ProviderSetup({ providers, onClose }: { providers: ProviderInfo[]; onClose: () => void }) {
  const toast = useStudio((s) => s.toast);
  const [sel, setSel] = useState(providers[0]?.id ?? "");
  const [key, setKey] = useState("");
  const [config, setConfig] = useState<Record<string, string>>({});
  const [testResult, setTestResult] = useState("");
  useEscape(onClose);
  const p = providers.find((x) => x.id === sel);

  useEffect(() => { setConfig({ ...p?.config, ...(p && p.kind === "text" && useModels.getState().chosen[p.id] ? { model: useModels.getState().chosen[p.id]! } : {}) }); setTestResult(""); setKey(""); }, [sel, p]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ minWidth: 520 }}>
        <h2>AI Providers</h2>
        <p className="dim small">Keys are stored by the local backend (~/.pulseforge, chmod 600) or via environment variables — they never enter the frontend or your project files.</p>
        <div className="field"><label>Provider</label>
          <select value={sel} onChange={(e) => setSel(e.target.value)}>
            {providers.map((x) => <option key={x.id} value={x.id}>{x.name} {x.configured ? "✓" : ""}</option>)}
          </select></div>
        {p && (
          <>
            <p className="small dim">Capabilities: {p.capabilities.length ? p.capabilities.join(", ") : "manual import workflow only"}</p>
            {p.hint && <p className="small">{p.hint}</p>}
            {p.signupUrl && <p className="small"><a href={p.signupUrl} target="_blank" rel="noopener noreferrer">{p.tier === "free-key" ? "Get a free key ↗" : p.optionalKey ? "Get an optional free token ↗" : "Provider site ↗"}</a></p>}
            {(p.needsKey || p.optionalKey) && (
              <div className="field"><label>{p.optionalKey ? "Optional token" : "API key"} {p.hasKey ? "(already set — enter to replace, blank to clear)" : ""}</label>
                <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-…" /></div>
            )}
            {p.configFields.map((f) => (
              <div className="field" key={f}><label>{f}</label>
                <input value={config[f] ?? ""} onChange={(e) => setConfig({ ...config, [f]: e.target.value })}
                  list={f === "model" && p.models?.length ? `pf-models-${p.id}` : undefined}
                  placeholder={f === "baseUrl" ? "https://…" : f === "model" && p.models?.length ? p.models[0] : ""} /></div>
            ))}
            {p.models?.length ? <datalist id={`pf-models-${p.id}`}>{p.models.map((m) => <option key={m} value={m} />)}</datalist> : null}
            <div className="row">
              <button className="btn primary" onClick={async () => {
                try {
                  if ((p.needsKey || p.optionalKey) && (key || p.hasKey)) { if (key) await api.setSecret(p.id, key); }
                  if (p.configFields.length) await api.setConfig(p.id, config);
                  if (p.kind === "text" && p.configFields.includes("model")) useModels.getState().setModel(p.id, config.model ?? ""); // the picker and this box agree
                  toast("Provider saved", "success");
                } catch (e) { toast(String(e), "error"); }
              }}>Save</button>
              <button className="btn" onClick={async () => {
                setTestResult("testing…");
                try {
                  const r = await api.testProvider(p.id);
                  setTestResult(`${r.ok ? "✓" : "✗"} ${r.message}${r.models?.length ? ` · models: ${r.models.slice(0, 6).join(", ")}…` : ""}`);
                } catch (e) { setTestResult(`✗ ${e}`); }
              }}>Test connection</button>
            </div>
            {testResult && <p className="small mono" style={{ marginTop: 8 }}>{testResult}</p>}
          </>
        )}
        <div className="row end"><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
