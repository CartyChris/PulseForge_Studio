import { describe, it, expect } from "vitest";
import { sessionSheet, barBeat, clock } from "./session-sheet";
import { createEmptyProject } from "./project";

const base = { ...createEmptyProject("Night Drive", 120), key: "A", scale: "minor" };

describe("session sheet", () => {
  it("bar.beat and clock math", () => {
    expect(barBeat(0)).toBe("1.1");
    expect(barBeat(96 * 4 * 8 + 96 * 2)).toBe("9.3");
    expect(clock(75)).toBe("1:15");
  });
  it("timestamps markers as comments, sorted, at 120 BPM", () => {
    const p = { ...base, markers: [{ id: "b", name: "hats too loud", tick: 96 * 4 * 8, color: "#fff" }, { id: "a", name: "love this intro", tick: 0, color: "#fff" }] };
    const md = sessionSheet(p, { date: new Date("2026-12-08") });
    expect(md).toContain("# Night Drive");
    expect(md).toContain("120 BPM · A minor");
    const i1 = md.indexOf("love this intro"), i2 = md.indexOf("hats too loud");
    expect(i1).toBeGreaterThan(0);
    expect(i2).toBeGreaterThan(i1);
    expect(md).toContain("**bar 9.1 · 0:16**: hats too loud"); // 8 bars at 120 BPM = 16 s
  });
  it("empty project still gives a usable sheet (no markers message, no crash)", () => {
    const md = sessionSheet(base);
    expect(md).toContain("No markers yet");
    expect(md).not.toContain("## Arrangement");
  });
  it("escapes pipes so a channel name can't break the table", () => {
    const p = { ...base, mixer: { channels: [...base.mixer.channels, { ...base.mixer.channels[0]!, id: "x", kind: "track" as const, name: "Bass | Sub" }] } };
    expect(sessionSheet(p)).toContain("Bass \\| Sub");
  });
});
