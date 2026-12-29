/**
 * One bad value must never cost a whole song. When a stored song doesn't fit the format, put right just what is wrong:
 * a number outside its range goes to the nearest allowed one, a broken setting goes back to its default, and a note,
 * clip or effect that still can't be read is left out. The caller keeps the original.
 */
import { migrateProject, PROJECT_SCHEMA_VERSION, ProjectSchema, type Project } from "./project";

type Path = ReadonlyArray<string | number>;
interface Issue { path: Path; code: string; type?: string; origin?: string; expected?: string; minimum?: unknown; maximum?: unknown }
type Node = Record<string | number, unknown>;

const at = (v: unknown, path: Path): unknown => path.reduce<unknown>((x, k) => (x && typeof x === "object" ? (x as Node)[k] : undefined), v);

/** null = there is nothing here to save. `repaired`: something had to change. */
export function repairProject(raw: unknown): { project: Project; repaired: boolean } | null {
  try { return { project: migrateProject(raw), repaired: false }; } catch { /* look closer */ }
  const src = raw as Node | null;
  if (!src || typeof src !== "object" || !src.mixer || (typeof src.schemaVersion === "number" && src.schemaVersion > PROJECT_SCHEMA_VERSION)) return null;
  const song = JSON.parse(JSON.stringify({ ...src, schemaVersion: PROJECT_SCHEMA_VERSION })) as Node;
  for (const k of ["createdAt", "modifiedAt"]) if (typeof song[k] !== "string") song[k] = new Date(0).toISOString();
  for (let round = 0; round < 12; round++) {
    const res = ProjectSchema.safeParse(song);
    if (res.success) return { project: migrateProject(res.data), repaired: true }; // an old song keeps its old sound, damaged or not
    /** the list entries that have to go: the nearest one around each thing that can't be put right */
    const out = new Map<string, Path>();
    for (const { path, code, type, origin, expected, minimum, maximum } of res.error.issues as unknown as Issue[]) {
      const parent = at(song, path.slice(0, -1)) as Node | undefined, key = path[path.length - 1], value = at(song, path);
      if (parent && key !== undefined && value !== undefined && !Array.isArray(parent)) {
        const isNumber = typeof value === "number";
        if (isNumber && code === "too_small" && typeof minimum === "number" && (type ?? origin) !== "array") parent[key] = minimum;
        else if (isNumber && code === "too_big" && typeof maximum === "number") parent[key] = maximum;
        else if (isNumber && code === "invalid_type" && /^int/.test(expected ?? "")) parent[key] = Math.round(value);
        else delete parent[key]; // its default takes over, or the next round finds it missing
        continue;
      }
      let n = path.length;
      while (n > 0 && typeof path[n - 1] !== "number") n--;
      if (!n) return null;
      out.set(JSON.stringify(path.slice(0, n)), path.slice(0, n));
    }
    // deepest and last first, so the places of the others stay right
    for (const p of [...out.values()].sort((a, b) => b.length - a.length || (b[b.length - 1] as number) - (a[a.length - 1] as number))) {
      const list = at(song, p.slice(0, -1));
      if (Array.isArray(list)) list.splice(p[p.length - 1] as number, 1);
    }
  }
  return null;
}
