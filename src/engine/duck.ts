/**
 * Sidechain follower with its own attack and release (Tone's Follower uses one time for both). Needs an
 * AudioWorklet; where that is missing the caller falls back to Tone's.
 */
import * as Tone from "tone";

const ready = new WeakSet<object>();

/** Load the worklet into the current context. Await before building a graph that uses sidechainAttack. */
export async function loadDuckFollower(): Promise<void> {
  const raw = Tone.getContext().rawContext as unknown as { audioWorklet?: { addModule(url: string): Promise<void> } };
  if (ready.has(raw)) return;
  try {
    await raw.audioWorklet!.addModule(`${import.meta.env.BASE_URL}worklets/duck-follower.js`);
    ready.add(raw);
  } catch (err) {
    console.warn("[pulseforge] sidechain attack needs AudioWorklet, using the simple follower:", err);
  }
}

export function createDuckFollower(attack: number, release: number): AudioWorkletNode | null {
  const ctx = Tone.getContext();
  if (!ready.has(ctx.rawContext)) return null;
  try {
    return ctx.createAudioWorkletNode("pf-duck", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], parameterData: { attack, release } });
  } catch {
    return null;
  }
}
