/**
 * On-device planning: the contract between a small in-browser language model (wllama running an
 * LFM GGUF, or Chrome's built-in Gemini Nano) and the deterministic producer engine.
 *
 * A 350M–2B model cannot write a full ProductionSpec reliably, and it should not have to: the
 * genre templates in producer.ts already know how a trap or house track is built. So the model
 * fills a short form of musical *choices* — genre, mood, tempo, key, styles, space — and both
 * runtimes constrain decoding to LOCAL_PLAN_SCHEMA (llama.cpp turns it into a grammar; Chrome's
 * Prompt API takes it as responseConstraint), so the answer is always parseable.
 *
 * Then planToSpec() enforces the templates: what the person typed beats the model (an explicit
 * BPM, key, or genre chip), and every model choice is checked against the chosen genre's
 * template — tempo inside its range (half-time readings doubled), key and scale from its lists,
 * styles from what that kind of track uses. The model picks flavour; it cannot pick a broken beat.
 */
import { GENRES, GENRE_IDS, BASS_STYLES, CHORD_STYLES, MELODY_STYLES, ProductionSpecSchema, normalizeKey, type GenreId, type ProductionSpec, type BassStyle, type ChordStyle, type MelodyStyle } from "./producer";
import { directFromPrompt } from "./director";
import { NOTE_NAMES } from "./time";

export const LOCAL_SCALES = ["minor", "major", "harmonic minor", "dorian", "phrygian", "mixolydian", "pentatonic minor"] as const;

export interface LocalPlan {
  genre: GenreId;
  title: string;
  mood: string;
  bpm: number;
  key: string;
  scale: string;
  length: "short" | "standard" | "extended";
  bass: BassStyle;
  chords: ChordStyle;
  melody: MelodyStyle;
  space: "dry" | "medium" | "wet";
  swing: "none" | "light" | "heavy";
  sidechain: boolean;
}

/** JSON Schema both runtimes decode against. Every field required, so the form is always complete. */
export const LOCAL_PLAN_SCHEMA = {
  type: "object",
  properties: {
    genre: { type: "string", enum: [...GENRE_IDS] },
    title: { type: "string", maxLength: 40 },
    mood: { type: "string", maxLength: 60 },
    bpm: { type: "integer", minimum: 60, maximum: 180 },
    key: { type: "string", enum: [...NOTE_NAMES] },
    scale: { type: "string", enum: [...LOCAL_SCALES] },
    length: { type: "string", enum: ["short", "standard", "extended"] },
    bass: { type: "string", enum: [...BASS_STYLES] },
    chords: { type: "string", enum: [...CHORD_STYLES] },
    melody: { type: "string", enum: [...MELODY_STYLES] },
    space: { type: "string", enum: ["dry", "medium", "wet"] },
    swing: { type: "string", enum: ["none", "light", "heavy"] },
    sidechain: { type: "boolean" },
  },
  required: ["genre", "title", "mood", "bpm", "key", "scale", "length", "bass", "chords", "melody", "space", "swing", "sidechain"],
  additionalProperties: false,
} as const;

/** The whole instruction a small model sees: the genre guide plus the form. ~500 tokens. */
export function localPlanSystem(pinnedGenre?: GenreId): string {
  const guide = GENRE_IDS.map((g) => {
    const t = GENRES[g];
    return `- ${g}: ${t.blurb}; ${t.bpm[0]}-${t.bpm[1]} BPM; bass ${t.bass}, chords ${t.chords}, melody ${t.melody}`;
  }).join("\n");
  return [
    "You plan beats for a music studio. Reply with one JSON object only.",
    pinnedGenre ? `The genre is fixed: ${pinnedGenre}. Choose everything else to suit it.` : "Pick the genre that best matches the request.",
    "Genres (use these tempo ranges and styles unless the request asks otherwise):",
    guide,
    "Fields: title (2-3 evocative words), mood (a few words), bpm, key, scale (minor for dark/sad, major for happy/bright),",
    "length (short = a loop, extended = a full song), bass/chords/melody styles, space (reverb: dry, medium, wet),",
    "swing (none, light, heavy), sidechain (true for pumping dance tracks).",
  ].join("\n");
}

