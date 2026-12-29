/** WAV encode/decode — pure TypeScript, runs in browser and Node (tests). */
import { concatBytes, type AudioTags } from "./audio-tags";
import { quantizeAll, type Dither } from "./dither";

export interface WavInfo {
  sampleRate: number;
  channels: number;
  bitDepth: number;
  frames: number;
  durationSec: number;
}

export type BitDepth = 16 | 24 | 32; // 32 = IEEE float

export interface WavExtras {
  /** noise that hides rounding; 16 and 24-bit only */
  dither?: Dither;
  tags?: AudioTags;
  /** song markers, in samples */
  markers?: Array<{ name: string; sample: number }>;
  /** the file is exactly this many beats: other DAWs then drop it in at their own tempo */
  loop?: { beats: number; timeSignature?: { num: number; den: number } };
}

export function encodeWav(channelData: Float32Array[], sampleRate: number, bitDepth: BitDepth = 16, extras: WavExtras = {}): ArrayBuffer {
  const channels = channelData.length;
  if (channels < 1) throw new Error("encodeWav: no channels");
  const frames = channelData[0]!.length;
  const blockAlign = (channels * bitDepth) / 8, dataSize = frames * blockAlign;
  const fmt = new DataView(new ArrayBuffer(16));
  fmt.setUint16(0, bitDepth === 32 ? 3 : 1, true); // 3 = IEEE float
  fmt.setUint16(2, channels, true);
  fmt.setUint32(4, sampleRate, true);
  fmt.setUint32(8, sampleRate * blockAlign, true);
  fmt.setUint16(12, blockAlign, true);
  fmt.setUint16(14, bitDepth, true);
  const { before, after } = describe(extras);
  const head = concatBytes([chunk("fmt ", new Uint8Array(fmt.buffer)), ...before]), tail = concatBytes(after), pad = dataSize % 2;
  const size = 12 + head.length + 8 + dataSize + pad + tail.length;
  if (size > 0xffffffff) throw new Error("That's over 4 GB, more than a WAV file can hold");
  const buffer = new ArrayBuffer(size), bytes = new Uint8Array(buffer), view = new DataView(buffer);
  bytes.set(ascii("RIFF"));
  view.setUint32(4, size - 8, true);
  bytes.set(ascii("WAVE"), 8);
  bytes.set(head, 12);
  let off = 12 + head.length;
  bytes.set(ascii("data"), off);
  view.setUint32(off + 4, dataSize, true);
  off += 8;
  bytes.set(tail, off + dataSize + pad);

  if (bitDepth === 32) { // float keeps peaks over 0 dB: nothing is lost, and turning it down brings them back
    for (let f = 0; f < frames; f++) for (let c = 0; c < channels; c++, off += 4) view.setFloat32(off, channelData[c]![f] ?? 0, true);
    return buffer;
  }
  const pcm = quantizeAll(channelData, bitDepth, extras.dither ?? "off");
  for (let f = 0; f < frames; f++) for (const ch of pcm) {
    const v = ch[f]!;
    bytes[off++] = v;
    bytes[off++] = v >> 8;
    if (bitDepth === 24) bytes[off++] = v >> 16;
  }
  return buffer;
}

const ascii = (s: string) => Uint8Array.from([...s].map((c) => (c.charCodeAt(0) < 128 ? c.charCodeAt(0) : 63)));
const utf8 = (s: string) => new TextEncoder().encode(s);
const chunk = (id: string, body: Uint8Array) => {
  const out = new Uint8Array(8 + body.length + (body.length % 2));
  out.set(ascii(id));
  new DataView(out.buffer).setUint32(4, body.length, true);
  out.set(body, 8);
  return out;
};
const zeroEnded = (s: string) => concatBytes([utf8(s), new Uint8Array(1)]);

/** The chunks that go before and after the audio. */
function describe({ tags, markers, loop }: WavExtras): { before: Uint8Array[]; after: Uint8Array[] } {
  const before: Uint8Array[] = [], after: Uint8Array[] = [];
  if (tags) {
    const about = [tags.title, tags.artist && `by ${tags.artist}`, tags.bpm && `${tags.bpm} BPM`, tags.key].filter(Boolean).join(", ");
    const bext = new Uint8Array(602);
    bext.set(ascii(about).subarray(0, 255));
    bext.set(ascii("PulseForge Studio"), 256);
    new DataView(bext.buffer).setUint16(346, 1, true); // version
    before.push(chunk("bext", bext));
    const info: Uint8Array[] = [ascii("INFO")];
    const add = (id: string, v?: string) => { if (v) info.push(chunk(id, zeroEnded(v))); };
    add("INAM", tags.title); add("IART", tags.artist); add("ICMT", [tags.bpm && `${tags.bpm} BPM`, tags.key].filter(Boolean).join(", ")); add("ISFT", "PulseForge Studio");
    after.push(chunk("LIST", concatBytes(info)));
  }
  if (loop && tags?.bpm) {
    const acid = new DataView(new ArrayBuffer(24)), root = rootNote(tags.key);
    acid.setUint32(0, 4 | (root === null ? 0 : 2), true); // may be stretched; root note known
    acid.setUint16(4, root ?? 60, true);
    acid.setUint16(6, 0x8000, true);
    acid.setUint32(12, Math.max(1, Math.round(loop.beats)), true);
    acid.setUint16(16, loop.timeSignature?.den ?? 4, true);
    acid.setUint16(18, loop.timeSignature?.num ?? 4, true);
    acid.setFloat32(20, tags.bpm, true);
    before.push(chunk("acid", new Uint8Array(acid.buffer)));
  }
  if (markers?.length) {
    const cue = new DataView(new ArrayBuffer(4 + markers.length * 24)), names: Uint8Array[] = [ascii("adtl")];
    cue.setUint32(0, markers.length, true);
    markers.forEach((m, i) => {
      const at = 4 + i * 24;
      cue.setUint32(at, i + 1, true);
      cue.setUint32(at + 4, m.sample, true);
      new Uint8Array(cue.buffer).set(ascii("data"), at + 8);
      cue.setUint32(at + 20, m.sample, true);
      names.push(chunk("labl", concatBytes([new Uint8Array(Uint32Array.of(i + 1).buffer), zeroEnded(m.name)])));
    });
    after.push(chunk("cue ", new Uint8Array(cue.buffer)), chunk("LIST", concatBytes(names)));
  }
  return { before, after };
}

