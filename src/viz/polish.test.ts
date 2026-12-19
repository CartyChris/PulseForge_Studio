import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AdaptiveScale } from "./renderer";
import { guarded, SCENES } from "./scenes";

const css = readFileSync("src/styles.css", "utf8");
const rule = (sel: string) => css.match(new RegExp(`^${sel.replace(/[.*>]/g, "\\$&")} \\{([^}]*)\\}`, "m"))?.[1] ?? "";

describe("visualizer stability", () => {
  it("every scene can be wrapped by the bad-pixel guard", () => {
    for (const s of SCENES) {
      const g = guarded(s.frag);
      expect(g.match(/void sceneMain\(\)/g), s.id).toHaveLength(1);
      expect(g.match(/void main\(\)/g), s.id).toHaveLength(1);
    }
  });

  it("render quality drops at once, and does not flip back and forth", () => {
    const a = new AdaptiveScale();
    a.step(40);
    expect(a.scale).toBeLessThan(1);
    // a machine that is only fast enough at the lower size: each retry must come later than the last
    let changes = 0, last = a.scale;
    for (let i = 0; i < 600; i++) { a.step(a.scale > 0.9 ? 40 : 12); if (a.scale !== last) { changes++; last = a.scale; } }
    expect(changes).toBeLessThan(14);
    // and one that has recovered gets its full size back
    const b = new AdaptiveScale();
    b.step(40);
    for (let i = 0; i < 20; i++) b.step(10);
    expect(b.scale).toBe(1);
  });

  it("the play button is centred by layout, not by a transform its entry animation overrides", () => {
    for (const sel of [".viz-hint", ".viz-title"]) {
      const r = rule(sel);
      expect(r, sel).toContain("inset: 0");
      expect(r, sel).not.toContain("translate");
    }
  });
});
