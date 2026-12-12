/** A prompt another page hands to AI Chat ("AI ▸ Continue"). Kept in a store so it survives the page still loading. */
import { create } from "zustand";
export type ChatMode = "create" | "ask" | "compose" | "edit" | "lyrics" | "mix";
export const useChatDraft = create<{ text: string; mode: ChatMode | null }>(() => ({ text: "", mode: null }));
