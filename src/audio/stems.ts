/**
 * Which stems a song exports, and the mix each one is rendered through.
 *
 * A stem is one mixer channel (or one part wired straight to the master) heard through everything it
 * runs into: its buses, and the reverb and delay channels it sends to. Nothing else plays, so the
 * files line up, each carries its own space, and a ducked part still ducks.
 */
import { newId, type MixerChannel, type Project } from "../../shared/project";

export interface Stem {
  name: string;
  /** the song with its mixer set up for this stem */
  project: Project;
  /** the rack channels and tracks that play */
  sources: Set<string>;
}

/** The channel and every bus its output runs through, the master left out. */
function pathOf(chans: MixerChannel[], id: string | null): string[] {
  const path: string[] = [];
  for (let at = chans.find((c) => c.id === id); at && at.kind !== "master" && !path.includes(at.id); ) {
    path.push(at.id);
    const out: string | null = at.outputId;
    at = chans.find((c) => c.id === out);
  }
  return path;
}

export function planStems(project: Project): Stem[] {
  const chans = project.mixer.channels;
  const known = new Set(chans.filter((c) => c.kind !== "master").map((c) => c.id));
  const audioTracks = new Set(project.clips.filter((c) => c.kind === "audio").map((c) => c.trackId));
  // what makes sound: rack channels, and tracks holding audio (a pattern track's notes belong to its rack channels)
  const parts = [...project.channels, ...project.tracks.filter((t) => audioTracks.has(t.id))]
    .map((s) => ({ id: s.id, name: s.name, into: s.mixerChannelId && known.has(s.mixerChannelId) ? s.mixerChannelId : null }));
  const feeding = (id: string) => parts.filter((s) => s.into === id).map((s) => s.id);

  const through = (id: string): { mix: Project; keys: string[] } => {
    const open = new Set(pathOf(chans, id));
    for (const at of open) { // a Set grows while it is walked: sends of sends are followed too
      for (const s of chans.find((c) => c.id === at)?.sends ?? []) for (const x of pathOf(chans, s.toChannelId)) open.add(x);
    }
    // a channel that ducks under another still has to hear it: the key plays into a muted bus
    const keyIds = new Set(chans.filter((c) => open.has(c.id) && c.sidechainFromId && !open.has(c.sidechainFromId)).map((c) => c.sidechainFromId!));
    const keyFeeds = new Set(chans.filter((c) => !open.has(c.id) && pathOf(chans, c.id).some((x) => keyIds.has(x))).map((c) => c.id));
    const silent: MixerChannel = { ...chans[0]!, id: newId("mix"), name: "keys", kind: "bus", muted: true, soloed: false, effects: [], sends: [], outputId: null, sidechainFromId: null };
    const channels = chans.map((c): MixerChannel => {
      if (c.kind === "master") return c;
      const key = keyFeeds.has(c.id);
      return { ...c, soloed: false, muted: !open.has(c.id) && !key, ...(key ? { sends: [], ...(keyIds.has(c.id) ? { outputId: silent.id } : {}) } : {}) };
    });
    return { mix: { ...project, mixer: { channels: keyIds.size ? [...channels, silent] : channels } }, keys: [...keyFeeds] };
  };

  const stems: Stem[] = [];
  const named = new Map<string, number>();
  const add = (name: string, mix: Project, sources: string[]) => {
    const n = (named.get(name) ?? 0) + 1;
    named.set(name, n);
    stems.push({ name: n > 1 ? `${name} ${n}` : name, project: mix, sources: new Set(sources) });
  };
  for (const c of chans) {
    if (!known.has(c.id) || !feeding(c.id).length) continue; // a pure bus: its sound is in the stems that feed it
    const { mix, keys } = through(c.id);
    add(c.name, mix, [...feeding(c.id), ...keys.flatMap(feeding)]);
  }
  for (const s of parts) if (s.into === null) add(s.name, project, [s.id]); // straight to the master
  return stems;
}
