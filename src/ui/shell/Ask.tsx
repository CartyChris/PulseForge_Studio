/** Ask for one name or number in a small window. The browser's own prompt() doesn't exist in the desktop app, looks like
 *  an error in the web one, and can't be styled for a phone. Resolves to null when it is cancelled or left empty. */
import { useState } from "react";
import { create } from "zustand";
import { Portal } from "./Portal";
import { useEscape } from "./escape";

interface Question { title: string; initial: string; hint?: string; number?: boolean; done: (answer: string | null) => void }
const useAsk = create<{ now: Question | null }>(() => ({ now: null }));

function ask(q: Omit<Question, "done">): Promise<string | null> {
  useAsk.getState().now?.done(null);
  return new Promise((done) => useAsk.setState({ now: { ...q, done } }));
}
export const askText = (title: string, initial = "", hint?: string): Promise<string | null> => ask({ title, initial, hint });
export const askNumber = async (title: string, initial: number, hint?: string): Promise<number | null> => {
  const answer = await ask({ title, initial: String(initial), hint, number: true }), n = Number(answer?.replace(",", "."));
  return answer === null || !Number.isFinite(n) ? null : n;
};

function AskWindow({ q }: { q: Question }) {
  const [text, setText] = useState(q.initial);
  const [from] = useState(() => document.activeElement as HTMLElement | null);
  const finish = (answer: string | null) => {
    useAsk.setState({ now: null });
    q.done(answer?.trim() || null);
    setTimeout(() => { if (from?.isConnected && !useAsk.getState().now) from.focus(); });
  };
  useEscape(() => finish(null));
  return (
    <div className="modal-backdrop ask-back" onMouseDown={(e) => e.target === e.currentTarget && finish(null)}>
      <form className="modal ask" role="dialog" aria-modal="true" aria-label={q.title} onSubmit={(e) => { e.preventDefault(); finish(text); }} onKeyDown={(e) => { if (e.key !== "Escape") e.stopPropagation(); }}>
        <h2>{q.title}</h2>
        <div className="field">
          <input value={text} maxLength={80} aria-label={q.title} inputMode={q.number ? "decimal" : "text"} autoFocus onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} />
          {q.hint && <span className="small dim">{q.hint}</span>}
        </div>
        <div className="row end">
          <button type="button" className="btn" onClick={() => finish(null)}>Cancel</button>
          <button className="btn primary" disabled={!text.trim()}>OK</button>
        </div>
      </form>
    </div>
  );
}

export function AskHost() {
  const q = useAsk((s) => s.now);
  return q && <Portal><AskWindow key={q.title} q={q} /></Portal>;
}
