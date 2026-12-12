import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fitAdvice, parseGgufHeader, quantFromName } from "./gguf";
import { engineStopped } from "../src/ai/ondevice";

const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

describe("gguf", () => {
  it("reads a real model file's header", () => {
    const f = join(mkdtempSync(join(tmpdir(), "gguf-")), "t.gguf");
    execFileSync("node", ["scripts/make-test-gguf.mjs", f]);
    const info = parseGgufHeader(ab(readFileSync(f)));
    expect(info.problem).toBeNull();
    expect(info.arch).toBe("llama");
    expect(info.version).toBe(3);
    expect(JSON.stringify(info)).toContain("llama");
  });
  it("refuses what isn't a model", () => {
    expect(parseGgufHeader(ab(Buffer.from("hello, this is a text file and not a model"))).problem).toMatch(/isn't a GGUF/);
  });
  it("names quantizations and sizes advice", () => {
    expect(quantFromName("Qwen3-0.6B-Q4_K_M.gguf")).toBe("Q4_K_M");
    expect(fitAdvice(500e6, true).level).toBe("ok");
    expect(fitAdvice(2e9, true).level).toBe("big");
  });
});

describe("engineStopped", () => {
  it("tells memory from engine errors, and passes ordinary ones through", () => {
    expect(engineStopped("RangeError: Array buffer allocation failed")).toMatch(/memory/);
    expect(engineStopped("RuntimeError: Invalid typed array length: 1163217991")).toMatch(/engine hit an error/);
    expect(engineStopped("TypeError: fetch failed")).toBe("");
  });
});
