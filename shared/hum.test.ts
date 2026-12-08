import { describe, it, expect } from "vitest";
import { yinPitch, humToNotes, snapMidi } from "./hum";

const SR = 44100;
function tone(hz: number, sec: number, harmonics = true): Float32Array {
  const n = Math.floor(sec * SR); const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    out[i] = 0.4 * Math.sin(2 * Math.PI * hz * t) + (harmonics ? 0.2 * Math.sin(4 * Math.PI * hz * t) + 0.1 * Math.sin(6 * Math.PI * hz * t) : 0);
  }
  return out;
}
const concat = (...a: Float32Array[]) => { const out = new Float32Array(a.reduce((s, x) => s + x.length, 0)); let o = 0; for (const x of a) { out.set(x, o); o += x.length; } return out; };

describe("hum-to-melody", () => {
  it("YIN finds the fundamental of a harmonic-rich voice-like tone (not an octave error)", () => {
    for (const hz of [110, 196, 261.63, 440, 660]) {
      const f = yinPitch(tone(hz, 0.1).subarray(0, 2048), SR);
      expect(Math.abs(1200 * Math.log2(f / hz))).toBeLessThan(15); // within 15 cents
    }
  });
  it("silence and noise-floor input are unvoiced (negative control)", () => {
    expect(yinPitch(new Float32Array(2048), SR)).toBe(0);
    const quiet = tone(220, 0.1).subarray(0, 2048).map((v) => v * 0.005);
    expect(yinPitch(quiet, SR)).toBe(0);
  });
  it("a hummed C–E–G with gaps becomes three quantized notes in order", () => {
    const gap = new Float32Array(Math.floor(0.12 * SR));
    const audio = concat(tone(261.63, 0.5), gap, tone(329.63, 0.5), gap, tone(392, 0.5));
    const notes = humToNotes(audio, SR, 120, "C", "major");
    expect(notes.map((n) => n.pitch)).toEqual([60, 64, 67]);
    expect(notes[0]!.startTick).toBe(0);
    for (let i = 1; i < notes.length; i++) expect(notes[i]!.startTick).toBeGreaterThan(notes[i - 1]!.startTick);
    for (const n of notes) expect(n.startTick % 24).toBe(0);
  });
  it("an off-key hum snaps into the scale", () => {
    expect(snapMidi(60.8, "C", "major")).toBe(60); // sharp-ish C → C
    expect(snapMidi(61.2, "C", "major")).toBe(62); // nearer D → D
    expect(snapMidi(63.4, "C", "minor")).toBe(63); // Eb is in C minor
    expect([60, 62]).toContain(snapMidi(61, "C", "major"));
  });
});
