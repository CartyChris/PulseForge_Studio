import { describe, expect, it } from "vitest";
import { hzText, noteOf, parseNumber } from "./text";

describe("numbers in the effect editors", () => {
  it("reads what people type", () => {
    expect(["1.2k", "-3 dB", "3,5", "−6", "+2", ".5", "440Hz"].map(parseNumber)).toEqual([1200, -3, 3.5, -6, 2, 0.5, 440]);
    expect(["", "loud", "-"].map(parseNumber)).toEqual([null, null, null]);
  });
  it("names the note a frequency falls on", () => {
    expect([440, 261.63, 55, 1000].map(noteOf)).toEqual(["A4", "C4", "A1", "B5 +21"]);
    expect([31.5, 440, 1200, 12500].map(hzText)).toEqual(["31.5", "440", "1.20k", "12.5k"]);
  });
});
