/**
 * PulseForge project format. Version 2 = version 1 plus optional things; a song that uses none of them is still written as 1.
 * Everything in a project serializes to this shape; Zod validates on load,
 * migrateProject() upgrades older versions.
 */
import { z } from "zod";
import { keepOldSound, SOUND_VERSION } from "./old-sound";

export const PROJECT_SCHEMA_VERSION = 2;

const id = z.string().min(1);

export const NoteSchema = z.object({
  id,
  pitch: z.number().int().min(0).max(127),
  startTick: z.number().min(0),
  lengthTicks: z.number().min(1),
  velocity: z.number().min(0).max(1).default(0.8),
  pan: z.number().min(-1).max(1).default(0),
  probability: z.number().min(0).max(1).default(1),
  /** kept in the roll, never played */
  muted: z.boolean().optional(),
  /** a slide note makes no sound of its own: it bends the notes already sounding on its channel to its pitch, over its length */
  slide: z.boolean().optional(),
});
export type Note = z.infer<typeof NoteSchema>;

export const StepSchema = z.object({
  index: z.number().int().min(0),
  velocity: z.number().min(0).max(1).default(0.8),
  probability: z.number().min(0).max(1).default(1),
  /** micro-timing offset in ticks, ± half a step */
  micro: z.number().min(-12).max(12).default(0),
  /** play the hit this many times, evenly, inside the step (2-8) */
  ratchet: z.number().int().min(1).max(8).optional(),
  /** semitones up or down from the channel's normal pitch */
  pitch: z.number().int().min(-24).max(24).optional(),
  pan: z.number().min(-1).max(1).optional(),
  /** only on some passes: [2, 4] = the 2nd of every 4 times the pattern comes round */
  every: z.tuple([z.number().int().min(1).max(8), z.number().int().min(2).max(8)]).optional(),
});
export type Step = z.infer<typeof StepSchema>;

export const InstrumentRefSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("drum-kit"), kitId: z.string() }),
  z.object({
    type: z.literal("drum-sound"),
    kitId: z.string(),
    soundId: z.string(),
  }),
  z.object({
    type: z.literal("synth"),
    synthId: z.string(), // registry id, e.g. "subtractive", "fm", "pad", "pluck", "piano", "epiano", "bass808"
    presetId: z.string(),
    params: z.record(z.string(), z.number()).default({}),
  }),
  z.object({
    type: z.literal("sampler"),
    assetId: z.string().nullable().default(null),
    params: z
      .object({
        rootNote: z.number().int().min(0).max(127).default(60),
        startNorm: z.number().min(0).max(1).default(0),
        endNorm: z.number().min(0).max(1).default(1),
        loop: z.boolean().default(false),
        loopStartNorm: z.number().min(0).max(1).default(0),
        loopEndNorm: z.number().min(0).max(1).default(1),
        attack: z.number().min(0).max(10).default(0.002),
        decay: z.number().min(0).max(10).default(0.1),
        sustain: z.number().min(0).max(1).default(1),
        release: z.number().min(0).max(10).default(0.1),
        filterHz: z.number().min(20).max(20000).default(20000),
        gainDb: z.number().min(-48).max(24).default(0),
        pan: z.number().min(-1).max(1).default(0),
        polyphony: z.number().int().min(1).max(32).default(8),
        mono: z.boolean().default(false),
        portamento: z.number().min(0).max(2).default(0),
        reverse: z.boolean().default(false),
        velocityAmount: z.number().min(0).max(1).default(1),
        pitchTrack: z.boolean().default(true),
        /** play to the slice's end whatever the note's length */
        oneShot: z.boolean().optional(),
        /** filter: resonance (dB), and an envelope that opens it by this many octaves */
        filterQ: z.number().min(0).max(24).optional(),
        filterEnv: z.number().min(0).max(8).optional(),
        filterAttack: z.number().min(0).max(10).optional(),
        filterDecay: z.number().min(0).max(10).optional(),
        /** LFO: Hz, semitones of vibrato, 0-1 of filter wobble */
        lfoRate: z.number().min(0.05).max(30).optional(),
        lfoPitch: z.number().min(0).max(12).optional(),
        lfoFilter: z.number().min(0).max(1).optional(),
        /** more samples across the keyboard: each plays lo..hi, recorded at root */
        zones: z.array(z.object({
          assetId: z.string(),
          root: z.number().int().min(0).max(127),
          lo: z.number().int().min(0).max(127),
          hi: z.number().int().min(0).max(127),
        })).max(64).optional(),
      })
      .default({}),
  }),
]);
export type InstrumentRef = z.infer<typeof InstrumentRefSchema>;

