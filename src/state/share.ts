/** "Share as link", and what happens when someone opens such a link. The song lives in the address; nothing is uploaded. */
import { create } from "zustand";
import { decodeSong, encodeSong, type SharedSong } from "../../shared/share-codec";
import { oldMarks } from "../../shared/old-sound";
import type { AudioAsset, Project } from "../../shared/project";
import { isClaudeArtifactHost } from "../ai/claude-host";
import { factorySampleAsset } from "../audio/assets";
import { EFFECT_DEFS, type EffectDef } from "../engine/effects";
import { engine } from "../engine/engine";
import { getEngine, type ParamDesc } from "../engine/instruments";
import { FACTORY_SAMPLES } from "../engine/kits";
import { saveProject } from "../storage/projects";
import { flowsInto } from "./commands";
import { flushAutosave, useStudio } from "./store";

const HOSTED = "https://pulseforge-studio-app.vercel.app/";
/** Where the link should open: here, or the hosted studio when "here" is only reachable from this computer. */
function studioAddress(): string {
  const local = /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(location.hostname);
  return local || isClaudeArtifactHost() || !location.protocol.startsWith("http") ? HOSTED : location.origin + location.pathname;
}

export function songLink(p: Project): { url: string; missing: string[]; tooLong: boolean } {
  const { code, missing, tooLong } = encodeSong(p);
  return { url: `${studioAddress()}#song=${code}`, missing, tooLong };
}

/** A song someone sent, waiting for a decision. The open song isn't touched until then. */
export const useIncoming = create<{ song: SharedSong | null }>(() => ({ song: null }));

/** dB a strip can add on its way through: its faders and the loudest setting of each effect. */
function boost(c: Project["mixer"]["channels"][number]): number {
  const louder = (e: (typeof c.effects)[number]) => Math.max(0, ...(EFFECT_DEFS[e.type] as EffectDef).params.filter((d) => /\(dB\)/.test(d.name)).map((d) => e.params[d.key] ?? 0));
  return Math.max(0, c.volumeDb) + c.effects.filter((e) => e.enabled).reduce((sum, e) => sum + louder(e), 0);
}
/** Routes that lead back to where they came from are cut: with a delay on the way they get louder without end. */
function withoutLoops(channels: Project["mixer"]["channels"]): Project["mixer"]["channels"] {
  const out = channels.map((c) => ({ ...c, sends: [] as typeof c.sends, outputId: null as string | null }));
  channels.forEach((c, i) => {
    const mine = out[i]!, free = (to: string) => to !== c.id && !flowsInto(out, to, c.id);
    if (c.outputId && c.kind !== "master" && free(c.outputId)) mine.outputId = c.outputId;
    for (const s of c.sends) if (free(s.toChannelId)) mine.sends.push(s);
  });
  return out;
}
/** no real strip adds this much: compressor make-up, an EQ boost and a gain effect, all the way up, are 72 dB */
const MAX_BOOST = 72;

/** Settings from a stranger stay inside the range the knobs have: no link may blast your speakers. */
export function tame(p: Project): Project {
  const inRange = (params: Record<string, number>, descs: ParamDesc[]) => { const defs = new Map(descs.map((d) => [d.key, d])); return Object.fromEntries(Object.entries(params).flatMap(([k, v]) => { const d = defs.get(k); return d ? [[k, Math.min(d.max, Math.max(d.min, v))]] : []; })); };
  return {
    ...p,
    channels: p.channels.map((c) => (c.instrument.type === "synth" ? { ...c, instrument: { ...c.instrument, params: { ...inRange(c.instrument.params, getEngine(c.instrument.synthId).params), ...oldMarks(c.instrument.params) } } } : c)),
    clips: p.clips.map((c) => (c.automationPoints.length ? { ...c, automationPoints: c.automationPoints.map((a) => ({ ...a, value: Math.min(1, Math.max(0, a.value)) })) } : c)),
    mixer: { channels: withoutLoops(p.mixer.channels).map((c) => ({
      ...c,
      effects: c.effects.map((e) => {
        const def = EFFECT_DEFS[e.type] as EffectDef | undefined;
        return { ...e, params: def ? { ...inRange(e.params, def.params), ...oldMarks(e.params) } : {} };
      }),
    })) },
  };
}

export function receiveSong(code: string): void {
  const s = decodeSong(code), project = tame(s.project);
  if (project.mixer.channels.some((c) => boost(c) > MAX_BOOST)) throw new Error("This song link turns the sound up far beyond any real song, so it was not opened");
  useIncoming.setState({ song: { ...s, project } });
}

/** Factory sounds are made again here, since a link only says which ones it used. */
async function withFactorySounds(p: Project): Promise<Project> {
  const made = new Map<string, AudioAsset>();
  for (const a of p.assets) {
    const def = FACTORY_SAMPLES.find((f) => f.name === a.name);
    if (def) made.set(a.id, await factorySampleAsset(def.id));
  }
  return {
    ...p, assets: [...made.values()],
    channels: p.channels.map((c) => {
      if (c.instrument.type !== "sampler") return c;
      const { assetId, params } = c.instrument;
      const zones = params.zones?.flatMap((z) => { const a = made.get(z.assetId); return a ? [{ ...z, assetId: a.id }] : []; });
      return { ...c, instrument: { ...c.instrument, assetId: made.get(assetId ?? "")?.id ?? null, params: { ...params, zones } } };
    }),
    clips: p.clips.flatMap((c) => { if (c.kind !== "audio") return [c]; const a = made.get(c.assetId ?? ""); return a ? [{ ...c, assetId: a.id }] : []; }),
  };
}

export async function openIncoming(): Promise<void> {
  const song = useIncoming.getState().song;
  if (!song || opening) return; // a double click must not make two songs
  opening = true;
  try { await open(song); } finally { opening = false; }
}
let opening = false;
async function open(song: SharedSong): Promise<void> {
  engine.stop();
  await flushAutosave(); // what was open is kept
  const project = await withFactorySounds(song.project);
  await saveProject(project);
  useStudio.getState().setProject(project);
  useIncoming.setState({ song: null });
}
