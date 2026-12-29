/**
 * A whole song in a link: `#song=<code>`. The song is squeezed into the address itself, so nothing is uploaded.
 *
 * Going out: only what makes the music. Audio files, session notes, marker comments, takes, dates, device ids, asset
 * details and the AI prompt stay behind. Coming in: anyone can write such a link, so sizes are capped before and
 * while unpacking, the result must be a valid project, and colours (which reach CSS) and names are cleaned.
 */
import { deflateSync, Inflate, strFromU8, strToU8 } from "fflate";
import { MASTER_ID, migrateProject, newId, type Project } from "./project";

/** Longer links get cut off by chat apps and some browsers: offer a file instead. */
export const MAX_LINK_CODE = 30_000;
/** What we're willing to read. */
const MAX_CODE_IN = 80_000;
const MAX_JSON = 4 * 1024 * 1024;
/** two and a half hours at 120: anything longer isn't a song, it's a way to freeze the studio */
const MAX_TICK = 96 * 4 * 4500;
const EPOCH = "2000-01-01T00:00:00.000Z";
const VERSION = "1";

export interface SharedSong {
  project: Project;
  /** parts that used the sender's own audio, which a link can't carry */
  missing: string[];
}

/** Copy `v`, swapping every known id (as a value or as a record key) for another. Names are left alone. */
function swapIds(v: unknown, ids: Map<string, string>, key = ""): unknown {
  if (typeof v === "string") return key === "name" ? v : ids.get(v) ?? v;
  if (Array.isArray(v)) return v.map((x) => swapIds(x, ids));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [ids.get(k) ?? k, swapIds(x, ids, k)]));
  return v;
}

/** Ids the studio made up (or this file's short ones). A song from elsewhere may use words like "kick", which also name sounds: those stay. */
const GENERATED = /^~[0-9a-z]+$|^[a-z]+_[0-9a-z]{8,}$/i;
/** Every generated id other parts of the song may point at. Note ids are not among them. */
function idsOf(p: Project): string[] {
  return [p.id, ...p.channels.map((c) => c.id), ...p.patterns.map((x) => x.id), ...p.tracks.map((t) => t.id), ...p.clips.map((c) => c.id),
    ...p.mixer.channels.flatMap((c) => [c.id, ...c.effects.map((e) => e.id)]), ...p.assets.map((a) => a.id), ...p.sections.map((s) => s.id), ...p.markers.map((m) => m.id), ...(p.live ? [...p.live.columns, ...p.live.scenes].map((x) => x.id) : [])]
    .filter((x) => x !== MASTER_ID && GENERATED.test(x));
}

/** The song without anything private, and the parts that can't come along. Factory sounds stay: every studio has them. */
export function shareable(p: Project): SharedSong {
  const factory = new Set(p.assets.filter((a) => a.source === "factory").map((a) => a.id));
  const missing: string[] = [];
  const channels = p.channels.map((c) => {
    if (c.instrument.type !== "sampler") return c;
    const { assetId, params } = c.instrument, zones = params.zones?.filter((z) => factory.has(z.assetId));
    const main = !assetId || factory.has(assetId);
    if (main && zones?.length === params.zones?.length) return c;
    missing.push(c.name);
    return { ...c, instrument: { ...c.instrument, assetId: main ? assetId : null, params: { ...params, zones } } };
  });
  const keep = (id: string | undefined) => !!id && factory.has(id);
  for (const c of p.clips) if (c.kind === "audio" && !keep(c.assetId)) missing.push(p.tracks.find((t) => t.id === c.trackId)?.name ?? "Audio");
  const clips = p.clips.filter((c) => c.kind !== "audio" || keep(c.assetId));
  const used = new Set([...channels.flatMap((c) => (c.instrument.type === "sampler" ? [...(c.instrument.assetId ? [c.instrument.assetId] : []), ...(c.instrument.params.zones ?? []).map((z) => z.assetId)] : [])), ...clips.flatMap((c) => (c.assetId ? [c.assetId] : []))]);
  return {
    missing: [...new Set(missing)],
    project: {
      ...p, channels, clips,
      notes: "", takes: [], markers: [], ui: {}, createdAt: EPOCH, modifiedAt: EPOCH, metronome: false,
      tracks: p.tracks.map((t) => ({ ...t, inputDeviceId: null, armed: false })),
      assets: p.assets.filter((a) => used.has(a.id)).map((a) => ({ ...a, blobKey: "factory", originalBlobKey: null, licenseNote: "", tags: [], favorite: false, aiMeta: null })),
    },
  };
}

