import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Md5, encodeFlac } from "./flac";

/** A small FLAC reader written from the format's description (RFC 9639), sharing nothing with the encoder. */
function decode(file: Uint8Array) {
  let bit = 0;
  const read = (n: number) => { let v = 0; for (; n > 0; n--, bit++) v = v * 2 + ((file[bit >> 3]! >> (7 - (bit & 7))) & 1); return v; };
  const signed = (n: number) => { const v = read(n); return v >= 2 ** (n - 1) ? v - 2 ** n : v; };
  const crc = (from: number, to: number, bits: number, poly: number) => { let c = 0; const top = 2 ** (bits - 1); for (let i = from; i < to; i++) { c ^= file[i]! << (bits - 8); for (let k = 0; k < 8; k++) c = (c & top ? (c << 1) ^ poly : c << 1) & (2 ** bits - 1); } return c; };
  expect(String.fromCharCode(...file.subarray(0, 4))).toBe("fLaC");
  bit = 32;
  const blocks = new Map<number, Uint8Array>();
  for (let last = 0; !last; ) { last = read(1); const type = read(7), size = read(24); blocks.set(type, file.subarray(bit / 8, bit / 8 + size)); bit += size * 8; }
  const start = bit / 8, info = blocks.get(0)!;
  const rate = (info[10]! << 12) | (info[11]! << 4) | (info[12]! >> 4), channels = ((info[12]! >> 1) & 7) + 1, depth = (((info[12]! & 1) << 4) | (info[13]! >> 4)) + 1;
  const total = new DataView(info.buffer, info.byteOffset).getUint32(14);
  const out: number[][] = Array.from({ length: channels }, () => []);
  while (out[0]!.length < total) {
    const from = bit / 8;
    expect(read(16)).toBe(0xfff8);
    const sizeCode = read(4); read(4);
    const mode = read(4); read(4);
    let lead = read(8);
    while (lead & 0x40) { read(8); lead = (lead << 1) & 0xff; }
    const n = sizeCode === 12 ? 4096 : read(16) + 1;
    expect(crc(from, bit / 8, 8, 7)).toBe(read(8));
    const subs = Array.from({ length: channels }, (_, c) => {
      const bps = depth + ((mode === 8 && c === 1) || (mode === 9 && c === 0) || (mode === 10 && c === 1) ? 1 : 0);
      read(1);
      const type = read(6);
      read(1);
      if (type === 0) return new Array<number>(n).fill(signed(bps));
      if (type === 1) return Array.from({ length: n }, () => signed(bps));
      const order = type >= 32 ? type - 31 : type - 8, x = Array.from({ length: order }, () => signed(bps));
      let shift = 0, coefs = [[], [1], [2, -1], [3, -3, 1], [4, -6, 4, -1]][order] ?? [];
      if (type >= 32) { const p = read(4) + 1; shift = read(5); coefs = Array.from({ length: order }, () => signed(p)); }
      const wide = read(2), parts = 2 ** read(4);
      for (let p = 0; p < parts; p++) {
        const k = read(wide ? 5 : 4);
        for (let i = p ? 0 : order; i < n / parts; i++) {
          let q = 0;
          while (!read(1)) q++;
          const u = q * 2 ** k + read(k);
          x.push((u % 2 ? -(u + 1) / 2 : u / 2) + Math.floor(coefs.reduce((s, c, j) => s + c * x[x.length - 1 - j]!, 0) / 2 ** shift));
        }
      }
      return x;
    });
    bit = Math.ceil(bit / 8) * 8;
    expect(crc(from, bit / 8, 16, 0x8005)).toBe(read(16));
    const [a, b] = subs as [number[], number[]];
    for (let i = 0; i < n; i++) {
      if (channels === 1) out[0]!.push(a[i]!);
      else if (mode === 8) { out[0]!.push(a[i]!); out[1]!.push(a[i]! - b[i]!); }
      else if (mode === 9) { out[0]!.push(a[i]! + b[i]!); out[1]!.push(b[i]!); }
      else if (mode === 10) { const s = b[i]!, m = a[i]! * 2 + (s & 1); out[0]!.push((m + s) / 2); out[1]!.push((m - s) / 2); }
      else { out[0]!.push(a[i]!); out[1]!.push(b[i]!); }
    }
  }
  expect(bit / 8).toBe(file.length);
  return { out, rate, depth, blocks, start };
}

