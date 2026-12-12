/**
 * One place that knows which AI the app is using — provider *and* model — and what else could be
 * picked. Every AI control (top bar, Home, Producer, AI Chat, Sample…) opens the same picker.
 */
import { create } from "zustand";
import { api, type ModelInfo, type ModelList, type ProviderInfo } from "../api";
import { chosenModels, saveModelChoice } from "./model-choice";
import { useProducer } from "./useProducer";
import { CLAUDE_MODELS, CLAUDE_SUB_ID, useClaudeHost } from "./claude-host";
import { NANO_ID, ONDEVICE_ID, pickedModel, refreshCached, useOnDevice } from "./ondevice";

export interface ModelListState extends Partial<ModelList> { loading: boolean; at: number }

interface ModelsState {
  chosen: Record<string, string>;
  lists: Record<string, ModelListState>;
  open: boolean;
  setOpen(v: boolean): void;
  load(providerId: string, force?: boolean): Promise<void>;
  /** "" = the provider's own default */
  setModel(providerId: string, model: string): void;
  /** Use this provider (and model) for every AI feature. */
  pick(providerId: string, model?: string): void;
}

const FRESH_MS = 60_000;

export const useModels = create<ModelsState>((set, get) => ({
  chosen: { ...chosenModels() },
  lists: {},
  open: false,
  setOpen(open) { set({ open }); },

  async load(id, force = false) {
    const cur = get().lists[id];
    if (cur?.loading || (!force && cur?.source === "live" && Date.now() - cur.at < FRESH_MS)) return;
    const put = (l: ModelListState) => set({ lists: { ...get().lists, [id]: l } });
    put({ ...cur, loading: true, at: Date.now() });
    try { put({ ...(await api.providerModels(id)), loading: false, at: Date.now() }); }
    catch (e) { put({ models: cur?.models ?? [], source: "suggested", message: String(e instanceof Error ? e.message : e).replace(/^(Error:\s*)+/, ""), loading: false, at: Date.now() }); }
  },

  setModel(id, model) {
    if (id === CLAUDE_SUB_ID) { if (model) useClaudeHost.getState().setModel(model); }
    else if (id === ONDEVICE_ID) { if (model) useOnDevice.getState().setModel(model); }
    else if (id !== NANO_ID) set({ chosen: { ...saveModelChoice(id, model) } });
  },

  pick(id, model) {
    if (model !== undefined) get().setModel(id, model);
    useProducer.getState().setChoice(id);
    // a brain that failed earlier (or was missing its model) gets a fresh chance
    useProducer.setState((s) => { const failed = { ...s.failed }; delete failed[id]; return { failed }; });
  },
}));

/** The model a provider will use, as a short label. "" when it's the provider's own default and we don't know it. */
export function modelLabel(p: ProviderInfo, chosen: Record<string, string>): string {
  if (p.id === CLAUDE_SUB_ID) return CLAUDE_MODELS.find((m) => m.id === useClaudeHost.getState().model)?.label ?? "";
  if (p.id === ONDEVICE_ID) return pickedModel()?.name ?? "";
  if (p.id === NANO_ID) return "";
  return shortModel(chosen[p.id] ?? p.config?.model ?? "");
}
/** "meta-llama/Llama-3.3-70B-Instruct" → "Llama-3.3-70B-Instruct" */
export const shortModel = (id: string): string => id.split("/").pop() ?? id;

/** What the AI is right now, in a few words: "Ollama · qwen3:8b", "Auto · Claude Code", "Offline". */
export function useBrain(): { provider: ProviderInfo | null; auto: boolean; offline: boolean; name: string; model: string } {
  const choice = useProducer((s) => s.choice);
  const providers = useProducer((s) => s.providers);
  const failed = useProducer((s) => s.failed);
  const chosen = useModels((s) => s.chosen);
  useClaudeHost((s) => s.model);
  useOnDevice((s) => s.modelId);
  useOnDevice((s) => s.mine);
  void providers; void failed; // resolvedProvider reads them; subscribing re-renders us
  const provider = useProducer.getState().resolvedProvider();
  const offline = choice === "offline";
  return {
    provider, auto: choice === "auto", offline,
    name: provider?.id === ONDEVICE_ID ? "On-device" : provider ? provider.name.replace(/ \((local|subscription|your subscription|your key)\)$/i, "") : offline ? "Offline producer" : choice === "auto" ? "Offline producer" : "Choose an AI",
    model: provider ? modelLabel(provider, chosen) : "",
  };
}

let primed = false;
/** Make sure the picker has something to show. Cheap: one local request, once. */
export function primeBrains(): void {
  if (primed) return;
  primed = true;
  void refreshCached().finally(() => { if (!useProducer.getState().providers.length) void useProducer.getState().refreshProviders(); });
}

/** Does a model match what was typed? Every word must appear somewhere. */
export function matches(q: string, ...fields: Array<string | undefined>): boolean {
  const hay = fields.filter(Boolean).join(" ").toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

export const modelMeta = (m: ModelInfo, fmt: (n: number) => string): string =>
  [m.label, m.params, m.quant, m.sizeBytes ? fmt(m.sizeBytes) : ""].filter(Boolean).join(" · ");