export const ChannelSchema = z.object({
  id,
  name: z.string(),
  color: z.string().default("#e8663c"),
  instrument: InstrumentRefSchema,
  volumeDb: z.number().min(-60).max(12).default(0),
  pan: z.number().min(-1).max(1).default(0),
  muted: z.boolean().default(false),
  soloed: z.boolean().default(false),
  mixerChannelId: z.string().nullable().default(null),
  /** drum channels in the same group cut each other off (an open hat stops when the closed one hits) */
  chokeGroup: z.number().int().min(1).max(8).optional(),
});
export type Channel = z.infer<typeof ChannelSchema>;

export const PatternSchema = z.object({
  id,
  name: z.string(),
  color: z.string().default("#4cc2ff"),
  lengthSteps: z.number().int().min(1).max(256).default(16),
  /** channelId -> active steps (sparse) */
  steps: z.record(z.string(), z.array(StepSchema)).default({}),
  /** channelId -> piano-roll notes */
  notes: z.record(z.string(), z.array(NoteSchema)).default({}),
  swing: z.number().min(0).max(1).default(0),
  /** channelId -> its own length in steps, looping inside the pattern (polymeter); absent = the pattern's length */
  channelLengths: z.record(z.string(), z.number().int().min(1).max(256)).optional(),
});
export type Pattern = z.infer<typeof PatternSchema>;

export const EffectTypeSchema = z.enum([
  "eq3", "compressor", "limiter", "gate", "reverb", "delay", "chorus", "flanger",
  "phaser", "distortion", "saturation", "filter", "widener", "tremolo", "gain",
  "deesser", "bitcrusher", "lofi", "transient",
  "multiband", "autopan", "pingpong", "autowah", "pitchshift", "vibrato", "ringmod",
  "eq8", "shaper", "midside", "ott", "clipper",
]);
export type EffectType = z.infer<typeof EffectTypeSchema>;

export const EffectInstanceSchema = z.object({
  id,
  type: EffectTypeSchema,
  enabled: z.boolean().default(true),
  params: z.record(z.string(), z.number()).default({}),
  presetName: z.string().optional(),
  /** params that follow the tempo instead of their number: param key -> note length ("1/8", "1/8d" dotted, "1/8t" triplet) */
  sync: z.record(z.string(), z.string()).optional(),
  /** dry/wet for the whole effect; absent = fully the effect (its own wet knob still applies) */
  mix: z.number().min(0).max(1).optional(),
});
export type EffectInstance = z.infer<typeof EffectInstanceSchema>;

export const SendSchema = z.object({
  toChannelId: z.string(),
  levelDb: z.number().min(-60).max(6).default(-12),
  preFader: z.boolean().default(false),
});
export type Send = z.infer<typeof SendSchema>;

