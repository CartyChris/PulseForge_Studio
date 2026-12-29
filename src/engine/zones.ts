import type { SampleZone } from "./sampler";

/** Share the keyboard out: every key goes to the sample recorded nearest to it. Keys no zone takes play the main sample. */
export function splitKeys(mainRoot: number | null, zones: SampleZone[]): SampleZone[] {
  const roots = [...new Set([...zones.map((z) => z.root), ...(mainRoot === null ? [] : [mainRoot])])].sort((a, b) => a - b);
  return zones.map((z) => {
    const i = roots.indexOf(z.root);
    return { ...z, lo: i ? Math.floor((roots[i - 1]! + z.root) / 2) + 1 : 0, hi: i < roots.length - 1 ? Math.floor((z.root + roots[i + 1]!) / 2) : 127 };
  });
}
