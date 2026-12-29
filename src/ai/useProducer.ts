/**
 * Producer runtime: wires the end-to-end harness (producer-agent.ts) to the real studio — the
 * project store, the offline renderer, the live sound catalog and whichever AI is connected.
 * Module-level store so a run survives page navigation (start on Home, watch on Producer).
 */
import { CLAUDE_SUB_ID } from "./claude-host";
import { create } from "zustand";
import { beforeSweep, useStudio } from "../state/store";
import { api, type ProviderInfo } from "../api";
import { runProducer, buildCatalog, type ProducerRunState, type ProducerRequest, type ProducerDeps } from "./producer-agent";
import type { ProductionSpec } from "../../shared/producer";
import { localRevise } from "../../shared/director";
import { projectSummary } from "../state/composition";
import { renderProject } from "../engine/render";
import { engine } from "../engine/engine";
import { DRUM_KITS } from "../engine/kits";
import { INSTRUMENT_PRESETS } from "../engine/instruments";
import { DRUM_ROLES } from "../../shared/composition";
import { ONDEVICE_ID, NANO_ID, isClientBrain, planOnDevice, useOnDevice, pickedModel } from "./ondevice";
import type { GenreId, Complexity } from "../../shared/producer";

/** Preference order for "Auto": subscriptions via CLI first, then keys, then local models. */
const AUTO_ORDER = [
  CLAUDE_SUB_ID, // only exists inside the Claude artifact: the viewer's own subscription
  "cli-claude", "cli-codex", "cli-kimi", "cli-grok", "anthropic", "openai", "openrouter", "gemini", "xai",
  "zai-coding", "kimi-coding", "moonshot", "zai", "deepseek", "mistral", "groq", "together", "anthropic-compatible",
  // free signups, then the keyless auto-chain (always configured, so AI works with no setup at all)
  "cerebras", "sambanova", "huggingface", "nvidia",
  "openai-compatible", "free-ai", "ollama", "lmstudio",
  // in this browser: only once their model is downloaded (never starts a download on its own)
  NANO_ID, ONDEVICE_ID,
];

/** The two brains that run in the browser, listed beside the server ones. */
export function clientBrains(): ProviderInfo[] {
  const od = useOnDevice.getState();
  const model = pickedModel();
  return [
    { id: ONDEVICE_ID, name: `On-device AI (${model?.name ?? "LFM"})`, kind: "text", capabilities: ["plan"], configured: od.phase === "ready" || !!model?.here, hasKey: false, needsKey: false, configFields: [], config: {}, tier: "local", hint: "Runs in this browser: your own .gguf, or a small model downloaded once" },
    { id: NANO_ID, name: "Gemini Nano (Chrome)", kind: "text", capabilities: ["plan"], configured: od.nano === "available", hasKey: false, needsKey: false, configFields: [], config: {}, tier: "local", hint: "Chrome's built-in model (desktop Chrome)" },
  ];
}

/** Plan with any brain: a server provider through the API, a browser brain right here. */
async function planWith(id: string, prompt: string, catalog: string, genre?: GenreId, signal?: AbortSignal): Promise<ProductionSpec> {
  if (isClientBrain(id)) return (await planOnDevice(id, prompt, { pinnedGenre: genre, signal })).spec;
  return (await api.producePlan(id, prompt, catalog)).spec;
}

/** Does asking this brain leave the computer? (The cloud light in the top bar.) */
export const usesCloud = (id: string): boolean => !id.startsWith("cli-") && !isClientBrain(id) && !["ollama", "lmstudio"].includes(id);

export type ProviderChoice = "auto" | "offline" | string;

/** "Error: Error: x" → "x" (server errors arrive already stringified). */
export const errText = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^(Error:\s*)+/, "");
const MAX_AUTO_TRIES = 3;

