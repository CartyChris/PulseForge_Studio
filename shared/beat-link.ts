/** A whole beat in a link: the production spec (seed included), so it rebuilds note for note. Nothing is uploaded. */
import { ProductionSpecSchema, type ProductionSpec } from "./producer";

/** Longest beat code a link may carry; make_beat refuses anything bigger rather than hand out a link that won't open. */
export const MAX_BEAT_CODE = 60_000;

export function encodeBeat(spec: ProductionSpec): string {
  const bytes = new TextEncoder().encode(JSON.stringify(spec));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Throws a readable error for anything that isn't a beat. */
export function decodeBeat(code: string): ProductionSpec {
  if (code.length > MAX_BEAT_CODE) throw new Error("This beat link is too long");
  try {
    const bin = atob(code.replace(/-/g, "+").replace(/_/g, "/"));
    return ProductionSpecSchema.parse(JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))));
  } catch {
    throw new Error("This beat link is damaged or incomplete");
  }
}