export const MixerChannelSchema = z.object({
  id,
  name: z.string(),
  color: z.string().default("#8a93a6"),
  kind: z.enum(["track", "bus", "master"]).default("track"),
  volumeDb: z.number().min(-60).max(12).default(0),
  pan: z.number().min(-1).max(1).default(0),
  muted: z.boolean().default(false),
  soloed: z.boolean().default(false),
  effects: z.array(EffectInstanceSchema).default([]),
  sends: z.array(SendSchema).default([]),
  /** where this channel's output goes; null = master */
  outputId: z.string().nullable().default(null),
  /** sidechain source mixer channel (used by compressor's sidechain mode) */
  sidechainFromId: z.string().nullable().default(null),
  /** how far the channel ducks (0–1: 0.85 = down to 15%) and how fast it comes back, seconds */
  sidechainDepth: z.number().min(0).max(1).default(0.85),
  sidechainRelease: z.number().min(0.02).max(1).default(0.12),
  /** how fast the duck grabs, seconds; unset = the older follower, which grabs as slowly as it lets go */
  sidechainAttack: z.number().min(0.001).max(0.2).optional(),
});
export type MixerChannel = z.infer<typeof MixerChannelSchema>;

export const TrackKindSchema = z.enum(["pattern", "audio", "instrument", "automation", "group"]);
export const TrackSchema = z.object({
  id,
  name: z.string(),
  color: z.string().default("#5a6478"),
  kind: TrackKindSchema.default("pattern"),
  height: z.number().min(28).max(200).default(56),
  muted: z.boolean().default(false),
  soloed: z.boolean().default(false),
  /** mixer channel this track feeds */
  mixerChannelId: z.string().nullable().default(null),
  groupId: z.string().nullable().default(null),
  armed: z.boolean().default(false),
  inputDeviceId: z.string().nullable().default(null),
});
export type Track = z.infer<typeof TrackSchema>;

export const AutomationPointSchema = z.object({
  tick: z.number().min(0),
  value: z.number(), // normalized 0..1 in target's range
  curve: z.number().min(-1).max(1).default(0),
});
export const AutomationTargetSchema = z.object({
  kind: z.enum(["mixer-volume", "mixer-pan", "effect-param", "channel-volume", "bpm"]),
  mixerChannelId: z.string().optional(),
  channelId: z.string().optional(),
  effectId: z.string().optional(),
  param: z.string().optional(),
});
export type AutomationTarget = z.infer<typeof AutomationTargetSchema>;

export const ClipSchema = z.object({
  id,
  trackId: z.string(),
  kind: z.enum(["pattern", "audio", "automation"]),
  startTick: z.number().min(0),
  lengthTicks: z.number().min(1),
  color: z.string().optional(),
  name: z.string().optional(),
  muted: z.boolean().default(false),
  // pattern clips
  patternId: z.string().optional(),
  // audio clips
  assetId: z.string().optional(),
  /** trim offset into the source, in ticks at project tempo */
  offsetTicks: z.number().min(0).default(0),
  gainDb: z.number().min(-48).max(24).default(0),
  fadeInTicks: z.number().min(0).default(0),
  fadeOutTicks: z.number().min(0).default(0),
  reversed: z.boolean().default(false),
  pitchSemitones: z.number().min(-24).max(24).default(0),
  /** length factor: 2 = twice as long. Pitch is kept */
  stretch: z.number().min(0.25).max(4).default(1),
  /** pitch changes leave the length alone; off = tape style, higher is also faster (only matters at stretch 1) */
  keepLength: z.boolean().optional(),
  loopSource: z.boolean().default(false),
  // automation clips
  automationTarget: AutomationTargetSchema.optional(),
  automationPoints: z.array(AutomationPointSchema).default([]),
});
export type Clip = z.infer<typeof ClipSchema>;

export const AudioAssetSchema = z.object({
  id,
  name: z.string(),
  durationSec: z.number().min(0),
  sampleRate: z.number().default(44100),
  channels: z.number().int().min(1).max(2).default(2),
  source: z.enum(["import", "recording", "ai", "render", "slice", "factory"]),
  blobKey: z.string(),
  /** untouched original for recovery (recordings/imports keep theirs) */
  originalBlobKey: z.string().nullable().default(null),
  licenseNote: z.string().default(""),
  tags: z.array(z.string()).default([]),
  favorite: z.boolean().default(false),
  bpmEstimate: z.number().nullable().default(null),
  keyEstimate: z.string().nullable().default(null),
  aiMeta: z
    .object({
      providerId: z.string(),
      model: z.string().default(""),
      prompt: z.string().default(""),
      jobId: z.string().default(""),
      createdAt: z.string().default(""),
    })
    .nullable()
    .default(null),
});
export type AudioAsset = z.infer<typeof AudioAssetSchema>;