interface ProducerStore {
  run: ProducerRunState | null;
  running: boolean;
  providers: ProviderInfo[];
  choice: ProviderChoice;
  review: boolean;
  autoApply: boolean;
  /** song complexity (saved): "high" makes the AI re-edit the song several times */
  complexity: Complexity;
  lastRequest: ProducerRequest | null;
  reviseLog: string[];
  controller: AbortController | null;
  /** brains that failed this session (e.g. CLI not logged in): Auto skips them until providers are refreshed */
  failed: Record<string, string>;
  setChoice(c: ProviderChoice): void;
  setReview(v: boolean): void;
  setAutoApply(v: boolean): void;
  setComplexity(v: Complexity): void;
  refreshProviders(): Promise<void>;
  resolvedProvider(): ProviderInfo | null;
  candidates(): ProviderInfo[];
  /** Ask the connected brains in order until one answers; on Auto, one that fails is skipped from then on. */
  ask<T>(call: (id: string) => Promise<T>, can?: (p: ProviderInfo) => boolean): Promise<{ value: T; brain: ProviderInfo; missed: string[] }>;
  /** Plan a spec with the first connected brain that answers. */
  aiPlan(prompt: string): Promise<{ spec: ProductionSpec; brain: string }>;
  start(req: ProducerRequest): Promise<ProducerRunState | null>;
  cancel(): void;
  variation(): Promise<void>;
  revise(text: string): Promise<void>;
  applyPendingFixes(): void;
}

const load = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const save = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };

export const catalogText = () => buildCatalog(DRUM_KITS, INSTRUMENT_PRESETS, DRUM_ROLES);

/** the song the last run worked on */
let runSong = "";

