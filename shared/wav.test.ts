import { describe, expect, it } from "vitest";
import { decodeWavSamples, encodeWav, foldTail, parseWavHeader } from "./wav";

/** every chunk of a RIFF file, by id (LIST chunks as "LIST:INFO") */
const chunks = (buf: ArrayBuffer) => {
  const v = new DataView(buf), id = (at: number) => String.fromCharCode(...new Uint8Array(buf, at, 4)), out = new Map<string, DataView>();
  let at = 12;
  for (; at + 8 <= buf.byteLength; at += 8 + v.getUint32(at + 4, true) + (v.getUint32(at + 4, true) % 2)) {
    const name = id(at), size = v.getUint32(at + 4, true);
    out.set(name === "LIST" ? `LIST:${id(at + 8)}` : name, new DataView(buf, at + 8, size));
  }
  expect(at).toBe(buf.byteLength); // sizes add up exactly
  expect(v.getUint32(4, true)).toBe(buf.byteLength - 8);
  return out;
};
const text = (d: DataView) => new TextDecoder().decode(d);

describe("WAV files", () => {
  it("32-bit float keeps peaks over 0 dB", () => {
    expect([...decodeWavSamples(encodeWav([Float32Array.of(1.5, -2, 0.25)], 44100, 32)).channelData[0]!]).toEqual([1.5, -2, 0.25]);
  });
  it("16-bit is within half a step of the original", () => {
    const x = Float32Array.from({ length: 999 }, (_, i) => Math.sin(i) * 0.9), back = decodeWavSamples(encodeWav([x], 44100, 16)).channelData[0]!;
    expect(Math.max(...x.map((v, i) => Math.abs(v - back[i]!)))).toBeLessThan(0.5001 / 32768);
  });
  it("carries title, artist, tempo, key and markers, and still reads back", () => {
    const x = [new Float32Array(4411).fill(0.1), new Float32Array(4411).fill(-0.1)]; // odd length: 24-bit mono would need padding
    const buf = encodeWav(x, 44100, 24, { tags: { title: "Nachtflug ♪", artist: "Chris", bpm: 142, key: "F# minor" }, markers: [{ name: "Hook", sample: 1000 }], loop: { beats: 16 } });
    const c = chunks(buf);
    expect(text(c.get("LIST:INFO")!)).toContain("Nachtflug ♪");
    expect(text(c.get("LIST:INFO")!)).toContain("142 BPM, F# minor");
    expect(c.get("bext")!.byteLength).toBe(602);
    const acid = c.get("acid")!;
    expect(acid.getUint32(0, true)).toBe(6); // stretchable, root note known
    expect(acid.getUint16(4, true)).toBe(66);
    expect(acid.getUint32(12, true)).toBe(16);
    expect(acid.getFloat32(20, true)).toBe(142);
    expect(c.get("cue ")!.getUint32(24, true)).toBe(1000);
    expect(text(c.get("LIST:adtl")!)).toContain("Hook");
    expect(parseWavHeader(buf).frames).toBe(4411);
    chunks(encodeWav([x[0]!], 44100, 24, { tags: { title: "odd" } }));
  });
  it("without extras it is the plain 44-byte header", () => {
    expect(encodeWav([new Float32Array(10)], 44100, 16).byteLength).toBe(64);
  });
});

describe("seamless loop", () => {
  it("turns both sides down by the same amount, so the stereo picture stays put", () => {
    const [l, r] = foldTail([Float32Array.of(0.9, 0.4, 0.9), Float32Array.of(0.2, 0.1, 0.2)], 2) as [Float32Array, Float32Array];
    expect(l[0]).toBeCloseTo(0.98, 5);
    expect(r[0]! / l[0]!).toBeCloseTo(0.4 / 1.8, 5);
    expect(foldTail([Float32Array.of(0.9, 0.4, 0.9)], 2, 0)[0]![0]).toBeCloseTo(1.8, 5);
  });
});
