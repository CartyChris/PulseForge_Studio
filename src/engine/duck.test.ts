import fs from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, it, expect } from "vitest";

type Follower = { port: { onmessage: ((e: unknown) => void) | null }; process(i: Float32Array[][], o: Float32Array[][], p: Record<string, number[]>): boolean };
function follower(): Follower {
  let made: (new () => Follower) | null = null;
  vm.runInNewContext(fs.readFileSync(fileURLToPath(new URL("../../public/worklets/duck-follower.js", import.meta.url)), "utf8"), {
    sampleRate: 48000, AudioWorkletProcessor: class { port = { onmessage: null }; }, registerProcessor: (_: string, c: never) => { made = c; },
  });
  return new made!();
}

describe("sidechain follower", () => {
  it("lets go when it is told its strip is gone, and not before", () => {
    const f = follower(), run = () => f.process([[new Float32Array(128).fill(0.5)]], [[new Float32Array(128)]], { attack: [0.005], release: [0.1] });
    expect([run(), run()]).toEqual([true, true]);
    f.port.onmessage!({ data: "stop" });
    expect(run()).toBe(false);
  });
});
