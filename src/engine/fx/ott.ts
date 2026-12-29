/** Loads and creates the OTT worklet (public/worklets/ott.js). Same pattern as ../duck.ts. */
import * as Tone from "tone";
import type { Project } from "../../../shared/project";

const ready = new WeakSet<object>();

/** Load it into the current context. Await before building a graph that has an OTT in it. */
export async function loadOtt(): Promise<void> {
  const raw = Tone.getContext().rawContext as unknown as { audioWorklet?: { addModule(url: string): Promise<void> } };
  if (ready.has(raw)) return;
  try {
    await raw.audioWorklet!.addModule(`${import.meta.env.BASE_URL}worklets/ott.js`);
    ready.add(raw);
  } catch (err) {
    console.warn("[pulseforge] OTT needs AudioWorklet, using the plain multiband compressor:", err);
  }
}

export const usesOtt = (project: Project): boolean => project.mixer.channels.some((c) => c.effects.some((f) => f.type === "ott" && f.enabled));

export function createOtt(parameterData: Record<string, number>): AudioWorkletNode | null {
  const ctx = Tone.getContext();
  if (!ready.has(ctx.rawContext)) return null;
  try {
    return ctx.createAudioWorkletNode("pf-ott", { numberOfInputs: 1, numberOfOutputs: 2, outputChannelCount: [2, 2], parameterData });
  } catch {
    return null;
  }
}
