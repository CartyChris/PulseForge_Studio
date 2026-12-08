/** Inside a Claude artifact: pick which Claude model produces your beats (runs on your plan's usage). */
import { useProducer } from "../ai/useProducer";
import { CLAUDE_MODELS, CLAUDE_SUB_ID, isClaudeArtifactHost, useClaudeHost } from "../ai/claude-host";

export function ClaudeHostCard() {
  const c = useClaudeHost();
  const p = useProducer();
  if (!isClaudeArtifactHost()) return null;
  const active = p.choice === CLAUDE_SUB_ID || p.choice === "auto";
  return (
    <div className="card" style={{ padding: "12px 14px" }}>
      <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "baseline" }}>
        <b>Claude on your subscription</b>
        <span className="small dim">No API key. Each AI step uses your Claude plan's usage.</span>
        <div className="spacer" />
        <button className={`btn small ${active ? "on" : "primary"}`} onClick={() => p.setChoice(CLAUDE_SUB_ID)}>{active ? "✓ Planning beats" : "Use for beats"}</button>
      </div>
      <div role="radiogroup" aria-label="Claude model" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))", gap: 8, marginTop: 10 }}>
        {CLAUDE_MODELS.map((m) => (
          <button key={m.id} role="radio" aria-checked={c.model === m.id} className={`btn ${c.model === m.id ? "on" : ""}`}
            style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", textAlign: "left", minHeight: 56, padding: "8px 10px", whiteSpace: "normal" }}
            onClick={() => c.setModel(m.id)}>
            <b>{c.model === m.id ? "● " : ""}{m.label}</b>
            <span className="small dim">{m.blurb}</span>
          </button>
        ))}
      </div>
      <p className="small dim" style={{ margin: "8px 0 0" }} aria-live="polite">
        {c.status === "thinking" ? "Claude is thinking…"
          : c.status === "error" ? c.error
          : c.calls ? `Last answer: ${c.lastApplied} in ${((c.lastMs ?? 0) / 1000).toFixed(1)} s · ${c.calls} call${c.calls === 1 ? "" : "s"} this visit`
          : "The first AI step asks you to allow this artifact to use Claude."}
      </p>
    </div>
  );
}
