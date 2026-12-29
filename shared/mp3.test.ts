import { describe, expect, it } from "vitest";
import { id3Key } from "./audio-tags";
import { encodeMp3 } from "./mp3";
import { HUFFMAN, QUAD_CODES, QUAD_LENGTHS, WINDOW } from "./mp3-tables";

// How it sounds is measured through a real decoder in e2e/export.spec.ts; here: is every file well formed?
const RATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const beat = (sec: number, rate = 44100): Float32Array[] => [0, 1].map((c) => Float32Array.from({ length: Math.round(sec * rate) }, (_, i) => {
  const t = i / rate, k = t % 0.4;
  return 0.6 * Math.exp(-k * 12) * Math.sin(350 * k) + 0.15 * Math.sin(2800 * t + c) + 0.1 * Math.exp(-(t % 0.2) * 50) * Math.sin(i * i * 0.37);
}));

/** Walk the file frame by frame, following the side information, as a player does. */
function walk(file: Uint8Array) {
  const tagSize = 10 + ((file[6]! << 21) | (file[7]! << 14) | (file[8]! << 7) | file[9]!);
  let at = tagSize, frames = 0, stored = 0;
  const bitrates = new Set<number>(), blocks = new Set<number>();
  while (at < file.length) {
    expect((file[at]! << 8) | file[at + 1]!).toBe(0xfffb);
    const rate = file[at + 2]! & 4 ? 48000 : 44100, kbps = RATES[file[at + 2]! >> 4]!, mono = file[at + 3]! >> 6 === 3, side = mono ? 17 : 32;
    const size = Math.floor((144000 * kbps) / rate) + ((file[at + 2]! >> 1) & 1);
    let bit = (at + 4) * 8;
    const read = (n: number) => { let v = 0; for (; n > 0; n--, bit++) v = v * 2 + ((file[bit >> 3]! >> (7 - (bit & 7))) & 1); return v; };
    const info = frames === 0 && String.fromCharCode(...file.subarray(at + 4 + side, at + 8 + side)) === "Info";
    if (!info) {
      bitrates.add(kbps);
      const back = read(9);
      expect(back).toBeLessThanOrEqual(stored); // may only reach back to bytes that exist
      bit += mono ? 5 + 4 : 3 + 8;
      let bits = 0;
      for (let g = 0; g < (mono ? 2 : 4); g++) {
        bits += read(12);
        expect(read(9)).toBeLessThanOrEqual(288);
        read(12);
        if (read(1)) { blocks.add(read(2)); bit += 20; } else bit += 22;
        bit += 3;
      }
      stored = back + size - 4 - side - Math.ceil(bits / 8);
      expect(stored).toBeGreaterThanOrEqual(0); // never more music than room
      stored = Math.min(511, stored);
    }
    frames++;
    at += size;
  }
  expect(at).toBe(file.length); // no half frame at the end
  return { frames, tagSize, bitrates, blocks };
}

describe("MP3", () => {
  it("every frame is valid at every bitrate and rate, mono and stereo", () => {
    for (const bitrate of [128, 192, 256, 320]) for (const sampleRate of [44100, 48000]) for (const data of [beat(1.3, sampleRate), [beat(0.7, sampleRate)[0]!]]) {
      const w = walk(encodeMp3(data, { sampleRate, bitrate }));
      expect([...w.bitrates]).toEqual([bitrate]);
      expect((w.frames - 1) * 1152).toBeGreaterThanOrEqual(data[0]!.length + 1104 + 529); // room for the decoder's own delay
    }
  });
  it("switches to short blocks on hits, so they stay sharp, and only then", () => {
    expect([...walk(encodeMp3(beat(2), { sampleRate: 44100, bitrate: 192 })).blocks].sort()).toEqual([1, 2, 3]);
    const hum = Float32Array.from({ length: 44100 }, (_, i) => 0.3 * Math.sin(i / 30) * Math.min(1, i / 9000));
    expect(walk(encodeMp3([hum, hum], { sampleRate: 44100, bitrate: 192 })).blocks.has(2)).toBe(false);
  });
  it("copes with silence, one sample, over-range, NaN and noise", () => {
    let s = 3;
    const noise = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 2147483648 - 1; };
    for (const x of [new Float32Array(5000), Float32Array.of(0.5), new Float32Array(5000).fill(9), new Float32Array(5000).fill(NaN), Float32Array.from({ length: 20000 }, noise)]) walk(encodeMp3([x, x], { sampleRate: 44100, bitrate: 320 }));
  });
  it("carries exact length, title, artist, whole-number tempo and key", () => {
    const n = 50001, file = encodeMp3([new Float32Array(n)], { sampleRate: 44100, bitrate: 192, tags: { title: "Nacht ♪", artist: "Zoë", bpm: 141.6, key: "F# minor", cover: { mime: "image/jpeg", data: Uint8Array.of(0xff, 0xd8, 7) } } });
    const w = walk(file), at = w.tagSize + 4 + 17, gap = (file[at + 141]! << 16) | (file[at + 142]! << 8) | file[at + 143]!;
    expect((w.frames - 1) * 1152 - (gap >> 12) - (gap & 4095)).toBe(n);
    const latin = String.fromCharCode(...file.subarray(0, w.tagSize)), utf16 = String.fromCharCode(...new Uint8Array(Uint16Array.from([..."Nacht ♪"].map((c) => c.charCodeAt(0))).buffer));
    expect(latin.startsWith("ID3\u0003")).toBe(true);
    expect(latin.includes(utf16)).toBe(true);
    for (const w2 of ["Zoë", "TBPM", "\u0000142", "TKEY", "F#m", "image/jpeg"]) expect(latin.includes(w2)).toBe(true);
  });
  it("says no to what MP3 can't do", () => {
    expect(() => encodeMp3(beat(0.1), { sampleRate: 96000, bitrate: 320 })).toThrow(/44.1 or 48/);
    expect(() => encodeMp3(beat(0.1), { sampleRate: 44100, bitrate: 300 })).toThrow(/300/);
  });
});

describe("the standard's tables", () => {
  it("each Huffman table is a complete code: no word starts another, none is missing", () => {
    for (const [codes, lengths] of [...Object.values(HUFFMAN).map((h) => [h.codes, h.lengths] as const), [QUAD_CODES, QUAD_LENGTHS] as const]) {
      expect(lengths.reduce((sum, l) => sum + 2 ** -l, 0)).toBe(1);
      const words = codes.map((c, i) => c.toString(2).padStart(lengths[i]!, "0")).sort();
      for (let i = 1; i < words.length; i++) expect(words[i]!.startsWith(words[i - 1]!)).toBe(false);
    }
  });
  it("the filter window has the standard's peak and length", () => { expect(WINDOW).toHaveLength(257); expect(WINDOW[256]! / 65536).toBeCloseTo(1.144989, 6); });
  it("keys are written the way DJ software reads them", () => {
    expect(["C major", "F# minor", "Bb dorian", "A blues", "", "H minor"].map(id3Key)).toEqual(["C", "F#m", "Bbm", "Am", "", ""]);
  });
});
