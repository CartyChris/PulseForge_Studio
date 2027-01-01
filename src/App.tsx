/** PulseForge Studio 2.0 shell: top bar · level-aware nav rail · pages · side panels · status bar. */
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useStudio, pickFields, startTransportLoop, levelRank, flushAutosave, isAutosavePending, type Tab } from "./state/store";
import { TransportBar } from "./ui/TransportBar";
import { NavRail, NAV, visibleNav, levelNav, useNavCustom } from "./ui/shell/NavRail";
import { AmbientGlow } from "./ui/viz/LiveVisuals";
import { Icon } from "./ui/shell/Icons";
import { BrainPicker } from "./ui/BrainPicker";
import { LiveOverlay } from "./ui/live/LivePanel";
import { TouchFxHost } from "./ui/live/TouchFxButton";
import { PageFrame, StatusBar, Onboarding, HelpSheet } from "./ui/shell/Chrome";
import { Home } from "./ui/pages/Home";
import { SafetyHost } from "./ui/SafetyHost";
import { installKeyboardShortcuts } from "./keyboard";
import { setHost, StandaloneHostAdapter } from "./host/adapter";
import { initUiPrefs } from "./ui/Settings";
import { recentProjects, loadProjectWithRecovery, saveProject, PROJECT_TEMPLATES } from "./storage/projects";
import { ensureProjectAssetsLoaded } from "./audio/assets";
import { engine } from "./engine/engine";
import { pagePlayMode } from "./engine/playback-plan";
import { openBeatLink } from "./state/open-beat-link";
import { completeOpenRouterBrowserOAuth } from "./ai/oauth-client";
import { useLauncher } from "./state/launcher";
import { PageBoundary, PageLoading } from "./ui/shell/ErrorBoundary";
import { later, loadLaterWindows } from "./ui/shell/later";
import { AskHost } from "./ui/shell/Ask";

const Browser = later(() => import("./ui/Browser").then((m) => m.Browser));
const Inspector = later(() => import("./ui/Inspector").then((m) => m.Inspector));
const CommandPalette = later(() => import("./ui/CommandPalette").then((m) => m.CommandPalette));

// Everything but Home loads on demand, keeping startup lean; the pages are
// prefetched once the studio is idle so switching to them is still instant (and works offline).
const PAGE_CHUNKS = {
  BeatPage: () => import("./ui/pages/Beat").then((m) => ({ default: m.BeatPage })),
  PianoRoll: () => import("./ui/PianoRoll").then((m) => ({ default: m.PianoRoll })),
  Playlist: () => import("./ui/Playlist").then((m) => ({ default: m.Playlist })),
  SongTools: () => import("./ui/pages/SongTools").then((m) => ({ default: m.SongTools })),
  LivePage: () => import("./ui/pages/Live").then((m) => ({ default: m.LivePage })),
  MixPage: () => import("./ui/pages/Mix").then((m) => ({ default: m.MixPage })),
  AudioEditor: () => import("./ui/AudioEditor").then((m) => ({ default: m.AudioEditor })),
  InstrumentEditor: () => import("./ui/InstrumentEditor").then((m) => ({ default: m.InstrumentEditor })),
  AIAssistant: () => import("./ui/AIAssistant").then((m) => ({ default: m.AIAssistant })),
  SoundLab: () => import("./ui/SoundLab").then((m) => ({ default: m.SoundLab })),
  Recording: () => import("./ui/Recording").then((m) => ({ default: m.Recording })),
  ResourceHub: () => import("./ui/ResourceHub").then((m) => ({ default: m.ResourceHub })),
  Producer: () => import("./ui/pages/Producer").then((m) => ({ default: m.Producer })),
  Connections: () => import("./ui/pages/Connections").then((m) => ({ default: m.Connections })),
  ProgressionPicker: () => import("./ui/ProgressionPicker").then((m) => ({ default: m.ProgressionPicker })),
  VisualizerPage: () => import("./ui/pages/Visualizer").then((m) => ({ default: m.VisualizerPage })),
};
const BeatPage = lazy(PAGE_CHUNKS.BeatPage);
const PianoRoll = lazy(PAGE_CHUNKS.PianoRoll);
const Playlist = lazy(PAGE_CHUNKS.Playlist);
const SongTools = lazy(PAGE_CHUNKS.SongTools);
const LivePage = lazy(PAGE_CHUNKS.LivePage);
const MixPage = lazy(PAGE_CHUNKS.MixPage);
const AudioEditor = lazy(PAGE_CHUNKS.AudioEditor);
const InstrumentEditor = lazy(PAGE_CHUNKS.InstrumentEditor);
const AIAssistant = lazy(PAGE_CHUNKS.AIAssistant);
const SoundLab = lazy(PAGE_CHUNKS.SoundLab);
const Recording = lazy(PAGE_CHUNKS.Recording);
const ResourceHub = lazy(PAGE_CHUNKS.ResourceHub);
const Producer = lazy(PAGE_CHUNKS.Producer);
const Connections = lazy(PAGE_CHUNKS.Connections);
const ProgressionPicker = lazy(PAGE_CHUNKS.ProgressionPicker);
const VisualizerPage = lazy(PAGE_CHUNKS.VisualizerPage);
function prefetchPages(): void {
  const idle = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void }).requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 1500));
  idle(() => { for (const load of Object.values(PAGE_CHUNKS)) void load().catch(() => {}); loadLaterWindows(); }, { timeout: 4000 });
}