let s = 9;
const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296 - 0.5; };
const ints = (n: number, bits: number, f: (i: number) => number) => Int32Array.from({ length: n }, (_, i) => Math.max(-(2 ** (bits - 1)), Math.min(2 ** (bits - 1) - 1, Math.round(f(i) * 2 ** (bits - 1)))));

describe("FLAC", () => {
  const SHAPES: Array<[string, (i: number, c: number) => number, number]> = [
    ["music-like", (i, c) => 0.4 * Math.sin(i / 40) + 0.2 * Math.sin(i / 7 + c) + 0.02 * rnd(), 9000],
    ["white noise at full level", () => rnd() * 2, 5000],
    ["full-scale square", (i, c) => ((i >> (5 + c)) & 1 ? 1 : -1), 4096],
    ["silence", () => 0, 4500],
    ["the same in both ears", (i) => 0.5 * Math.sin(i / 25), 4096],
    ["five samples", (i) => i / 9 - 0.3, 5],
  ];
  for (const bits of [16, 24] as const) for (const [name, f, n] of SHAPES) {
    it(`${bits}-bit ${name}: every sample comes back`, () => {
      const pcm = [0, 1].map((c) => ints(n, bits, (i) => f(i, c))), d = decode(encodeFlac(pcm, { sampleRate: 48000, bitDepth: bits }));
      expect(d.depth).toBe(bits);
      expect(d.rate).toBe(48000);
      for (const c of [0, 1]) expect(pcm[c]!.every((v, i) => v === d.out[c]![i])).toBe(true);
      const raw = Buffer.alloc((n * 2 * bits) / 8);
      for (let i = 0; i < n; i++) for (const c of [0, 1]) raw.writeIntLE(pcm[c]![i]!, ((i * 2 + c) * bits) / 8, bits / 8);
      expect(Buffer.from(d.blocks.get(0)!.subarray(18, 34)).toString("hex")).toBe(createHash("md5").update(raw).digest("hex"));
    });
  }
  it("mono works too, and music gets clearly smaller", () => {
    const pcm = [ints(44100, 16, (i) => 0.4 * Math.sin(i / 40) * Math.exp(-(i % 11025) / 4000))], file = encodeFlac(pcm, { sampleRate: 44100, bitDepth: 16 });
    expect(decode(file).out[0]!.every((v, i) => v === pcm[0]![i])).toBe(true);
    expect(file.length).toBeLessThan(88200 * 0.35);
  });
  it("seek points land on real frames; tags and cover are in place", () => {
    const pcm = [ints(8000 * 12, 16, (i) => 0.3 * Math.sin(i / 20))];
    const file = encodeFlac(pcm, { sampleRate: 8000, bitDepth: 16, tags: { title: "Lädt", artist: "Me", bpm: 90, key: "A minor", cover: { mime: "image/png", data: Uint8Array.of(1, 2, 3), width: 5, height: 6 } } });
    const d = decode(file), seek = d.blocks.get(3)!, v = new DataView(seek.buffer, seek.byteOffset);
    expect(seek.length / 18).toBe(3);
    for (let i = 0; i < 3; i++) { const at = d.start + v.getUint32(i * 18 + 12); expect((file[at]! << 8) | file[at + 1]!).toBe(0xfff8); }
    const words = new TextDecoder().decode(d.blocks.get(4)!);
    for (const w of ["TITLE=Lädt", "ARTIST=Me", "BPM=90", "INITIALKEY=Am"]) expect(words).toContain(w);
    expect([...d.blocks.get(6)!.slice(-3)]).toEqual([1, 2, 3]);
  });
  it("MD5 matches Node's at every block boundary", () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 200]) { const x = new Uint8Array(n).fill(n), m = new Md5(); m.update(x.subarray(0, n >> 1)); m.update(x.subarray(n >> 1)); expect(Buffer.from(m.digest()).toString("hex")).toBe(createHash("md5").update(x).digest("hex")); }
  });
});
