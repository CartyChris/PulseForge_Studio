import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { decodeWavSamples } from "../../shared/wav";
import { measureLoudness } from "../../shared/loudness";
import { estimateSize, halveRate, runEncode, runZip, type EncodeJob } from "./encode";
import { fileName } from "./file-name";

const RATE = 44100;
const loop = (sec: number, amp: number) => [0, 1].map((c) => Float32Array.from({ length: Math.round(sec * RATE) }, (_, i) => amp * Math.sin((2 * Math.PI * 110 * i) / RATE + c) * (1 + (i % 22050 < 2000 ? 1 : 0))));
const job = (over: Partial<EncodeJob>): EncodeJob => ({ kind: "encode", data: loop(4, 0.4), sampleRate: RATE, formats: ["wav"], bitDepth: 24, mp3Kbps: 320, dither: "tpdf", loudness: { kind: "off" }, tags: { title: "T", bpm: 120, key: "A minor" }, ...over });

describe("finishing an export", () => {
  it("makes every format from one render, with progress", () => {
    const stages: string[] = [], r = runEncode(job({ formats: ["wav", "flac", "mp3"], loudness: { kind: "lufs", lufs: -14, ceilingDb: -1 } }), (s) => stages.push(s));
    expect(r.files.map((f) => f.format)).toEqual(["wav", "flac", "mp3"]);
    expect([...new Set(stages)]).toEqual(["Setting loudness", "Writing WAV", "Writing FLAC", "Writing MP3"]);
    const wav = decodeWavSamples(r.files[0]!.data);
    expect(Math.abs(measureLoudness(wav.channelData, RATE).integrated + 14)).toBeLessThan(0.1);
    expect(r.after.integrated).toBeCloseTo(-14, 0);
  });
  it("a seamless loop still meets itself after limiting", () => {
    const out = decodeWavSamples(runEncode(job({ seamless: true, bitDepth: 32, loudness: { kind: "lufs", lufs: -7, ceilingDb: -1 } })).files[0]!.data).channelData[0]!;
    const inside = Math.max(...Array.from({ length: 2000 }, (_, i) => Math.abs(out[i + 30000]! - out[i + 30001]!)));
    expect(Math.abs(out[out.length - 1]! - out[0]!)).toBeLessThan(inside * 2);
    expect(measureLoudness([out], RATE).truePeak).toBeLessThanOrEqual(-0.99);
  });
  it("says so when a file can't hold the peaks, and only then", () => {
    const hot = loop(1, 0.9);
    expect(runEncode(job({ data: hot })).clipped).toBe(true);
    expect(runEncode(job({ data: hot, bitDepth: 32 })).clipped).toBe(false);
    expect(runEncode(job({ data: hot, loudness: { kind: "peak", peakDb: -1 } })).clipped).toBe(false);
  });
  it("halving the sample rate keeps the music and drops what would fold back", () => {
    const tone = (hz: number) => Float32Array.from({ length: 9600 }, (_, i) => Math.sin((2 * Math.PI * hz * i) / 96000));
    const peak = (x: Float32Array) => Math.max(...x.subarray(100, 4600).map(Math.abs));
    expect(peak(halveRate(tone(18000)))).toBeCloseTo(1, 1);
    expect(peak(halveRate(tone(30000)))).toBeLessThan(0.001);
    expect(new Uint8Array(runEncode(job({ data: [tone(440), tone(440)], sampleRate: 96000, formats: ["mp3"] })).files[0]!.data).length).toBeGreaterThan(1000);
  });
  it("zips stems untouched", () => {
    const back = unzipSync(new Uint8Array(runZip({ kind: "zip", files: [{ name: "a.wav", data: Uint8Array.of(1, 2, 3).buffer }, { name: "Ü.wav", data: Uint8Array.of(4).buffer }] })));
    expect([...back["a.wav"]!]).toEqual([1, 2, 3]);
    expect([...back["Ü.wav"]!]).toEqual([4]);
  });
  it("estimates sizes", () => {
    expect(estimateSize("mp3", 180, { sampleRate: RATE, bitDepth: 24, mp3Kbps: 320 })).toBe(7_200_000);
    expect(estimateSize("wav", 10, { sampleRate: RATE, bitDepth: 16, mp3Kbps: 320 })).toBe(1_764_000);
  });
});

describe("file names", () => {
  const p = { name: "Night/Drive: 2", bpm: 142.5, key: "F#", scale: "minor" };
  it("fills in the pattern and keeps only what file systems allow", () => {
    expect(fileName("{name}_{bpm}bpm_{key}", p)).toBe("Night-Drive- 2_142.5bpm_F#min");
    expect(fileName("{name}_{bpm}bpm_{key}", p, "Kick")).toBe("Night-Drive- 2_142.5bpm_F#min_Kick");
    expect(fileName("{part} - {name}", p, "Kick")).toBe("Kick - Night-Drive- 2");
    expect(fileName("../../x", p)).toBe("-..-x");
    expect(fileName("  ", { ...p, name: "" })).toBe("142.5bpm_F#min");
  });
});