export function encodeSong(p: Project): { code: string; missing: string[]; tooLong: boolean } {
  const { project, missing } = shareable(p);
  const ids = new Map(idsOf(project).map((id, i) => [id, `~${i.toString(36)}`]));
  const small = swapIds(project, ids) as Project;
  for (const pat of small.patterns) {
    for (const ch of Object.keys(pat.notes)) pat.notes[ch] = pat.notes[ch]!.map(({ id: _id, ...n }) => n as Project["patterns"][number]["notes"][string][number]);
  }
  const bytes = deflateSync(strToU8(JSON.stringify({ p: small, missing })), { level: 9 });
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const code = VERSION + btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return { code, missing, tooLong: code.length > MAX_LINK_CODE };
}

/** Unpack, giving up as soon as the output passes `limit`: a few hundred bytes can otherwise grow to gigabytes. */
export function inflateCapped(data: Uint8Array, limit = MAX_JSON): Uint8Array {
  const parts: Uint8Array[] = [];
  let size = 0, ended = false;
  const inf = new Inflate((chunk, final) => {
    size += chunk.length;
    if (size > limit) throw new Error("too big");
    parts.push(chunk.slice());
    ended ||= final;
  });
  const STEP = 512; // deflate grows at most ~1032 times, so one step can never unpack more than about half a megabyte
  for (let i = 0; i < data.length; i += STEP) inf.push(data.subarray(i, i + STEP), i + STEP >= data.length);
  if (!ended) throw new Error("cut off");
  const out = new Uint8Array(size);
  let at = 0;
  for (const x of parts) { out.set(x, at); at += x.length; }
  return out;
}

const cleanName = (s: string, fallback = "Untitled") =>
  // control characters and the invisible marks that can reverse or hide text
  s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, " ").trim().slice(0, 80) || fallback;

function cleanTree(v: unknown, key = ""): unknown {
  if (typeof v === "string") {
    if (key === "color") return /^#[0-9a-f]{3,8}$/i.test(v) ? v : "#8a93a6";
    return key === "name" ? cleanName(v) : v.slice(0, 200);
  }
  if (Array.isArray(v)) return v.map((x) => cleanTree(x));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cleanTree(x, k)]));
  return v;
}

/** Throws a readable error for anything that isn't a song. The result has its own fresh ids. */
export function decodeSong(code: string): SharedSong {
  const damaged = new Error("This song link is damaged or incomplete");
  if (code.length > MAX_CODE_IN) throw new Error("This song link is too long to be a PulseForge song");
  if (code[0] !== VERSION) throw code.length > 1 && /^\d/.test(code) ? new Error("This song link was made by a newer PulseForge. Update the app to open it") : damaged;
  let raw: { p?: Project; missing?: unknown };
  try {
    const bin = atob(code.slice(1).replace(/-/g, "+").replace(/_/g, "/"));
    raw = JSON.parse(strFromU8(inflateCapped(Uint8Array.from(bin, (c) => c.charCodeAt(0)))));
  } catch { throw damaged; }
  let project: Project;
  try {
    for (const pat of raw.p!.patterns) for (const list of Object.values(pat.notes ?? {})) for (const n of list) n.id = newId("n");
    project = migrateProject(cleanTree(raw.p));
  } catch { throw damaged; }
  checkSize(project);
  const { project: safe, missing } = shareable(project); // the same stripping again: a hand-made link may hold anything
  const ids = new Map(idsOf(safe).map((id) => [id, newId("s")]));
  let fresh: Project;
  try { fresh = migrateProject(swapIds(safe, ids)); } catch { throw damaged; }
  const now = new Date().toISOString();
  const named = Array.isArray(raw.missing) ? raw.missing.filter((x): x is string => typeof x === "string").slice(0, 40).map((x) => cleanName(x, "Audio")) : [];
  return {
    project: { ...fresh, id: newId("proj"), name: cleanName(safe.name, "Shared song"), createdAt: now, modifiedAt: now },
    missing: [...new Set([...named, ...missing])],
  };
}

/** A valid project can still be built to freeze the studio: far more of everything than a song has, or clips hours long. */
function checkSize(p: Project): void {
  const notes = p.patterns.reduce((a, x) => a + Object.values(x.notes).reduce((s, l) => s + l.length, 0) + Object.values(x.steps).reduce((s, l) => s + l.length, 0), 0);
  const latest = Math.max(0, p.loop.endTick, ...p.sections.map((s) => s.startTick + s.lengthTicks), ...p.clips.map((c) => c.startTick + c.lengthTicks + c.offsetTicks),
    ...p.patterns.map((x) => Object.values(x.notes).reduce((m, l) => l.reduce((k, n) => Math.max(k, n.startTick + n.lengthTicks), m), 0)));
  const effects = p.mixer.channels.reduce((a, c) => a + c.effects.length, 0);
  if (p.channels.length > 300 || p.patterns.length > 500 || p.tracks.length > 300 || p.clips.length > 5000 || p.mixer.channels.length > 200 || effects > 600
    || notes > 60_000 || p.sections.length > 500 || p.assets.length > 500 || !(latest <= MAX_TICK)) {
    throw new Error("This song link is far bigger than a real song, so it was not opened");
  }
}
