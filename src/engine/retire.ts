/**
 * Letting a worklet go. Its processor ends, and gives its memory back, only when it runs once more after being told
 * to, and the browser never runs a node that leads nowhere. So it stays on the way to the speakers, silent, for a moment.
 */
export function retireWorklet(node: AudioWorkletNode | undefined, message: unknown): void {
  if (!node) return;
  node.port.postMessage(message);
  node.disconnect();
  const ctx = node.context;
  if (typeof OfflineAudioContext !== "undefined" && ctx instanceof OfflineAudioContext) return;
  const mute = ctx.createGain();
  mute.gain.value = 0;
  node.connect(mute);
  mute.connect(ctx.destination);
  setTimeout(() => { node.disconnect(); mute.disconnect(); }, 400);
}

/** Tone's own worklet effects (bit crusher) are told to end, but cut off in the same breath. */
export function retireTone(effect: { dispose(): unknown }): void {
  const node = (effect as { _bitCrusherWorklet?: { _worklet?: AudioWorkletNode } })._bitCrusherWorklet?._worklet;
  effect.dispose();
  retireWorklet(node, "dispose");
}
