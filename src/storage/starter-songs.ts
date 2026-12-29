/**
 * The songs on Home: each is a page of musical decisions (chords, tunes, drum grids, form, sounds) that the
 * producer turns into a full, editable, mixed session the moment it is opened. All tunes and progressions are our own.
 */
import { createEmptyProject, newId, type Project } from "../../shared/project";
import { buildProduction, ProductionSpecSchema, type ProductionSpec, type SectionRole, type PartRole } from "../../shared/producer";
import { applyProduction } from "../state/production";

/** The full, editable song a production spec describes. */
export function produced(name: string, spec: Partial<ProductionSpec>): Project {
  const prod = buildProduction(ProductionSpecSchema.parse({ title: name, ...spec }));
  return { ...applyProduction(createEmptyProject(name, prod.spec.bpm), prod), name };
}

export interface StarterSong {
  id: string;
  name: string;
  description: string;
  /** the two colours of its tile */
  cover: [string, string];
  spec: Partial<ProductionSpec>;
  /** dB on a mixer strip, where this song's own sounds need it */
  trim?: Partial<Record<"Bass" | "Chords" | "Melody" | "Counter", number>>;
}

/** A 2-bar tune: "degree@step:length", degrees counted from the key note (0), 7 = an octave up. */
const tune = (s: string) => s.split(" ").map((n) => { const m = /^(-?\d+)@(\d+):(\d+)$/.exec(n)!; return { degree: +m[1]!, step: +m[2]!, length: +m[3]! }; });
type Section = NonNullable<ProductionSpec["sections"]>[number];
const part = (name: string, role: SectionRole, bars: number, energy: number, more: Partial<Section> = {}): Section => ({ name, role, bars, energy, ...more });
const ALL: PartRole[] = ["drums", "bass", "chords", "melody", "counter"], NO_LEAD: PartRole[] = ["drums", "bass", "chords", "counter"];