/** "F# minor" -> 66 (the octave above middle C, where samplers expect it). */
function rootNote(key?: string): number | null {
  const m = /^([A-G])([#b]?)/.exec(key ?? "");
  return m ? 60 + ((({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]!] ?? 0) + (m[2] === "#" ? 1 : m[2] === "b" ? 11 : 0)) % 12) : null;
}

/** Seamless loop: add everything after `loopSamples` (reverb/delay tail) back onto the start.
 *  Too loud after that? Both sides come down together (`keepUnder` = 0 leaves the level alone). */
export function foldTail(channelData: Float32Array[], loopSamples: number, keepUnder = 0.98): Float32Array[] {
  const out = channelData.map((c) => {
    const o = new Float32Array(loopSamples);
    o.set(c.subarray(0, loopSamples));
    for (let i = loopSamples; i < c.length; i++) { const j = (i - loopSamples) % loopSamples; o[j] = o[j]! + c[i]!; }
    return o;
  });
  const peak = peakLevel(out);
  if (keepUnder && peak > keepUnder) for (const o of out) for (let i = 0; i < o.length; i++) o[i] = o[i]! * (keepUnder / peak);
  return out;
}

export function parseWavHeader(buffer: ArrayBuffer): WavInfo {
  const view = new DataView(buffer);
  const str = (off: number, len: number) => {
    let s = "";
    for (let i = 0; i < len; i++) s += String.fromCharCode(view.getUint8(off + i));
    return s;
  };
  if (str(0, 4) !== "RIFF" || str(8, 4) !== "WAVE") throw new Error("Not a WAV file");
  // walk chunks
  let off = 12;
  let sampleRate = 0, channels = 0, bitDepth = 0, dataSize = 0;
  while (off + 8 <= view.byteLength) {
    const id = str(off, 4);
    const size = view.getUint32(off + 4, true);
    if (id === "fmt " && off + 24 <= view.byteLength) {
      channels = view.getUint16(off + 10, true);
      sampleRate = view.getUint32(off + 12, true);
      bitDepth = view.getUint16(off + 22, true);
    } else if (id === "data") {
      dataSize = Math.min(size, view.byteLength - off - 8); // a cut-off file says more than it holds
    }
    off += 8 + size + (size % 2);
  }
  if (!sampleRate || !channels || ![8, 16, 24, 32, 64].includes(bitDepth)) throw new Error("Malformed WAV: missing fmt chunk");
  const frames = Math.floor(dataSize / (channels * (bitDepth / 8)));
  return { sampleRate, channels, bitDepth, frames, durationSec: frames / sampleRate };
}

/** Decode WAV data chunk to float arrays (for tests / non-silence checks). */
export function decodeWavSamples(buffer: ArrayBuffer): { info: WavInfo; channelData: Float32Array[] } {
  const info = parseWavHeader(buffer);
  const view = new DataView(buffer);
  const str = (off: number, len: number) => {
    let s = "";
    for (let i = 0; i < len; i++) s += String.fromCharCode(view.getUint8(off + i));
    return s;
  };
  let off = 12;
  let dataOff = -1;
  while (off + 8 <= view.byteLength) {
    const id = str(off, 4);
    const size = view.getUint32(off + 4, true);
    if (id === "data") { dataOff = off + 8; break; }
    off += 8 + size + (size % 2);
  }
  if (dataOff < 0) throw new Error("Malformed WAV: no data chunk");
  const out: Float32Array[] = Array.from({ length: info.channels }, () => new Float32Array(info.frames));
  const bps = info.bitDepth / 8;
  for (let f = 0; f < info.frames; f++) {
    for (let c = 0; c < info.channels; c++) {
      const o = dataOff + (f * info.channels + c) * bps;
      let v = 0;
      if (info.bitDepth === 16) v = view.getInt16(o, true) / 0x8000;
      else if (info.bitDepth === 24) {
        let raw = view.getUint8(o) | (view.getUint8(o + 1) << 8) | (view.getUint8(o + 2) << 16);
        if (raw & 0x800000) raw |= ~0xffffff;
        v = raw / 0x800000;
      } else v = view.getFloat32(o, true);
      out[c]![f] = v;
    }
  }
  return { info, channelData: out };
}

export function peakLevel(channelData: Float32Array[]): number {
  let peak = 0;
  for (const ch of channelData) for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]!));
  return peak;
}
