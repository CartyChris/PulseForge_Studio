/** Render the busiest eight bars and measure them: shared by "Check my mix" and Match EQ. */
import { engine } from "../../engine/engine";
import { buildEventList } from "../../engine/events";
import { measureLoudness } from "../../engine/master-meter";
import { busiestRegion, playableSong, type MixSound } from "../../engine/mix-check";
import { renderProject } from "../../engine/render";
import { averageBands } from "../../engine/spectrum";
import { useStudio } from "../../state/store";
import { ticksPerBar } from "../../../shared/time";
import { secBetween, tempoOf } from "../../../shared/tempo";
import type { Project } from "../../../shared/project";

export interface Listened { project: Project; sound: MixSound; region: { fromTick: number; toTick: number }; bars: [number, number] }

export async function listenToMix(): Promise<Listened | null> {
  await engine.init();
  const s = useStudio.getState(), project = playableSong(s.project, s.selection.patternId);
  const bar = ticksPerBar(project.timeSignature), region = busiestRegion(buildEventList(project), bar);
  const r = await renderProject(project, (id) => engine.getAssetBuffer(id), { ...region, tailSec: 0.1, sampleRate: 44100 }, "mix-check");
  if (!r) return null;
  const length = Math.round(secBetween(tempoOf(project), region.fromTick, region.toTick) * r.sampleRate);
  const channelData = r.channelData.map((c) => c.subarray(0, length));
  return {
    project, region, bars: [region.fromTick / bar + 1, region.toTick / bar],
    sound: { channelData, sampleRate: r.sampleRate, loudness: await measureLoudness(channelData, r.sampleRate), bands: await averageBands(channelData, r.sampleRate) },
  };
}