/** Startup runs once per page load (React StrictMode mounts effects twice in development, which
 * used to create two starter projects on a fresh profile). */
let bootOnce: Promise<void> | null = null;

/** Pages that use the full width (no browser/inspector side panels). */
const FULL_WIDTH: Tab[] = ["home", "producer", "connections", "library", "resources", "visualizer", "live"];
const isDesktop = typeof window !== "undefined" && !!(window as unknown as { pulseforgeDesktop?: { isDesktop?: boolean } }).pulseforgeDesktop?.isDesktop;

function Library() {
  const level = useStudio((s) => s.level);
  return (
    <PageFrame title="Sounds" icon="library" sub="29 drum kits, 100+ instruments, factory one-shots, your imports and sound packs"
      tip={<>Click <b>+rack</b> on any sound to add it to your beat, drag samples onto Song lanes, or star favorites. Use <b>+ zip</b> / <b>+ folder</b> to import packs.</>}>
      <div className="library" style={{ display: "flex", height: "100%", minHeight: 0 }}>
        <div className="side-panel" style={{ width: levelRank(level) >= 1 ? 420 : "100%", maxWidth: "100%" }}><Browser /></div>
        {levelRank(level) >= 1 && <div className="library-packs" style={{ flex: 1, minWidth: 0 }}><ResourceHub /></div>}
      </div>
    </PageFrame>
  );
}

/** Melody opens on a melodic part that has notes (the Beat page leaves a drum channel selected,
 * and an empty piano roll reads as "nothing here"). Prefers the Melody/lead part. Mount only. */
