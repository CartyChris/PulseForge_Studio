import { describe, it, expect } from "vitest";
import { randomRow } from "./randomize";
import { BRAIN_STYLES } from "../../engine/beat-brain";

describe("randomize one row", () => {
  it("a random snare still has its backbeat, a random kick its downbeat", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const at = (role: string, style: "boom-bap" | "house") => new Set(randomRow(role, 32, seed * 104729, style).map((s) => s.index));
      const snare = at("snare", "boom-bap"), houseSnare = at("snare", "house");
      for (const i of [4, 12, 20, 28]) { expect(snare.has(i)).toBe(true); expect(houseSnare.has(i)).toBe(true); }
      expect(at("kick", "boom-bap").has(0)).toBe(true);
    }
  });
  it("every drum in every style gets a part, never a wall of hits, that fits any length", () => {
    for (const style of BRAIN_STYLES) for (const role of ["kick", "snare", "clap", "hat-closed", "hat-open", "ride", "cowbell", "tom-low"]) for (const len of [5, 16, 48, 100]) {
      const row = randomRow(role, len, 12345 + len, style);
      expect(row.length).toBeGreaterThan(0);
      expect(new Set(row.map((s) => s.index)).size).toBe(row.length);
      expect(Math.max(...row.map((s) => s.index))).toBeLessThan(len);
    }
  });
  it("another roll gives another part", () => {
    const parts = new Set(Array.from({ length: 12 }, (_, k) => JSON.stringify(randomRow("kick", 16, (k + 1) * 7919))));
    expect(parts.size).toBeGreaterThan(3);
  });
});
