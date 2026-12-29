import { describe, expect, it } from "vitest";
import { applyPanel, editTargets, newPanel, PANEL_TITLE, type PanelKind } from "./panels";
import type { Note } from "../../../shared/project";

const n = (id: string, pitch: number, startTick = 0, velocity = 0.8): Note => ({ id, pitch, startTick, lengthTicks: 96, velocity, pan: 0, probability: 1 });
const part = [n("a", 60, 0, 0.4), n("b", 64, 0, 0.6), n("c", 67, 0, 0.8), n("d", 72, 107, 0.6)];

describe("edit panels", () => {
  it("every panel previews the same notes twice in a row, leaves the originals alone, and copes with nothing", () => {
    const before = JSON.stringify(part);
    const shape = (x: Note[]) => x.map(({ id: _id, ...rest }) => rest);
    for (const kind of Object.keys(PANEL_TITLE) as PanelKind[]) {
      const p = newPanel(kind, 24, part);
      expect(shape(applyPanel(p, part, 384))).toEqual(shape(applyPanel(p, part, 384)));
      expect(applyPanel(p, [], 384)).toEqual([]);
      expect(newPanel(kind, 1, []).kind).toBe(kind);
    }
    expect(JSON.stringify(part)).toBe(before);
  });
  it("velocity starts as no change, then ramps, scales and evens out", () => {
    const p = newPanel("velocity", 24, part);
    if (p.kind !== "velocity") throw new Error("wrong panel");
    expect(applyPanel(p, part, 384)).toEqual(part);
    expect(applyPanel({ ...p, scale: 0.5 }, part, 384).map((x) => x.velocity)).toEqual([0.2, 0.3, 0.4, 0.3]);
    expect(applyPanel({ ...p, ramp: true, from: 0.2, to: 1 }, [part[0]!, part[3]!], 384).map((x) => x.velocity)).toEqual([0.2, 1]);
    expect(new Set(applyPanel({ ...p, compress: 1 }, part, 384).map((x) => x.velocity.toFixed(3))).size).toBe(1);
  });
  it("edits only the selection when there is one, everything when there isn't", () => {
    const up = (x: Note[]) => x.map((m) => ({ ...m, pitch: m.pitch + 1 }));
    const one = editTargets(part, new Set(["d"]), up);
    expect(one.notes.map((x) => x.pitch)).toEqual([60, 64, 67, 73]);
    expect(one.ids).toEqual(["d"]);
    expect(editTargets(part, new Set(["gone"]), up).notes.map((x) => x.pitch)).toEqual([61, 65, 68, 73]);
  });
});
