import { describe, expect, it } from "vitest";
import { TYPING_KEYS } from "../shared/live-record";
import { clashes, SHORTCUTS } from "./shortcuts";
import type { Tab } from "./state/store";
import { TOOLS } from "./ui/roll/tools";

const PAGES: Tab[] = ["home", "channel-rack", "piano-roll", "playlist", "instrument", "audio-editor", "recording", "mixer", "visualizer", "live"];
const group = (pages: string) => SHORTCUTS.find((g) => (Array.isArray(g.pages) ? g.pages.includes(pages as Tab) : g.pages === pages))!.list.flatMap((x) => x.takes);

describe("keyboard shortcuts", () => {
  it("no key does two things on one page", () => {
    for (const page of PAGES) expect(clashes(page), page).toEqual([]);
  });
  it("the check notices a clash", () => {
    const list = SHORTCUTS.find((g) => g.pages === "all")!.list;
    list.push({ keys: "D", what: "planted", takes: ["d"] });
    try { expect(clashes("piano-roll")).toHaveLength(1); } finally { list.pop(); }
  });
  it("the typing keyboard leaves its own off switch and Record alone, and its letters are all listed", () => {
    const keys = group("typing");
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of ["n", "r", "space", "m"]) expect(keys).not.toContain(k);
    const letters = Object.keys(TYPING_KEYS).map((c) => (c === "Semicolon" ? ";" : c.slice(3).toLowerCase()));
    expect([...keys].sort()).toEqual([...letters, "z", "x", "c", "v"].sort());
  });
  it("every note tool's key is in the Melody list", () => {
    for (const t of TOOLS) expect(group("piano-roll"), t.label).toContain(t.key.toLowerCase());
  });
});
