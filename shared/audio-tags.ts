/**
 * What a file says about itself, in each format's own way: ID3v2.3 for MP3, Vorbis comments and a
 * picture for FLAC, LIST/INFO + bext + acid + cue for WAV.
 */
export interface AudioTags {
  title?: string;
  artist?: string;
  bpm?: number;
  /** musical key, e.g. "F# minor" */
  key?: string;
  cover?: CoverArt;
}
export interface CoverArt { mime: "image/jpeg" | "image/png"; data: Uint8Array; width?: number; height?: number }

const utf8 = (s: string) => new TextEncoder().encode(s);
export function concatBytes(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const be32 = (v: number) => new Uint8Array([v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
const le32 = (v: number) => new Uint8Array([v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24]);

/** "F# minor" -> "F#m", ID3's own spelling: at most three characters. Modes that aren't plain major or minor go by their third. */
export function id3Key(key: string): string {
  const [root = "", scale = ""] = key.trim().split(/\s+/);
  if (!/^[A-G][#b]?$/.test(root)) return "";
  return root + (/^(minor|min|m|aeolian|dorian|phrygian|locrian|harmonic-?minor|melodic-?minor|minor-?pentatonic|natural-?minor|blues)$/i.test(scale) ? "m" : "");
}

/** ID3v2.3 tag; text is Latin-1 where it fits (every player reads it), UTF-16 where it doesn't. */
export function id3v23(tags: AudioTags, encoderName = "PulseForge Studio"): Uint8Array {
  const frame = (id: string, body: Uint8Array) => concatBytes([utf8(id), be32(body.length), new Uint8Array(2), body]);
  const text = (s: string) => {
    if ([...s].every((c) => c.charCodeAt(0) < 256 && c.length === 1)) return Uint8Array.from([0, ...[...s].map((c) => c.charCodeAt(0))]);
    const out = new Uint8Array(3 + s.length * 2);
    out.set([1, 0xff, 0xfe]);
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); out[3 + i * 2] = c & 255; out[4 + i * 2] = c >> 8; }
    return out;
  };
  const frames: Uint8Array[] = [];
  if (tags.title) frames.push(frame("TIT2", text(tags.title)));
  if (tags.artist) frames.push(frame("TPE1", text(tags.artist)));
  if (tags.bpm) frames.push(frame("TBPM", text(String(Math.round(tags.bpm))))); // the standard wants a whole number
  const key = tags.key ? id3Key(tags.key) : "";
  if (key) frames.push(frame("TKEY", text(key)));
  frames.push(frame("TSSE", text(encoderName)));
  if (tags.cover) frames.push(frame("APIC", concatBytes([new Uint8Array(1), utf8(tags.cover.mime), new Uint8Array([0, 3, 0]), tags.cover.data])));
  const body = concatBytes(frames), n = body.length;
  return concatBytes([utf8("ID3"), new Uint8Array([3, 0, 0, (n >>> 21) & 127, (n >>> 14) & 127, (n >>> 7) & 127, n & 127]), body]);
}

/** FLAC VORBIS_COMMENT block body. */
export function vorbisComment(tags: AudioTags, vendor = "PulseForge Studio"): Uint8Array {
  const list = ([["TITLE", tags.title], ["ARTIST", tags.artist], ["BPM", tags.bpm ? String(tags.bpm) : ""], ["INITIALKEY", tags.key ? id3Key(tags.key) : ""], ["KEY", tags.key]] as const)
    .filter(([, v]) => v).map(([k, v]) => utf8(`${k}=${v}`));
  const v = utf8(vendor);
  return concatBytes([le32(v.length), v, le32(list.length), ...list.flatMap((c) => [le32(c.length), c])]);
}

/** FLAC PICTURE block body (front cover). */
export function flacPicture(c: CoverArt): Uint8Array {
  const mime = utf8(c.mime);
  return concatBytes([be32(3), be32(mime.length), mime, be32(0), be32(c.width ?? 0), be32(c.height ?? 0), be32(24), be32(0), be32(c.data.length), c.data]);
}
