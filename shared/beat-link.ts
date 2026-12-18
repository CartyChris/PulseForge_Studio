/** A whole beat in a link: the production spec (seed included), so it rebuilds note for note. Nothing is uploaded. */
import { ProductionSpecSchema, type ProductionSpec } from "./producer";

export function encodeBeat(spec: ProductionSpec): string {
  const bytes = new TextEncoder().encode(JSON.stringify(spec));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Throws a readable error for anything that isn't a beat. */
export function decodeBeat(code: string): ProductionSpec {
  if (code.length > 60_000) throw new Error("This beat link is too long");
  try {
    const bin = atob(code.replace(/-/g, "+").replace(/_/g, "/"));
    return ProductionSpecSchema.parse(JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))));
  } catch {
    throw new Error("This beat link is damaged or incomplete");
  }
}
