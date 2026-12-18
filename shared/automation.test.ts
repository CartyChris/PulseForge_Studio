import { describe, expect, it } from "vitest";
import { automationMoves, automationValueAt, withPoint } from "./automation";

const pts = [{ tick: 0, value: 0, curve: 0 }, { tick: 96, value: 1, curve: 0 }, { tick: 192, value: 1, curve: 0 }];

describe("automation curves", () => {
  it("holds outside the points and is straight at curve 0", () => {
    expect(automationValueAt(pts, -5)).toBe(0);
    expect(automationValueAt(pts, 48)).toBeCloseTo(0.5);
    expect(automationValueAt(pts, 500)).toBe(1);
  });
  it("curve bends both ways and keeps the ends", () => {
    const bent = (curve: number) => automationValueAt([{ ...pts[0]!, curve }, pts[1]!], 48);
    expect(bent(1)).toBeLessThan(0.2);
    expect(bent(-1)).toBeGreaterThan(0.8);
  });
  it("moves join up, never share a tick, and land on every point", () => {
    const moves = automationMoves(pts, 0, 192);
    expect(new Set(moves.map((m) => m.tick)).size).toBe(moves.length);
    for (let i = 2; i < moves.length; i++) expect(moves[i]!.tick).toBe(moves[i - 1]!.tick + moves[i - 1]!.rampTicks);
    expect(moves.at(-1)).toMatchObject({ value: 1 });
    expect(moves.at(-1)!.tick + moves.at(-1)!.rampTicks).toBe(96); // nothing to do on the flat part
  });
  it("a trimmed clip starts part-way along, even where the line is flat", () => {
    expect(automationMoves(pts, 48, 192)[0]).toMatchObject({ tick: 48, value: 0.5, rampTicks: 0 });
    expect(automationMoves(pts, 120, 192)).toEqual([{ tick: 120, value: 1, rampTicks: 0 }]);
  });
  it("a new point replaces one on the same tick", () => {
    expect(withPoint(pts, { tick: 96, value: 0.3, curve: 0 }).map((p) => p.value)).toEqual([0, 0.3, 1]);
  });
});
