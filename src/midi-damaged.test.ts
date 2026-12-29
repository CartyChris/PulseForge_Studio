/** Files that lie about themselves: they may be refused, but must never freeze the studio or put something in a song it can't be saved with. */
import { describe, expect, it } from "vitest";
import { NoteSchema } from "../shared/project";
import { decodeWavSamples, encodeWav, parseWavHeader } from "../shared/wav";
import { seeded } from "../shared/rolltools";
import { parseMidi, writeMidi } from "./midi";

const midi = (division: number, track: number[], claim = track.length) => new Uint8Array([
  0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, division >> 8, division & 255, 0x4d, 0x54, 0x72, 0x6b, (claim >>> 24) & 255, (claim >> 16) & 255, (claim >> 8) & 255, claim & 255, ...track]).buffer;

describe("damaged MIDI files", () => {
  it("a track that claims 4 GB ends where the file ends", () => {
    const t = Date.now();
    expect(parseMidi(midi(96, [0, 0x90, 60, 100, 96, 0x80, 60, 0], 0xffffffff)).notes).toHaveLength(1);
    expect(Date.now() - t).toBeLessThan(500);
  });
  it("zero ticks per beat is refused, a mad tempo is brought in range", () => {
    expect(() => parseMidi(midi(0, [0, 0x90, 60, 100]))).toThrow(/damaged/);
    expect(parseMidi(midi(96, [0, 0xff, 0x51, 3, 0, 0, 1])).bpm).toBe(400);
    expect(parseMidi(midi(96, [0, 0xff, 0x51, 3, 0, 0, 0])).bpm).toBeNull();
  });
  it("a note that is never let go, or struck twice, is kept", () => {
    expect(parseMidi(midi(96, [0, 0x90, 60, 100, 48, 0x90, 60, 90, 48, 0xff, 0x2f, 0])).notes.map((n) => [n.startTick, n.lengthTicks])).toEqual([[0, 48], [48, 48]]);
  });
  it("3,000 files with random bytes changed: every note that comes in is a valid one", () => {
    const r = seeded(3), good = new Uint8Array(writeMidi([{ name: "x", channel: 0, notes: Array.from({ length: 12 }, (_, i) => ({ pitch: 50 + i, startTick: i * 24, lengthTicks: 30, velocity: 0.8 })) }], 120));
    for (let i = 0; i < 3000; i++) {
      const b = good.slice();
      for (let k = 0; k < 4; k++) b[14 + Math.floor(r() * (b.length - 14))] = Math.floor(r() * 256);
      let notes;
      try { notes = parseMidi(b.buffer).notes; } catch { continue; }
      for (const n of notes) expect(NoteSchema.safeParse(n).success, JSON.stringify(n)).toBe(true);
    }
  });
});

describe("damaged WAV files", () => {
  const wav = () => encodeWav([new Float32Array(100).fill(0.5)], 44100, 16);
  it("claiming more audio than they hold give what is there", () => {
    const b = wav(), v = new DataView(b);
    v.setUint32(40, 0xfffffff0, true);
    expect(parseWavHeader(b).frames).toBe(100);
    expect(decodeWavSamples(b).channelData[0]).toHaveLength(100);
  });
  it("with an impossible sample size are refused", () => {
    for (const bits of [0, 7, 999]) { const b = wav(); new DataView(b).setUint16(34, bits, true); expect(() => parseWavHeader(b)).toThrow(/Malformed/); }
  });
  it("cut anywhere throw an ordinary error or decode", () => {
    const b = wav();
    for (let n = 0; n < b.byteLength; n += 3) { try { decodeWavSamples(b.slice(0, n)); } catch (e) { expect(e).toBeInstanceOf(Error); } }
  });
});
