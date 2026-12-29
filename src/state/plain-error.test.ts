import { describe, expect, it } from "vitest";
import { plainError } from "./plain-error";

describe("messages people read", () => {
  it("leaves out the kind of exception, wherever it stands", () => {
    expect(plainError(`Import failed: ${new TypeError("no notes in it")}`)).toBe("Import failed: no notes in it");
    expect(plainError(String(new Error("That file is empty")))).toBe("That file is empty");
    expect(plainError("Recorder: NotAllowedError: Permission denied")).toBe("Recorder: Permission denied");
  });
  it("leaves ordinary words alone", () => {
    for (const text of ["Save failed: the disk is full", "Nothing audible to measure", "Loop: bars 1 to 4"]) expect(plainError(text)).toBe(text);
  });
});
