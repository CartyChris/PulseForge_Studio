/** Effect chains outside a song: the copy/paste clipboard and your own saved chains. */
import { z } from "zod";
import { EffectInstanceSchema, newId, type EffectInstance } from "../../../shared/project";
import { idb } from "../../storage/db";

const KEY = "userFxChains", MAX_CHAINS = 200, MAX_EFFECTS = 24;
const ChainSchema = z.object({ name: z.string().min(1).max(80), effects: z.array(EffectInstanceSchema).min(1).max(MAX_EFFECTS) });
export type FxChain = z.infer<typeof ChainSchema>;

/** Same settings, new identity: automation and undo tell effects apart by id. */
export const freshCopy = (effects: readonly EffectInstance[]): EffectInstance[] =>
  effects.map((f) => ({ ...f, id: newId("fx"), params: { ...f.params }, ...(f.sync ? { sync: { ...f.sync } } : {}) }));

let clipboard: EffectInstance[] = [];
export const copyEffects = (effects: readonly EffectInstance[]): void => { clipboard = freshCopy(effects); };
export const clipboardEffects = (): EffectInstance[] => freshCopy(clipboard);
export const clipboardSize = (): number => clipboard.length;

/** What storage holds, with anything unreadable left out. */
export const readChains = (raw: unknown): FxChain[] =>
  (Array.isArray(raw) ? raw : []).slice(0, MAX_CHAINS).flatMap((c) => { const r = ChainSchema.safeParse(c); return r.success ? [r.data] : []; });

export const loadChains = async (): Promise<FxChain[]> => readChains(await idb.get("kv", KEY));

async function store(chains: FxChain[]): Promise<FxChain[]> {
  await idb.put("kv", chains, KEY);
  window.dispatchEvent(new Event("pf-user-fx-chains"));
  return chains;
}
export async function saveChain(name: string, effects: readonly EffectInstance[]): Promise<FxChain[]> {
  const chain = ChainSchema.parse({ name: name.trim().slice(0, 80), effects: freshCopy(effects).slice(0, MAX_EFFECTS) });
  return store([...(await loadChains()).filter((c) => c.name !== chain.name), chain].slice(-MAX_CHAINS));
}
export const deleteChain = async (name: string): Promise<FxChain[]> => store((await loadChains()).filter((c) => c.name !== name));