export const STARTER_SONGS: StarterSong[] = [
  {
    id: "hiphop-90", name: "Corner Light", description: "Hip-hop at 90 BPM: swung drums, a walking bass and warm keys, with room to rap", cover: ["#ff9a3d", "#7a2e12"],
    spec: (() => {
      const hook = tune("4@0:3 5@3:2 4@6:2 2@8:5 0@14:2 1@16:3 2@19:2 4@22:2 1@24:6"), verse = tune("2@4:3 1@8:2 0@10:4 -1@20:3 0@24:6");
      return { genre: "boom-bap", bpm: 90, key: "D", scale: "minor", swing: 0.4, seed: 901, progression: ["i", "VI", "iv", "v"], motif: hook, instruments: { kit: "modern-hiphop", chords: "ep-warm", melody: "flute", counter: "strings-ensemble" },
        sections: [part("Intro", "intro", 4, 0.4), part("Verse", "verse", 16, 0.65, { motif: verse }), part("Hook", "hook", 8, 0.95), part("Verse 2", "verse", 16, 0.7, { motif: verse, parts: ALL }), part("Hook", "hook", 8, 0.95), part("Outro", "outro", 4, 0.3)] };
    })(),
  },
  {
    id: "trap-140", name: "Night Bus", description: "Modern trap at 140 BPM: sliding 808s, rolling hats and a cold bell tune", cover: ["#ff4d5e", "#2a0f3d"],
    spec: (() => {
      const hook = tune("7@0:3 4@3:3 5@6:4 4@10:2 2@12:4 7@16:3 4@19:3 8@22:4 7@26:5"), verse = tune("4@0:6 2@8:3 0@14:4 1@24:6");
      return { genre: "trap", bpm: 140, key: "F", scale: "minor", seed: 1407, progression: ["i", "i", "VI", "v"], motif: hook, drums: { kick: "x......x..x.....|x..x......x...x." },
        sections: [part("Intro", "intro", 4, 0.35), part("Hook", "hook", 8, 0.92), part("Verse", "verse", 16, 0.65, { motif: verse }), part("Hook", "hook", 8, 0.92), part("Bridge", "bridge", 8, 0.42, { motif: verse }), part("Verse 2", "verse", 8, 0.7, { motif: verse, parts: NO_LEAD }), part("Last Hook", "hook", 8, 1), part("Outro", "outro", 4, 0.3)] };
    })(),
  },
  {
    id: "electronic-128", name: "Glasshouse", description: "Festival house at 128 BPM: a bright lead, big builds and two drops", cover: ["#3ec6ff", "#4b2bd6"],
    trim: { Bass: -1, Chords: -2 },
    spec: (() => {
      const drop = tune("4@0:3 4@3:3 7@6:4 6@10:2 4@12:4 2@16:3 4@19:3 5@22:4 4@26:2 3@28:4"), calm = tune("4@0:6 7@8:6 6@16:6 4@24:7");
      return { genre: "house", bpm: 128, key: "A", scale: "minor", seed: 1281, progression: ["VI", "VII", "i", "III"], motif: drop, instruments: { kit: "electronic", chords: "supersaw-chords", melody: "forge-lead-festival", counter: "forge-pad-aurora", bass: "forge-bass-pluck" }, styles: { chords: "pulse" },
        sections: [part("Intro", "intro", 8, 0.4, { parts: ["drums", "chords"] }), part("Verse", "verse", 8, 0.6, { motif: calm }), part("Build", "build", 8, 0.75, { motif: calm }), part("Drop", "drop", 16, 1), part("Breakdown", "breakdown", 8, 0.4, { motif: calm }), part("Build", "build", 8, 0.75), part("Drop", "drop", 16, 1), part("Outro", "outro", 8, 0.35, { parts: ["drums", "chords"] })] };
    })(),
  },
  {
    id: "uk-drill", name: "Grey Postcode", description: "UK drill at 142 BPM: skipping hats, 808s that dive and climb, dark strings", cover: ["#8b6cff", "#12142b"],
    trim: { Bass: -1.5 },
    spec: (() => {
      const hook = tune("0@0:3 2@3:3 3@6:4 2@12:2 0@14:2 -1@16:4 2@20:3 1@24:6"), verse = tune("4@2:4 3@8:4 2@18:3 0@22:7");
      return { genre: "drill", bpm: 142, key: "G#", scale: "minor", seed: 1423, progression: ["i", "VI", "iv", "v"], motif: hook, instruments: { melody: "pizzicato" }, drums: { kick: "x.........x..x..|x..x......x.....", snare: "........x.......|........x.....o." },
        sections: [part("Intro", "intro", 4, 0.35), part("Hook", "hook", 8, 0.92), part("Verse", "verse", 16, 0.66, { motif: verse }), part("Hook", "hook", 8, 0.92), part("Bridge", "bridge", 4, 0.4), part("Verse 2", "verse", 16, 0.7, { motif: verse, parts: NO_LEAD }), part("Last Hook", "hook", 8, 1), part("Outro", "outro", 4, 0.3)] };
    })(),
  },
  {
    id: "tech-house", name: "Second Room", description: "Tech house at 126 BPM: a rolling bass, chopped vowels and organ stabs", cover: ["#4fe39a", "#0f3b46"],
    spec: (() => {
      const chop = tune("0@2:1 0@5:1 2@7:2 0@13:1 0@18:1 0@21:1 -1@23:2 2@27:1 0@30:2");
      return { genre: "house", bpm: 126, key: "G", scale: "minor", seed: 1262, progression: ["i", "i", "iv", "i"], motif: chop, instruments: { bass: "forge-bass-funk", melody: "forge-vox-chop", counter: "forge-pad-tide" }, styles: { bass: "rolling" }, drums: { perc: "...x..x....x..x.", "conga-high": "..x..x....x..x.x" },
        sections: [part("Intro", "intro", 8, 0.45, { parts: ["drums", "bass"] }), part("Groove", "verse", 16, 0.7), part("Breakdown", "breakdown", 8, 0.42), part("Build", "build", 4, 0.75), part("Drop", "drop", 16, 1), part("Outro", "outro", 8, 0.45, { parts: ["drums", "bass"] })] };
    })(),
  },
  {
    id: "melodic-techno", name: "Long Tunnel", description: "Melodic techno at 123 BPM: a drifting sequence that opens up over a dark pad", cover: ["#9aa7ff", "#1a1038"],
    spec: (() => {
      const lead = tune("0@0:2 4@3:2 7@6:2 6@8:2 4@11:2 2@14:2 0@16:2 4@19:2 8@22:2 7@24:2 4@27:2 6@30:2");
      return { genre: "techno", bpm: 123, key: "F", scale: "minor", seed: 1233, progression: ["i", "VI", "III", "VII"], motif: lead, instruments: { bass: "forge-bass-pluck", chords: "forge-pad-aurora", melody: "forge-arp-drift", counter: "forge-pad-dark" }, styles: { chords: "pad" }, mix: { reverb: 0.45, delay: 0.4 },
        sections: [part("Intro", "intro", 8, 0.4, { parts: ["drums", "bass"] }), part("Groove", "verse", 8, 0.62), part("Breakdown", "breakdown", 16, 0.4), part("Build", "build", 8, 0.75), part("Drop", "drop", 16, 1), part("Outro", "outro", 8, 0.4, { parts: ["drums", "bass", "chords"] })] };
    })(),
  },
  {
    id: "drum-and-bass", name: "Overpass", description: "Drum & bass at 174 BPM: fast breaks, a wide reese and glassy pads", cover: ["#ff9f43", "#0d2a5e"],
    trim: { Bass: -1.5 },
    spec: (() => {
      const drop = tune("7@0:3 6@3:3 4@6:6 2@14:2 4@16:3 6@19:3 2@22:8"), calm = tune("4@0:8 6@8:8 7@16:10");
      return { genre: "dnb", bpm: 174, key: "E", scale: "minor", seed: 1741, progression: ["VI", "VII", "i", "v"], motif: drop,
        sections: [part("Intro", "intro", 16, 0.4, { motif: calm, parts: ["drums", "chords", "melody"] }), part("Build", "build", 8, 0.72, { motif: calm }), part("Drop", "drop", 16, 1), part("Breakdown", "breakdown", 16, 0.4, { motif: calm }), part("Build", "build", 8, 0.72, { motif: calm }), part("Drop", "drop", 16, 1), part("Outro", "outro", 8, 0.35, { parts: ["drums", "chords"] })] };
    })(),
  },
  {
    id: "amapiano", name: "Copper Sun", description: "Amapiano at 112 BPM: log drums, shakers and easy jazz chords", cover: ["#ffd166", "#b8441f"],
    spec: (() => {
      const hook = tune("4@2:2 5@4:3 4@8:2 2@11:4 1@18:2 2@20:3 4@24:2 0@27:4"), verse = tune("2@4:4 1@12:3 0@20:6");
      return { genre: "afrobeats", bpm: 112, key: "C", scale: "minor", swing: 0.2, seed: 1125, progression: ["i", "VII", "VI", "v"], motif: hook, instruments: { kit: "amapiano", melody: "marimba", chords: "ep-classic", counter: "flute" }, styles: { chords: "block" }, drums: { kick: "x...x...x...x...", rimshot: "...x..x....x..x." },
        sections: [part("Intro", "intro", 4, 0.4), part("Verse", "verse", 8, 0.62, { motif: verse }), part("Hook", "hook", 8, 0.92), part("Verse", "verse", 8, 0.65), part("Hook", "hook", 8, 0.92), part("Bridge", "bridge", 4, 0.45, { motif: verse }), part("Last Hook", "hook", 8, 1), part("Outro", "outro", 4, 0.35)] };
    })(),
  },
  {
    id: "synthwave", name: "Chrome Coast", description: "Synthwave at 104 BPM: gated snares, a running bass and a lead that soars", cover: ["#ff7bd5", "#2b1a7a"],
    spec: (() => {
      const chorus = tune("4@0:6 5@6:2 4@8:4 2@12:4 6@16:6 5@22:2 4@24:8"), verse = tune("0@0:2 2@2:2 4@4:2 7@6:2 6@8:2 4@10:2 2@12:2 4@14:2 0@16:2 2@18:2 5@20:2 7@22:2 6@24:2 5@26:2 4@28:2 2@30:2");
      return { genre: "synthwave", bpm: 104, key: "D", scale: "minor", seed: 1044, progression: ["i", "VI", "III", "VII"], motif: chorus, instruments: { melody: "forge-lead-soar" },
        sections: [part("Intro", "intro", 4, 0.4, { motif: verse }), part("Verse", "verse", 8, 0.6, { motif: verse }), part("Pre-Chorus", "pre-chorus", 4, 0.75, { motif: verse }), part("Chorus", "chorus", 8, 0.95), part("Verse", "verse", 8, 0.62), part("Chorus", "chorus", 8, 0.95), part("Bridge", "bridge", 4, 0.45, { motif: verse }), part("Last Chorus", "chorus", 8, 1), part("Outro", "outro", 4, 0.35, { motif: verse })] };
    })(),
  },
  {
    id: "hyperpop", name: "Sugar Static", description: "Hyperpop at 160 BPM: a laser lead, blown-out 808s and sugar-rush chords", cover: ["#ff6fcf", "#3ee6d0"],
    trim: { Bass: -2.5, Chords: -6, Melody: -1 },
    spec: (() => {
      const chorus = tune("4@0:2 4@2:2 5@4:3 4@7:1 2@8:3 0@12:2 2@14:2 4@16:2 4@18:2 6@20:3 7@24:6"), verse = tune("0@0:2 1@2:2 2@4:4 1@10:2 0@12:3 -1@16:2 0@18:2 1@20:6");
      return { genre: "pop", bpm: 160, key: "F#", scale: "major", seed: 1609, progression: ["IV", "V", "vi", "iii"], motif: chorus, instruments: { kit: "glitch-lab", bass: "forge-808-knock", chords: "forge-stab-rave", melody: "forge-lead-hyper", counter: "supersaw-chords" }, styles: { bass: "808", chords: "pluck" }, drums: { kick: "x.....x...x.....|x..x..x...x.....", "hat-closed": "x.x.x.xxx.x.x.x.|x.x.xxx.x.x.x.rr", clap: "........x.......", snare: "........x......." },
        sections: [part("Intro", "intro", 4, 0.4, { motif: verse }), part("Verse", "verse", 8, 0.62, { motif: verse }), part("Pre-Chorus", "pre-chorus", 4, 0.75, { motif: verse }), part("Chorus", "chorus", 16, 0.96), part("Verse", "verse", 8, 0.62), part("Pre-Chorus", "pre-chorus", 4, 0.75), part("Chorus", "chorus", 16, 0.96), part("Bridge", "bridge", 4, 0.42, { motif: verse }), part("Last Chorus", "chorus", 8, 1), part("Outro", "outro", 4, 0.3)] };
    })(),
  },
  {
    id: "rnb-slow", name: "Slow Satin", description: "R&B at 72 BPM: soft ninth chords, finger snaps and a nylon guitar", cover: ["#c56cff", "#5a1638"],
    trim: { Bass: -1.5 },
    spec: (() => {
      const hook = tune("4@0:4 5@5:2 4@7:3 2@11:4 1@16:4 2@21:2 4@23:3 0@27:5"), verse = tune("2@6:3 4@10:5 1@22:3 0@26:5");
      return { genre: "rnb", bpm: 72, key: "D#", scale: "major", seed: 722, progression: ["IV", "iii", "vi", "I"], motif: hook,
        sections: [part("Intro", "intro", 4, 0.38), part("Verse", "verse", 8, 0.62, { motif: verse }), part("Hook", "hook", 8, 0.9), part("Verse 2", "verse", 8, 0.66, { motif: verse, parts: ALL }), part("Last Hook", "hook", 8, 0.98), part("Outro", "outro", 4, 0.35)] };
    })(),
  },
  { id: "lofi-tape", name: "Lo-Fi Beat Tape", description: "Dusty keys and swung drums at 78 BPM, ready to chop or vibe to", cover: ["#7fd1ae", "#4a3b2a"], spec: { genre: "lofi", bpm: 78, seed: 3303 } },
  { id: "phonk-memphis", name: "Memphis Phonk", description: "Cowbells, distorted 808s and dark loops at 140 BPM", cover: ["#ff4d5e", "#14060a"], spec: { genre: "phonk", bpm: 140, seed: 4404 } },
  { id: "screwed-tape", name: "Chopped & Screwed Tape", description: "Houston syrup at 70 BPM: slow 808s, hazy keys, echo. Screw it further from the Song page", cover: ["#a06cff", "#1c0f3a"], spec: { genre: "screwed", bpm: 70, seed: 1101 } },
  { id: "sample-flip", name: "Sample Flip (Boom Bap)", description: "Only drums and bass at 90 BPM: drop your sample on the Sample page and chop it to pads", cover: ["#ffc94d", "#46321a"], spec: { genre: "boom-bap", bpm: 90, seed: 2202, sections: [
    part("Intro", "intro", 4, 0.4, { parts: ["drums"] }), part("Verse", "verse", 16, 0.7, { parts: ["drums", "bass"] }), part("Hook", "hook", 8, 0.9, { parts: ["drums", "bass"] }), part("Outro", "outro", 4, 0.4, { parts: ["drums"] })] } },
];

/** Open one: the whole song, with a marker at each place worth jumping to. */
export function openStarter(song: StarterSong): Project {
  const p = produced(song.name, song.spec);
  const mixer = { channels: p.mixer.channels.map((c) => ({ ...c, volumeDb: c.volumeDb + (song.trim?.[c.name as "Bass"] ?? 0) })) };
  return { ...p, mixer, markers: p.sections.filter((s) => /drop|hook|chorus|breakdown|bridge/i.test(s.name)).map((s) => ({ id: newId("mk"), name: s.name, tick: s.startTick, color: s.color })) };
}