export const useProducer = create<ProducerStore>((set, get) => ({
  run: null,
  running: false,
  providers: [],
  choice: load("pf_producer_ai", "") || load("pf_provider", "") || "auto", // AI Chat used to keep its own choice
  review: load("pf_producer_review", "1") === "1",
  autoApply: load("pf_producer_autoapply", "0") === "1",
  complexity: ((c) => (c === "low" || c === "high" ? c : "medium"))(load("pf_producer_complexity", "medium")),
  lastRequest: null,
  reviseLog: [],
  controller: null,
  failed: {},

  setChoice(c) { save("pf_producer_ai", c); set({ choice: c }); },
  setReview(v) { save("pf_producer_review", v ? "1" : "0"); set({ review: v }); },
  setAutoApply(v) { save("pf_producer_autoapply", v ? "1" : "0"); set({ autoApply: v }); },
  setComplexity(v) { save("pf_producer_complexity", v); set({ complexity: v }); },

  async refreshProviders() {
    let server: ProviderInfo[] = [];
    try { server = (await api.providers()).providers.filter((p) => p.kind === "text"); } catch {}
    set({ providers: [...server, ...clientBrains()], failed: {} });
  },

  resolvedProvider() {
    return get().candidates()[0] ?? null;
  },

  /** Brains to try, best first. A specific choice is tried alone; Auto walks AUTO_ORDER, skipping failures. */
  candidates() {
    const { choice, providers, failed } = get();
    if (choice === "offline") return [];
    if (choice !== "auto") { const p = providers.find((x) => x.id === choice); return p ? [p] : []; }
    const out: ProviderInfo[] = [];
    for (const id of AUTO_ORDER) {
      const p = providers.find((x) => x.id === id && x.configured);
      if (p && !failed[p.id]) out.push(p);
    }
    return out;
  },

  async ask(call, can = () => true) {
    const tries = get().candidates().filter(can).slice(0, MAX_AUTO_TRIES);
    if (!tries.length) throw new Error("no AI connected");
    const missed: string[] = [];
    let last: unknown = null;
    for (const p of tries) {
      try {
        return { value: await call(p.id), brain: p, missed };
      } catch (e) {
        last = e;
        missed.push(`${p.name} didn't answer (${errText(e).slice(0, 140)})`);
        set({ failed: { ...get().failed, [p.id]: errText(e) } });
      }
    }
    throw new Error(errText(last));
  },

  async aiPlan(prompt) {
    const { value, brain } = await get().ask((id) => planWith(id, prompt, catalogText()));
    return { spec: value, brain: brain.name };
  },

  async start(req) {
    if (get().running) return null;
    const studio = useStudio.getState();
    // a brain you chose yourself is always asked again, even if it failed a minute ago
    const { [get().choice]: _retry, ...failed } = get().failed;
    set({ failed });
    const provider = get().resolvedProvider();
    const controller = new AbortController();
    set({ running: true, controller, lastRequest: req, run: null });
    studio.setFlags({ aiBusy: true, cloudActive: !!provider && usesCloud(provider.id) });
    await engine.init().catch(() => {});
    engine.stop();

    // Auto: try connected brains in order until one answers; remember failures for this session
    const tries = get().candidates().slice(0, MAX_AUTO_TRIES);
    const serverTries = get().candidates().filter((p) => !isClientBrain(p.id) && !get().failed[p.id]).slice(0, 2);
    const brainNotes: string[] = [];
    let used: ProviderInfo | null = null;
    const withBrains = async <T,>(call: (id: string) => Promise<T>): Promise<T> => {
      const list = used ? [used] : tries.filter((p) => !get().failed[p.id]); // don't re-try a brain that just failed
      let last: unknown = new Error(tries.length ? "none of your connected AIs answered (see above)" : "no AI connected");
      for (const p of list) {
        try {
          const out = await call(p.id);
          if (!used) { used = p; if (p !== tries[0]) brainNotes.push(`Planned with ${p.name} (${brainNotes.length ? "after the brains above failed" : "fallback"}).`); }
          return out;
        } catch (e) {
          last = e;
          if (controller.signal.aborted) throw e;
          set({ failed: { ...get().failed, [p.id]: errText(e) } });
          if (list.length > 1) brainNotes.push(`${p.name} didn't answer: ${errText(e).slice(0, 140)}`);
        }
      }
      throw new Error(errText(last));
    };

    // planning takes a while: a song opened meanwhile must never be replaced by this beat
    const here = runSong = useStudio.getState().project.id;
    const sameSong = () => { if (useStudio.getState().project.id !== here) throw new Error("another song was opened, so that one was left alone"); };
    const deps: ProducerDeps = {
      planWithAI: tries.length ? async (prompt, catalog) => withBrains(async (id) => planWith(id, prompt, catalog, req.overrides?.genre, controller.signal)) : undefined,
      // a browser brain plans; the review needs a bigger model, so it uses the first server brain if there is one
      critiqueWithAI: serverTries.length ? async (goal, spec, metrics, summary) => {
        let last: unknown = null;
        for (const p of serverTries) { try { return (await api.produceCritique(p.id, goal, spec, metrics, summary)).critique; } catch (e) { last = e; } }
        throw last;
      } : undefined,
      // "high" complexity: each pass is one AI re-edit of the whole plan (an edit-style answer doesn't count)
      refineWithAI: serverTries.length ? async (_goal, spec, instruction) => {
        let last: unknown = null;
        for (const p of serverTries) {
          try {
            const { result } = await api.produceRevise(p.id, instruction, spec, projectSummary(useStudio.getState().project), catalogText());
            if (result.action === "respec") return result.spec;
            last = new Error("the AI answered with a mixer edit, not a revised song");
          } catch (e) { last = e; if (controller.signal.aborted) throw e; }
        }
        throw last;
      } : undefined,
      getProject: () => useStudio.getState().project,
      commit: (next) => { sameSong(); beforeSweep("the AI Producer's new beat"); useStudio.getState().update(() => next); },
      dispatchMany: (cmds) => useStudio.getState().project.id === here && useStudio.getState().dispatchMany(cmds, "the producer's mix fixes"),
      undo: () => { sameSong(); useStudio.getState().undo(); },
      render: async (project, fromTick, toTick) => {
        const r = await renderProject(project, (id) => engine.getAssetBuffer(id), { fromTick, toTick, tailSec: 0.4, sampleRate: 22050 }, "producer-preview");
        return r ? { channelData: r.channelData, sampleRate: r.sampleRate } : null;
      },
      catalog: catalogText,
      projectSummary,
      signal: controller.signal,
    };
    const result = await runProducer({ complexity: get().complexity, ...req, review: get().review, autoApplyFixes: get().autoApply }, deps, (s) => set({ run: { ...s, notes: [...brainNotes, ...s.notes] } }));
    result.notes = [...brainNotes, ...result.notes];
    set({ running: false, controller: null, run: result });
    studio.setFlags({ aiBusy: false, cloudActive: false });
    if (!result.error && useStudio.getState().project.id === here) {
      const p = useStudio.getState().project;
      const open = useStudio.getState().selection.patternId; // a page opened meanwhile may already show the right pattern
      useStudio.getState().select({ patternId: (p.patterns.find((x) => x.id === open) ?? p.patterns[0])?.id ?? null, channelId: p.channels[0]?.id ?? null });
      useStudio.getState().setPlayMode("song");
      void useStudio.getState().save();
      studio.toast(`Beat ready — ${result.spec ? result.summary : "done"}`, "success");
    } else if (result.error && result.error !== "Cancelled") {
      studio.toast(`Producer stopped: ${result.error}`, "error");
    }
    return result;
  },

  cancel() { get().controller?.abort(); },

  async variation() {
    const spec = get().run?.spec;
    if (!spec) return;
    const next: ProductionSpec = { ...spec, seed: ((spec.seed ?? 1) * 1103515245 + 12345) % 2_000_000_000 };
    set({ reviseLog: [...get().reviseLog, "New variation"] });
    await get().start({ prompt: get().lastRequest?.prompt ?? "", spec: next });
  },

  async revise(text) {
    const spec = get().run?.spec;
    if (!spec || !text.trim()) return;
    const studio = useStudio.getState();
    const provider = get().candidates().find((p) => !isClientBrain(p.id)) ?? null; // revisions need a server brain; else the offline reviser
    if (provider) {
      try {
        set({ running: true });
        const { result } = await api.produceRevise(provider.id, text, spec, projectSummary(studio.project), catalogText());
        set({ running: false });
        if (useStudio.getState().project.id !== studio.project.id) return studio.toast("Another song was opened, so nothing was changed");
        if (result.action === "respec") {
          set({ reviseLog: [...get().reviseLog, `${text} → ${result.explanation || "revised plan"}`] });
          await get().start({ prompt: text, spec: result.spec });
        } else {
          const ok = studio.dispatchMany(result.plan.commands, "the AI's changes");
          set({ reviseLog: [...get().reviseLog, `${text} → ${result.plan.title}${ok ? "" : " (failed — nothing changed)"}`] });
          if (ok) studio.toast(`${result.plan.title} — undo with ⌘Z`, "success");
        }
        return;
      } catch (e) {
        set({ running: false, failed: get().choice === "auto" ? { ...get().failed, [provider.id]: errText(e) } : get().failed });
        studio.toast(`AI revision failed (${errText(e).slice(0, 100)}) — using the offline producer`, "error");
      }
    }
    const { spec: next, changes } = localRevise(spec, text);
    set({ reviseLog: [...get().reviseLog, `${text} → ${changes.join(", ")}`] });
    await get().start({ prompt: text, spec: next });
  },

  applyPendingFixes() {
    const run = get().run;
    if (!run?.pendingFixes?.length) return;
    if (useStudio.getState().project.id !== runSong) return useStudio.getState().toast("Those fixes are for the song you made before this one");
    if (useStudio.getState().dispatchMany(run.pendingFixes, "the producer's fixes")) {
      useStudio.getState().toast(`Applied ${run.pendingFixes.length} producer fixes — undo with ⌘Z`, "success");
      set({ run: { ...run, pendingFixes: [] } });
    }
  },
}));

// a model finishing its download (or Chrome's) makes that brain usable right away
useOnDevice.subscribe((s, prev) => {
  if (s.phase === prev.phase && s.nano === prev.nano && s.modelId === prev.modelId && s.mine === prev.mine && s.cached === prev.cached) return;
  const { providers } = useProducer.getState();
  useProducer.setState({ providers: [...providers.filter((p) => !isClientBrain(p.id)), ...clientBrains()] });
});