function MelodyPage() {
  useEffect(() => {
    const st = useStudio.getState();
    const p = st.project;
    const melodic = new Map(p.channels.filter((c) => c.instrument.type !== "drum-sound").map((c) => [c.id, c.name]));
    const cur = p.patterns.find((x) => x.id === st.selection.patternId);
    const ch = st.selection.channelId;
    if (cur && ch && melodic.has(ch) && (cur.notes[ch]?.length ?? 0) > 0) return;
    let best: { patternId: string; channelId: string } | null = null;
    let score = 0;
    for (const pt of p.patterns) {
      for (const [cid, notes] of Object.entries(pt.notes)) {
        if (!melodic.has(cid) || !notes.length) continue;
        const sc = notes.length + (/melody|lead/i.test(`${pt.name} ${melodic.get(cid) ?? ""}`) ? 10_000 : 0);
        if (sc > score) { score = sc; best = { patternId: pt.id, channelId: cid }; }
      }
    }
    if (best) st.select(best);
    else if (!ch || !melodic.has(ch)) { const first = [...melodic.keys()][0]; if (first) st.select({ channelId: first }); }
  }, []);
  const [progOpen, setProgOpen] = useState(false);
  return (
    <PageFrame title="Melody" icon="keys" sub="Piano roll" tip={<>Click the grid to add notes, drag to move, drag a note's right edge to lengthen, right-click (or press and hold) to delete. Turn on <b>Stay in key</b> and nothing you draw can sound wrong. The <b>+</b> along the top adds chords that fit; <b>Chord progressions</b> writes a whole one.</>}>
      <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        <div className="row" style={{ padding: "6px 12px 0" }}>
          <button className="btn small primary" onClick={() => setProgOpen(true)}><Icon name="keys" size={14} /> Chord progressions</button>
          <span className="small faint">~50 progressions by mood, spelled in your key</span>
        </div>
        <div style={{ flex: 1, minHeight: 0 }}><PianoRoll /></div>
      </div>
      {progOpen && <Suspense fallback={null}><ProgressionPicker onClose={() => setProgOpen(false)} /></Suspense>}
    </PageFrame>
  );
}

function renderTab(tab: Tab) {
  switch (tab) {
    case "home": return <Home />;
    case "producer": return <Producer />;
    case "connections": return <Connections />;
    case "library": return <Library />;
    case "channel-rack": return <BeatPage />;
    case "live": return <LivePage />;
    case "mixer": return <MixPage />;
    case "piano-roll": return <MelodyPage />;
    case "playlist": return (
      <PageFrame title="Song" icon="song" sub="Arrangement" tip={<>This is your whole song. Got a loop? <b>Song blueprint</b> turns it into a full arrangement. Drag clips to move them, drag their edges to trim, double-click an empty lane to place the selected pattern.</>}>
        <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
          <SongTools />
          <div style={{ flex: 1, minHeight: 0 }}><Playlist /></div>
        </div>
      </PageFrame>
    );
    case "recording": return (
      <PageFrame title="Record" icon="mic" sub="Vocals & instruments" tip={<>Wear headphones to avoid feedback, pick your microphone, then press Record. Each take lands on a track you can trim, tune (PulseTune) and mix.</>}>
        <Recording />
      </PageFrame>
    );
    case "instrument": return <PageFrame title="Instrument" icon="knob" sub="Sound design for the selected channel" tip={<>Pick a part and a preset, then shape it while the beat plays. <b>Open in Forge</b> gives the part the studio's own synth, where <b>Surprise me</b> rolls a new sound. Double-click a slider to put it back, right-click one to link it to a MIDI knob.</>}><InstrumentEditor /></PageFrame>;
    case "audio-editor": return (
      <PageFrame title="Sample" icon="wave" sub="Chop & screw · flip · fit to your beat · slice, tune, stretch"
        tip={<>Get a sound (import one, or make a free <b>starter loop</b>), drag on the waveform to select a part, then <b>Screw</b>, <b>Chop</b> or give it a vintage sampler sound. <b>Chop to pads</b> turns it into playable pads with a pattern.</>}>
        <AudioEditor />
      </PageFrame>
    );
    case "ai-assistant": return <PageFrame title="AI Chat" icon="chat" sub="Compose, edit and mix by chatting. Every change is previewed and undoable"><AIAssistant /></PageFrame>;
    case "sound-lab": return <PageFrame title="Sound Lab" icon="flask" sub="Generate sounds, music & voice with audio AI providers · stem extractor"><SoundLab /></PageFrame>;
    case "visualizer": return <VisualizerPage />;
    case "resources": return <PageFrame title="Resources" icon="globe" sub="Sample-pack sites & pack importer"><ResourceHub /></PageFrame>;
  }
}

export function App() {
  const { tab, setTab, toasts, dismissToast, projectLoaded, setProject, toast, paletteOpen, reducedMotion, uiScale, level } = useStudio(pickFields("tab", "setTab", "toasts", "dismissToast", "projectLoaded", "setProject", "toast", "paletteOpen", "reducedMotion", "uiScale", "level"));
  const [leftW, setLeftW] = useState(250);
  const [rightW, setRightW] = useState(260);
  const [showLeft, setShowLeft] = useState(level === "expert");
  const [showRight, setShowRight] = useState(level === "expert");
  const [started, setStarted] = useState(false);

  // the browser tab says which song it holds: with two open they looked the same
  const songName = useStudio((s) => (s.projectLoaded ? s.project.name : ""));
  useEffect(() => { document.title = songName ? `${songName} · PulseForge Studio` : "PulseForge Studio"; }, [songName]);

  // on the document, not just the studio: windows and menus are drawn next to it, and used to keep moving
  useEffect(() => { document.documentElement.classList.toggle("reduced-motion", reducedMotion); }, [reducedMotion]);

  // side panels follow the level's defaults whenever the level changes
  useEffect(() => { setShowLeft(level === "expert"); setShowRight(level === "expert"); }, [level]);

  // if a page isn't available at the current level (and isn't pinned), fall back to Home.
  // Sections hidden with Customize stay reachable (⌘K), so they don't bounce.
  // With AI off, AI pages (producer, chat, sound lab, connect) are closed even if pinned.
  const overrides = useNavCustom((s) => s.overrides);
  const performing = useLauncher((s) => s.performing);
  const aiEnabled = useStudio((s) => s.aiEnabled);
  useEffect(() => {
    const aiPage = NAV.find((n) => n.tab === tab)?.ai ?? false;
    if (aiPage && !aiEnabled) { setTab("home"); return; }
    if (!levelNav(level, aiEnabled).some((n) => n.tab === tab) && overrides[tab] !== "show") setTab("home");
  }, [level, tab, setTab, overrides, aiEnabled]);

  useEffect(() => {
    setHost(new StandaloneHostAdapter((n) => useStudio.getState().toast(`${n.title}${n.body ? ` — ${n.body}` : ""}`, n.kind ?? "info")));
    initUiPrefs();
    startTransportLoop();
    const uninstall = installKeyboardShortcuts();
    void completeOpenRouterBrowserOAuth().then((r) => {
      if (r === "connected") { toast("OpenRouter connected. Your AI Producer can use it now", "success"); setTab("connections"); }
      if (r === "failed") toast("OpenRouter sign-in didn't complete. Please try again", "error");
    });
    prefetchPages();
    const openLinked = () => openBeatLink().then((name) => { if (name) { setTab("playlist"); toast(`"${name}" is open and ready to edit`, "success"); } return !!name; }, (e: Error) => { toast(e.message, "error"); return false; });
    const onHash = () => void openLinked();
    window.addEventListener("hashchange", onHash);
    bootOnce ??= (async () => {
      try {
        if (await openLinked()) return;
        for (const id of await recentProjects()) { // the newest one that still exists
          let rec: Awaited<ReturnType<typeof loadProjectWithRecovery>> = null;
          try { rec = await loadProjectWithRecovery(id); } catch (e) { toast(`Your last song can't be opened here, so it was left as it is: ${e instanceof Error ? e.message : e}`, "error"); }
          if (rec) {
            setProject(rec.project);
            await ensureProjectAssetsLoaded(rec.project);
            if (rec.recovered) toast("Recovered unsaved changes from autosave", "info");
            if (rec.warning) toast(rec.warning, "error");
            return;
          }
        }
        const p = PROJECT_TEMPLATES.find((t) => t.id === "beat-rack")!.create();
        await saveProject(p);
        setProject(p);
      } catch (e) {
        toast(`Startup problem: ${e}`, "error");
        setProject(PROJECT_TEMPLATES[0]!.create());
      }
    })();
    return () => { window.removeEventListener("hashchange", onHash); uninstall(); };
  }, [setProject, toast, setTab]);

  // Never lose the last few seconds of work: write the pending autosave the moment the window is
  // hidden or closing, and (web only — Electron would block quitting) warn if that couldn't finish.
  useEffect(() => {
    const flush = () => { if (document.visibilityState === "hidden") void flushAutosave(); };
    const hide = () => void flushAutosave();
    const warn = (e: BeforeUnloadEvent) => {
      if (isDesktop || !isAutosavePending()) return;
      void flushAutosave();
      e.preventDefault();
      e.returnValue = "";
    };
    document.addEventListener("visibilitychange", flush);
    window.addEventListener("pagehide", hide);
    window.addEventListener("beforeunload", warn);
    return () => { document.removeEventListener("visibilitychange", flush); window.removeEventListener("pagehide", hide); window.removeEventListener("beforeunload", warn); };
  }, []);

  // audio context needs a user gesture — arm on first interaction. On a phone Safari counts the finger lifting, not
  // landing, so keep asking until it runs: someone who only taps drum pads never does anything else.
  useEffect(() => {
    if (started) return;
    const arm = async () => { await engine.init(); setStarted(true); };
    const gestures = ["pointerdown", "pointerup", "click", "keydown"];
    for (const g of gestures) window.addEventListener(g, arm);
    return () => { for (const g of gestures) window.removeEventListener(g, arm); };
  }, [started]);

  // The play mode follows the page at every level, so Play does what the page suggests: the Song
  // page plays the arrangement (it used to keep looping the selected pattern in Pattern mode, so you
  // could never hear past it), Beat/Melody loop the pattern being edited. Opt out: pf_follow_page=0.
  const followed = useRef("");
  useEffect(() => {
    let follow = true;
    try { follow = localStorage.getItem("pf_follow_page") !== "0"; } catch {}
    // a set plays on whatever page you look at; when it stops, a mode picked by hand on this page stays
    if (!follow || performing || followed.current === `${tab} ${level}`) return;
    followed.current = `${tab} ${level}`;
    const want = pagePlayMode(tab);
    const st = useStudio.getState();
    if (want && st.playMode !== want) st.setPlayMode(want);
  }, [tab, level, performing]);

  // engine → store: a loop region you start outside of is released (and you're told why);
  // a song that reaches its end returns to the top
  useEffect(() => {
    engine.onLoopReleased = () => {
      const st = useStudio.getState();
      if (!st.project.loop.enabled) return;
      st.update((p) => ({ ...p, loop: { ...p.loop, enabled: false } }), { undoable: false });
      st.toast("Loop turned off so you can hear past it (press L to turn it back on)");
    };
    engine.onSongEnd = () => useStudio.getState().toast("End of the song");
    return () => { engine.onLoopReleased = null; engine.onSongEnd = null; };
  }, []);

  // ⌥1…⌥9 jump between the sections visible at this level
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey) return;
      const n = Number(e.code.replace("Digit", ""));
      if (!(n >= 1 && n <= 9)) return;
      const item = visibleNav(useStudio.getState().level)[n - 1];
      if (item) { e.preventDefault(); setTab(item.tab); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setTab]);

  const resize = (side: "l" | "r") => (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = side === "l" ? leftW : rightW;
    const move = (ev: PointerEvent) => {
      const d = ev.clientX - startX;
      if (side === "l") setLeftW(Math.max(180, Math.min(440, startW + d)));
      else setRightW(Math.max(200, Math.min(460, startW - d)));
    };
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const fullWidth = FULL_WIDTH.includes(tab);
  const panelsAllowed = level !== "beginner" && !fullWidth;

  return (
    <div className={`app lvl-${level} ${reducedMotion ? "reduced-motion" : ""} ${isDesktop ? "desktop" : ""} tab-${tab}`} style={{ zoom: uiScale }}>
      <AmbientGlow />
      <TransportBar />
      <SafetyHost />
      <div className="main-row">
        <NavRail onHelp={() => window.dispatchEvent(new CustomEvent("pf-cheatsheet"))} />
        {panelsAllowed && showLeft && (
          <aside className="side-panel" style={{ width: leftW }}>
            <Browser />
            <div className="resizer" onPointerDown={resize("l")} />
          </aside>
        )}
        <main className="workspace">
          <div className="workspace-body">
            {!projectLoaded
              ? <div className="empty" style={{ height: "100%" }}><span className="dim">Forging your studio…</span></div>
              : (
                <div className="page-anim" key={tab}>
                  <PageBoundary label={NAV.find((n) => n.tab === tab)?.label ?? "This page"} onHome={() => setTab("home")}>
                    <Suspense fallback={<PageLoading label={NAV.find((n) => n.tab === tab)?.label ?? "page"} />}>{renderTab(tab)}</Suspense>
                  </PageBoundary>
                </div>
              )}
          </div>
        </main>
        {panelsAllowed && showRight && (
          <aside className="side-panel right" style={{ width: rightW }}>
            <Inspector />
            <div className="resizer" onPointerDown={resize("r")} />
          </aside>
        )}
      </div>
      <StatusBar showLeft={showLeft} showRight={showRight} toggleLeft={() => setShowLeft((v) => !v)} toggleRight={() => setShowRight((v) => !v)} />

      {paletteOpen && <CommandPalette />}
      <HelpSheet />
      <LiveOverlay />
      <TouchFxHost />
      <AskHost />
      {aiEnabled && <BrainPicker />}
      <Onboarding />

      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`} onClick={() => dismissToast(t.id)}>{t.text}</div>)}
      </div>
    </div>
  );
}
