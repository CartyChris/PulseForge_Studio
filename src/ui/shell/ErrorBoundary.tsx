/**
 * Page-level error boundary: a crash inside one page (or a lazy page that failed to download)
 * shows a recovery card instead of blanking the whole studio. The project, transport and other
 * pages keep working; "Try again" remounts the page, "Go Home" leaves it. A page that didn't download can't be
 * asked for twice (the failure is remembered), so there "Try again" saves the song and reloads the studio on that page.
 */
import { Component, type ErrorInfo, type ReactNode } from "react";
import { flushAutosave, isAutosavePending, reopenOn, useStudio } from "../../state/store";
import { Icon } from "./Icons";

interface Props { children: ReactNode; label: string; onHome?: () => void }
interface State { error: Error | null; attempt: number; busy?: boolean; note?: string }

/** every browser words a failed download its own way */
const DOWNLOAD = /dynamically imported module|Importing a module script failed|Unable to preload|Loading chunk|Failed to fetch|JavaScript MIME type|expected expression, got '<'/i;

export class PageBoundary extends Component<Props, State> {
  state: State = { error: null, attempt: 0 };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[pulseforge] the ${this.props.label} page crashed`, error, info.componentStack);
  }

  /** Save, make sure the studio can be reached (a reload with no connection would lose the page itself), reload. */
  private async reload(): Promise<void> {
    this.setState({ busy: true, note: undefined });
    const stay = (note: string) => this.setState({ busy: false, note });
    await flushAutosave();
    if (isAutosavePending()) return stay("Your latest edits couldn't be saved yet, so nothing was reloaded. Make some room on this device, then try again.");
    try {
      if (!(await fetch(import.meta.env.BASE_URL, { cache: "no-store" })).ok) throw new Error();
    } catch { return stay("Still no connection. Everything already open keeps working."); }
    reopenOn(useStudio.getState().tab);
    location.reload();
  }

  render(): ReactNode {
    const { error, attempt, busy, note } = this.state;
    if (!error) return <div key={attempt} style={{ display: "contents" }}>{this.props.children}</div>;
    const chunk = DOWNLOAD.test(error.message);
    return (
      <div className="page-crash" role="alert">
        <div className="page-crash-card">
          <span className="page-crash-ico"><Icon name="alert" size={22} /></span>
          <h2>{chunk ? `${this.props.label} couldn't load` : `${this.props.label} hit a problem`}</h2>
          <p className="dim">
            {chunk
              ? note ?? "Part of the app didn't download. Check your connection and try again. Your song is saved first."
              : "Your project is safe: it autosaves, and everything else keeps working. Try the page again, or head Home."}
          </p>
          <pre className="page-crash-msg">{error.message}</pre>
          <div className="row" style={{ justifyContent: "center" }}>
            <button className="btn primary" disabled={busy} onClick={() => (chunk ? void this.reload() : this.setState({ error: null, attempt: attempt + 1 }))}><Icon name="undo" size={14} /> {busy ? "Reloading…" : "Try again"}</button>
            {this.props.onHome && <button className="btn" onClick={() => { this.setState({ error: null, attempt: attempt + 1 }); this.props.onHome!(); }}><Icon name="home" size={14} /> Go Home</button>}
          </div>
        </div>
      </div>
    );
  }
}

/** shown while a lazily loaded page downloads (usually a few frames) */
export function PageLoading({ label }: { label: string }) {
  return (
    <div className="page-loading" aria-busy="true" aria-label={`Loading ${label}`}>
      <span className="page-loading-dot" /><span className="page-loading-dot" /><span className="page-loading-dot" />
    </div>
  );
}