export function localPlanUser(prompt: string): string {
  return `Request: ${prompt.trim().slice(0, 600) || "a fresh beat"}`;
}

/** Pull the JSON object out of a reply (a model may still wrap it in prose or a code fence). */
export function parseLocalPlan(text: string): Partial<LocalPlan> {
  const s = String(text ?? "");
  const start = s.indexOf("{"), end = s.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("the on-device model did not answer with a plan");
  const raw = JSON.parse(s.slice(start, end + 1)) as Record<string, unknown>;
  if (!raw || typeof raw !== "object") throw new Error("the on-device model did not answer with a plan");
  return raw as Partial<LocalPlan>;
}

/** Styles each kind of track actually uses: the template's own choice is always allowed. */
const FORM_STYLES: Record<string, { bass: BassStyle[]; chords: ChordStyle[]; melody: MelodyStyle[] }> = {
  hiphop: { bass: ["808", "sub", "walking"], chords: ["pad", "block", "stabs", "pluck", "arp"], melody: ["bells", "motif", "sparse", "lead", "arp"] },
  pop: { bass: ["sub", "offbeat", "rolling", "808", "afro"], chords: ["block", "pad", "pluck", "stabs", "arp"], melody: ["motif", "lead", "arp", "bells", "sparse"] },
  edm: { bass: ["offbeat", "rolling", "reese", "sub", "808"], chords: ["stabs", "pad", "pluck", "pulse", "arp"], melody: ["lead", "arp", "motif", "sparse"] },
  club: { bass: ["rolling", "offbeat", "808", "sub", "dembow", "afro"], chords: ["stabs", "pluck", "skank", "pad", "pulse"], melody: ["sparse", "motif", "lead", "arp", "bells"] },
  chill: { bass: ["sub", "walking", "808"], chords: ["pad", "block", "arp", "pluck"], melody: ["sparse", "motif", "bells", "arp"] },
};

const SWING_CAP: Record<string, number> = { hiphop: 0.6, pop: 0.35, edm: 0.25, club: 0.35, chill: 0.65 };

function nearestKey(key: string, allowed: string[]): string {
  const pc = (k: string) => (NOTE_NAMES as readonly string[]).indexOf(k);
  const want = pc(key);
  if (want < 0 || !allowed.length) return allowed[0] ?? "C";
  let best = allowed[0]!, bestD = 99;
  for (const k of allowed) {
    const d = Math.min(Math.abs(pc(k) - want), 12 - Math.abs(pc(k) - want));
    if (d < bestD) { best = k; bestD = d; }
  }
  return best;
}

/** Tempo inside the genre's range: a half-time or double-time reading is folded in first. */
export function fitBpm(bpm: number, range: [number, number]): number {
  let b = Math.round(Number.isFinite(bpm) ? bpm : (range[0] + range[1]) / 2);
  if (b < range[0] && b * 2 >= range[0] && b * 2 <= range[1]) b *= 2;
  else if (b > range[1] && b / 2 >= range[0] && b / 2 <= range[1]) b = Math.round(b / 2);
  return Math.max(range[0], Math.min(range[1], b));
}