export const TakeSchema = z.object({
  id,
  trackId: z.string(),
  assetId: z.string(),
  startTick: z.number().min(0),
  lengthTicks: z.number().min(1),
  lane: z.number().int().min(0).default(0),
  active: z.boolean().default(true),
  recordedAt: z.string().default(""),
});
export type Take = z.infer<typeof TakeSchema>;

export const MarkerSchema = z.object({
  id,
  name: z.string(),
  tick: z.number().min(0),
  color: z.string().default("#ffd166"),
});
export const SectionSchema = z.object({
  id,
  name: z.string(), // "Intro", "Verse", "Chorus"...
  startTick: z.number().min(0),
  lengthTicks: z.number().min(1),
  color: z.string().default("#7b6cff"),
});
export type Section = z.infer<typeof SectionSchema>;

/** What a slot of the Live page does by itself once it has played this many bars. */
export const FollowSchema = z.object({ bars: z.number().int().min(1).max(64), action: z.enum(["next", "random", "stop", "back"]) });
export type Follow = z.infer<typeof FollowSchema>;
export const LiveColumnSchema = z.object({ id, name: z.string(), color: z.string().default("#4cc2ff"), channelIds: z.array(z.string()).default([]) });
export type LiveColumn = z.infer<typeof LiveColumnSchema>;
export const LiveSceneSchema = z.object({
  id,
  name: z.string(),
  /** columnId -> the pattern in that slot; only the column's channels sound from it */
  slots: z.record(z.string(), z.string().nullable()).default({}),
  /** columnId -> what follows the slot */
  follow: z.record(z.string(), FollowSchema).optional(),
});
export type LiveScene = z.infer<typeof LiveSceneSchema>;
/** The Live page: columns of rack channels, rows of patterns to start by hand. */
export const LiveSchema = z.object({
  columns: z.array(LiveColumnSchema).max(32).default([]),
  scenes: z.array(LiveSceneSchema).max(200).default([]),
  /** started patterns wait for the next multiple of this; numbers are bars */
  quantize: z.enum(["none", "1/4", "1/2", "1", "2", "4"]).default("1"),
});
export type LiveGrid = z.infer<typeof LiveSchema>;

export const ProjectSchema = z.object({
  schemaVersion: z.number().int(),
  /** the sound engine it was mixed on (old-sound.ts); absent = the first one */
  soundVersion: z.number().int().optional(),
  /** free-form session/collab notes; travels with portable project export */
  notes: z.string().default(""),
  id,
  name: z.string().default("Untitled"),
  createdAt: z.string(),
  modifiedAt: z.string(),
  bpm: z.number().min(20).max(400).default(120),
  timeSignature: z.object({ num: z.number().int().min(1).max(16).default(4), den: z.union([z.literal(2), z.literal(4), z.literal(8), z.literal(16)]).default(4) }).default({ num: 4, den: 4 }),
  swing: z.number().min(0).max(1).default(0),
  key: z.string().default("C"),
  scale: z.string().default("minor"),
  channels: z.array(ChannelSchema).default([]),
  patterns: z.array(PatternSchema).default([]),
  tracks: z.array(TrackSchema).default([]),
  clips: z.array(ClipSchema).default([]),
  mixer: z.object({ channels: z.array(MixerChannelSchema) }),
  assets: z.array(AudioAssetSchema).default([]),
  takes: z.array(TakeSchema).default([]),
  markers: z.array(MarkerSchema).default([]),
  sections: z.array(SectionSchema).default([]),
  loop: z.object({ enabled: z.boolean().default(false), startTick: z.number().min(0).default(0), endTick: z.number().min(0).default(0) }).default({ enabled: false, startTick: 0, endTick: 0 }),
  live: LiveSchema.optional(),
  metronome: z.boolean().default(false),
  countInBars: z.number().int().min(0).max(4).default(1),
  ui: z.record(z.string(), z.unknown()).default({}),
});
export type Project = z.infer<typeof ProjectSchema>;

