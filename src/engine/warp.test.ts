import { describe, expect, it } from "vitest";
import { warp } from "./chop";
import { buildEventList } from "./events";
import { regionEvents } from "./playback-plan";
import { applyCommand } from "../state/commands";
import { createEmptyProject, type Clip, type Project } from "../../shared/project";

const RATE = 22050;
const tone = (hz: number, sec: number) => Float32Array.from({ length: Math.round(RATE * sec) }, (_, i) => Math.sin((2 * Math.PI * hz * i) / RATE) * 0.5);
const pitchOf = (x: Float32Array) => { const a = x.subarray(x.length >> 2, (x.length * 3) >> 2); let z = 0; for (let i = 1; i < a.length; i++) if (a[i - 1]! < 0 && a[i]! >= 0) z++; return (z * RATE) / a.length; };

describe("warp: length and pitch on their own", () => {
  for (const [stretch, semis] of [[2, 0], [0.5, 0], [1, 12], [1, -7], [1.5, 5], [4, 24]] as const) {
    it(`×${stretch} length, ${semis} st`, () => {
      const out = warp([tone(220, 1)], RATE, stretch, semis)[0]!;
      expect(out.length).toBe(Math.round(RATE * stretch));
      const want = 220 * 2 ** (semis / 12);
      expect(Math.abs(pitchOf(out) - want) / want).toBeLessThan(0.03);
    });
  }
});

/** one 4 s sample at 120 BPM: 1 bar = 384 ticks = 2 s */
function withClip(patch: Partial<Clip>): Project {
  let p = createEmptyProject("t", 120);
  p = { ...p, assets: [{ id: "a", name: "a", durationSec: 4, sampleRate: 44100, channels: 2, source: "import", blobKey: "k", originalBlobKey: null, licenseNote: "", tags: [], favorite: false, bpmEstimate: null, keyEstimate: null, aiMeta: null }] };
  p = applyCommand(p, { type: "createTrack", name: "A", kind: "audio", color: "#fff" });
  p = applyCommand(p, { type: "placeAudioClip", trackId: p.tracks[0]!.id, assetId: "a", startTick: 0 });
  return { ...p, clips: p.clips.map((c) => ({ ...c, lengthTicks: 384 * 4, ...patch })) };
}

describe("stretched clip timing", () => {
  it("twice as long lasts twice as long, half lasts half", () => {
    expect(buildEventList(withClip({ stretch: 2 })).audio[0]!.durSec).toBeCloseTo(8);
    expect(buildEventList(withClip({ stretch: 0.5 })).audio[0]!.durSec).toBeCloseTo(2);
  });
  it("tape pitch changes the length, keepLength doesn't", () => {
    expect(buildEventList(withClip({ pitchSemitones: 12 })).audio[0]!.durSec).toBeCloseTo(2);
    expect(buildEventList(withClip({ pitchSemitones: 12, keepLength: true })).audio[0]!.durSec).toBeCloseTo(4);
  });
  for (const patch of [{ stretch: 2 }, { stretch: 0.5 }, { pitchSemitones: 7 }, { pitchSemitones: 7, keepLength: true }]) {
    it(`a split clip carries on where it was cut: ${JSON.stringify(patch)}`, () => {
      const whole = withClip(patch);
      const cut = applyCommand(whole, { type: "splitClip", clipId: whole.clips[0]!.id, atTick: 192 });
      const right = buildEventList(cut).audio[1]!;
      const region = regionEvents(buildEventList(whole), 192, 384 * 4, 120).audio[0]!; // the same moment, reached by playing through
      expect(right.offsetSec).toBeCloseTo(region.offsetSec);
    });
  }
});