const cleanText = (s: unknown, max: number) => String(s ?? "").replace(/[^\p{L}\p{N} ,'&-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);

export interface PlanToSpecOptions {
  /** a genre chip the person picked: the model cannot change it */
  pinnedGenre?: GenreId;
  seed?: number;
}

export interface PlanToSpecResult {
  spec: ProductionSpec;
  /** what the model chose, and what the templates corrected — shown in the producer's notes */
  notes: string[];
}

export function planToSpec(plan: Partial<LocalPlan>, prompt: string, opts: PlanToSpecOptions = {}): PlanToSpecResult {
  const notes: string[] = [];
  const typed = directFromPrompt(prompt, opts.seed);
  const typedGenre = !typed.understood[0]?.includes("(default)");
  const modelGenre = (GENRE_IDS as readonly string[]).includes(String(plan.genre)) ? (plan.genre as GenreId) : undefined;
  const genre: GenreId = opts.pinnedGenre ?? (typedGenre ? typed.spec.genre : modelGenre ?? typed.spec.genre);
  if (modelGenre && modelGenre !== genre) notes.push(`kept ${GENRES[genre].name} (${opts.pinnedGenre ? "your pick" : "you asked for it"}) over the model's ${GENRES[modelGenre].name}`);
  const t = GENRES[genre];
  const form = t.form as string;

  // tempo: typed wins; the model's is folded into the template range
  let bpm = typed.spec.bpm;
  if (bpm === undefined && plan.bpm !== undefined) {
    bpm = fitBpm(Number(plan.bpm), t.bpm);
    if (bpm !== Math.round(Number(plan.bpm))) notes.push(`tempo ${plan.bpm} → ${bpm} BPM to fit ${t.name} (${t.bpm[0]}–${t.bpm[1]})`);
  }

  // key + scale: typed wins; the model's must come from the template
  let key = typed.spec.key;
  const modelKey = normalizeKey(String(plan.key ?? "")) ?? undefined;
  if (!key && modelKey) {
    key = t.keys.includes(modelKey) ? modelKey : nearestKey(modelKey, t.keys);
    if (key !== modelKey) notes.push(`key ${modelKey} → ${key} (a ${t.name} key)`);
  }
  let scale = typed.spec.scale;
  if (!scale && plan.scale) {
    const s = String(plan.scale);
    if (t.scales.includes(s)) scale = s;
    else if (/major/.test(s) && t.scales.includes("major")) scale = "major";
    else { scale = t.scales[0]; notes.push(`scale ${s} → ${scale} (${t.name} uses ${t.scales.join(", ")})`); }
  }

  // styles: the template's own, or one that kind of track uses
  const allowed = FORM_STYLES[form] ?? FORM_STYLES.hiphop!;
  const style = <T extends string>(v: unknown, own: T, ok: T[], label: string): T => {
    const x = String(v ?? "") as T;
    if (!x || x === own || ok.includes(x)) return x || own;
    notes.push(`${label} style ${x} → ${own} (not a ${t.name} sound)`);
    return own;
  };
  const styles = {
    bass: style(plan.bass, t.bass, allowed.bass, "bass"),
    chords: style(plan.chords, t.chords, allowed.chords, "chord"),
    melody: style(plan.melody, t.melody, allowed.melody, "melody"),
  };

  const cap = SWING_CAP[form] ?? 0.4;
  const swing = typed.spec.swing
    ?? (plan.swing === "heavy" ? Math.min(cap, Math.max(t.swing, 0.45)) : plan.swing === "light" ? Math.min(cap, Math.max(t.swing, 0.2)) : t.swing);
  const reverb = typed.spec.mix.reverb ?? (plan.space === "dry" ? 0.15 : plan.space === "wet" ? 0.65 : t.mix.reverb);
  const typedLength = /\b(short|quick|loop|long|extended|full\s*song)\b/i.test(prompt);
  // a loop only when asked: small models pick "short" at random
  const length = typedLength ? typed.spec.length : plan.length === "extended" ? "extended" : "standard";
  // pumping is a dance-music move: elsewhere only when the person asks for it
  const pumpForm = form === "edm" || form === "club" || form === "pop";
  const sidechain = typed.spec.mix.sidechain ?? (pumpForm ? (plan.sidechain === true || t.mix.sidechain) : t.mix.sidechain);
  if (plan.sidechain === true && !sidechain) notes.push(`no sidechain pumping (not a ${t.name} move)`);

  const mood = cleanText(plan.mood, 60) || typed.spec.mood;
  const title = cleanText(plan.title, 40) || typed.spec.title;
  const spec = ProductionSpecSchema.parse({
    title, genre, mood, bpm, key, scale, swing, length,
    instruments: typed.spec.instruments,
    styles,
    mix: { ...typed.spec.mix, reverb, sidechain },
    seed: opts.seed,
    notes: `On-device plan for: "${prompt.slice(0, 200)}"${notes.length ? `. Template checks: ${notes.join("; ")}.` : ""}`,
  });
  return { spec, notes };
}
