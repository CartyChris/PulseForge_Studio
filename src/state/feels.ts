/** Your saved feel templates (kept in this browser, shared by all songs). */
import { create } from "zustand";
import { FACTORY_FEELS, type Feel } from "../../shared/feel";
import { idb } from "../storage/db";

const KEY = "feelTemplates";

export const useFeels = create<{ mine: Feel[]; load(): Promise<void>; save(f: Feel): Promise<void>; remove(id: string): Promise<void> }>((set, get) => ({
  mine: [],
  async load() { set({ mine: (await idb.get<Feel[]>("kv", KEY)) ?? [] }); },
  async save(f) {
    await get().load(); // another tab may have saved one since
    const mine = [...get().mine.filter((x) => x.name !== f.name), f];
    await idb.put("kv", mine, KEY);
    set({ mine });
  },
  async remove(id) {
    await get().load();
    const mine = get().mine.filter((x) => x.id !== id);
    await idb.put("kv", mine, KEY);
    set({ mine });
  },
}));

export const allFeels = (mine: Feel[]): Feel[] => [...mine, ...FACTORY_FEELS];
