/**
 * How late the browser's own compressor and oversampled waveshaper hand the sound back. It differs between
 * browsers, so it is measured once per sample rate: the dry side of a dry/wet mix waits exactly that long.
 */
import type { EffectType } from "../../../shared/project";

interface Latency { comp: number; os2: number; os4: number }
const known = new Map<number, Latency>();
const NONE: Latency = { comp: 0, os2: 0, os4: 0 };

async function clickArrives(rate: number, make: (ctx: OfflineAudioContext) => AudioNode): Promise<number> {
  const ctx = new OfflineAudioContext(1, 4096, rate);
  const click = ctx.createBuffer(1, 1, rate);
  click.getChannelData(0)[0] = 0.5;
  const src = ctx.createBufferSource();
  src.buffer = click;
  src.connect(make(ctx)).connect(ctx.destination);
  src.start();
  const out = (await ctx.startRendering()).getChannelData(0);
  let peak = 0;
  for (let i = 1; i < out.length; i++) if (Math.abs(out[i]!) > Math.abs(out[peak]!)) peak = i;
  return peak / rate;
}

export async function measureLatency(rate: number): Promise<Latency> {
  const had = known.get(rate);
  if (had) return had;
  try {
    const shaper = (oversample: OverSampleType) => (ctx: OfflineAudioContext) => new WaveShaperNode(ctx, { curve: new Float32Array([-1, 0, 1]), oversample });
    const [comp, os2, os4] = await Promise.all([
      clickArrives(rate, (ctx) => new DynamicsCompressorNode(ctx, { threshold: 0, ratio: 1, knee: 0 })),
      clickArrives(rate, shaper("2x")), clickArrives(rate, shaper("4x")),
    ]);
    const l = { comp, os2, os4 };
    known.set(rate, l);
    return l;
  } catch {
    return NONE;
  }
}

export function latencyOf(type: EffectType, rate: number): number {
  const l = known.get(rate) ?? NONE;
  switch (type) {
    case "compressor": case "transient": case "multiband": return l.comp;
    case "limiter": return l.comp + l.os4;
    case "saturation": return l.os2;
    case "clipper": return l.os4;
    default: return 0;
  }
}
