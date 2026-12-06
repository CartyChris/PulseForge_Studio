import { describe, it, expect } from "vitest";
import { appHeight, type ViewportSample } from "./viewport";

// iPhone Air: 420x912 pt, ~68 pt status-bar inset
const air: ViewportSample = { innerWidth: 420, innerHeight: 912, screenWidth: 420, screenHeight: 912, safeTop: 68, standalone: true, ios: true };

describe("appHeight (iOS home-screen viewport fix)", () => {
  it("extends to the full screen when the standalone viewport is short by the top inset (the bug)", () => {
    expect(appHeight({ ...air, innerHeight: 912 - 68 })).toBe(912);
    expect(appHeight({ ...air, innerHeight: 912 - 62, safeTop: 62 })).toBe(912);
  });
  it("leaves a correct viewport alone (negative control)", () => {
    expect(appHeight(air)).toBe(912);
    expect(appHeight({ ...air, innerHeight: 900 })).toBe(900); // gap 12 < 16: not the bug shape
  });
  it("never touches Safari tabs, other platforms, or a viewport with no top inset", () => {
    const short = { ...air, innerHeight: 844 };
    expect(appHeight({ ...short, standalone: false })).toBe(844);
    expect(appHeight({ ...short, ios: false })).toBe(844);
    expect(appHeight({ ...short, safeTop: 0 })).toBe(844); // system draws the bar; layer already starts below it
  });
  it("ignores bigger shrinks such as the keyboard", () => {
    expect(appHeight({ ...air, innerHeight: 520 })).toBe(520);
  });
  it("uses the short screen side in landscape", () => {
    expect(appHeight({ ...air, innerWidth: 912, innerHeight: 420 - 20, safeTop: 20 })).toBe(420);
  });
});