let idCounter = 0;
export function newId(prefix = "pf"): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `${prefix}_${Date.now().toString(36)}${idCounter.toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

export const MASTER_ID = "master";

export function createEmptyProject(name = "Untitled", bpm = 120): Project {
  const now = new Date().toISOString();
  return ProjectSchema.parse({
    schemaVersion: PROJECT_SCHEMA_VERSION,
    soundVersion: SOUND_VERSION,
    id: newId("proj"),
    name,
    createdAt: now,
    modifiedAt: now,
    bpm,
    mixer: {
      channels: [
        { id: MASTER_ID, name: "Master", kind: "master", color: "#e8663c", volumeDb: 0, pan: 0, muted: false, soloed: false, effects: [], sends: [], outputId: null, sidechainFromId: null, sidechainDepth: 0.85, sidechainRelease: 0.12 },
      ],
    },
  });
}

const V2_EFFECTS: ReadonlySet<string> = new Set(["eq8", "shaper", "midside", "ott", "clipper"]);
const V2_SAMPLER = ["oneShot", "filterQ", "filterEnv", "filterAttack", "filterDecay", "lfoRate", "lfoPitch", "lfoFilter", "zones"] as const;
const has = (v: object, ...keys: string[]) => keys.some((k) => (v as Record<string, unknown>)[k] !== undefined);

/**
 * The oldest format that holds all of this song. Studio 2.0 (and the Mac app 2.0.0) reads version 1 and silently drops
 * what it doesn't know, so its next save would strip the song. Marked 2, it leaves the song alone and says it is too new.
 */
export function neededVersion(p: Project): 1 | 2 {
  const newer = p.live !== undefined
    || p.channels.some((c) => has(c, "chokeGroup") || (c.instrument.type === "sampler" && has(c.instrument.params, ...V2_SAMPLER)))
    || p.mixer.channels.some((c) => c.effects.some((e) => V2_EFFECTS.has(e.type) || has(e, "sync", "mix")))
    || p.patterns.some((x) => has(x, "channelLengths")
      || Object.values(x.steps).some((l) => l.some((s) => has(s, "ratchet", "pitch", "pan", "every")))
      || Object.values(x.notes).some((l) => l.some((n) => has(n, "muted", "slide"))));
  return newer ? 2 : 1;
}
/** How a song is written, everywhere it is kept or handed over. */
export const forSaving = (p: Project): Project => (p.schemaVersion > PROJECT_SCHEMA_VERSION ? p : { ...p, schemaVersion: neededVersion(p) });

/** Upgrade any older project JSON to the current schema. Throws on invalid input. */
export function migrateProject(raw: unknown): Project {
  const obj = raw as Record<string, unknown>;
  if (!obj || typeof obj !== "object") throw new Error("Not a PulseForge project");
  const version = typeof obj.schemaVersion === "number" ? obj.schemaVersion : 0;
  if (version > PROJECT_SCHEMA_VERSION) {
    throw new Error(`Project schema v${version} is newer than this app supports (v${PROJECT_SCHEMA_VERSION})`);
  }
  // v0 (pre-release) → v1: no released v0 projects exist; treat as v1 candidate.
  const candidate = { ...obj, schemaVersion: PROJECT_SCHEMA_VERSION };
  const project = ProjectSchema.parse(candidate);
  return project.soundVersion === undefined ? keepOldSound(project) : project;
}
