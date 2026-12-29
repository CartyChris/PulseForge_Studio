/** Standard MIDI File read/write (format 0/1). Pure TS, no deps. */
import type { Note } from "../shared/project";
import { newId } from "../shared/project";
import { PPQ } from "../shared/time";
import { bpmAt, type Tempo } from "../shared/tempo";
import type { DrumRole } from "../shared/composition";

/** General MIDI drum notes, so a drum track plays right in any other music app. */
export const GM_DRUM: Record<DrumRole, number> = {
  kick: 36, "kick-808": 35, snare: 38, clap: 39, rimshot: 37, "hat-closed": 42, "hat-open": 46,
  ride: 51, crash: 49, "tom-low": 45, "tom-mid": 47, "tom-high": 50, shaker: 70, tambourine: 54,
  cowbell: 56, perc: 62, click: 76, impact: 57,
  snap: 39, "conga-high": 63, "conga-low": 64, bongo: 60, clave: 75, woodblock: 77,
  triangle: 81, agogo: 67, timbale: 65, "vox-hey": 78, "reverse-cymbal": 55, riser: 52,
};

// ---------- write ----------
function vlq(value: number): number[] {
  const out = [value & 0x7f];
  let v = value >> 7;
  while (v > 0) {
    out.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return out;
}

export interface MidiTrack { name: string; /** 0-15; 9 is the drum channel */ channel: number; notes: Pick<Note, "pitch" | "startTick" | "lengthTicks" | "velocity">[] }

const chunk = (tag: string, body: number[]): number[] =>
  [...tag].map((c) => c.charCodeAt(0)).concat((body.length >>> 24) & 0xff, (body.length >> 16) & 0xff, (body.length >> 8) & 0xff, body.length & 0xff, body);

/** One track per part (format 1); a single part stays a plain format 0 file. */
export function writeMidi(tracks: MidiTrack[], tempo: Tempo, timeSignature: { num: number; den: number } = { num: 4, den: 4 }): ArrayBuffer {
  const tempoBytes = (bpm: number) => { const us = Math.round(60_000_000 / bpm); return [0xff, 0x51, 0x03, (us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff]; };
  const bodies = tracks.map((t, i) => {
    const events: { tick: number; bytes: number[] }[] = [];
    for (const n of t.notes) {
      const pitch = Math.max(0, Math.min(127, Math.round(n.pitch)));
      const start = Math.max(0, Math.round(n.startTick));
      const vel = Math.max(1, Math.min(127, Math.round(n.velocity * 127)));
      events.push({ tick: start, bytes: [0x90 | t.channel, pitch, vel] });
      events.push({ tick: start + Math.max(1, Math.round(n.lengthTicks)), bytes: [0x80 | t.channel, pitch, 0] });
    }
    // at the same tick a note ends before the next one starts, or a repeated note would cut itself off
    if (i === 0 && typeof tempo !== "number") for (const c of tempo.changes) events.push({ tick: Math.round(c.tick), bytes: tempoBytes(c.bpm) });
    events.sort((a, b) => a.tick - b.tick || (a.bytes[0]! & 0xf0) - (b.bytes[0]! & 0xf0));
    const name = [...new TextEncoder().encode(t.name)];
    const body = [0x00, 0xff, 0x03, ...vlq(name.length), ...name];
    if (i === 0) {
      body.push(0x00, ...tempoBytes(bpmAt(tempo, 0)));
      body.push(0x00, 0xff, 0x58, 0x04, timeSignature.num, Math.round(Math.log2(timeSignature.den)), 24, 8);
    }
    let last = 0;
    for (const ev of events) { body.push(...vlq(ev.tick - last), ...ev.bytes); last = ev.tick; }
    body.push(0x00, 0xff, 0x2f, 0x00); // end of track
    return chunk("MTrk", body);
  });
  const header = chunk("MThd", [0, bodies.length > 1 ? 1 : 0, (bodies.length >> 8) & 0xff, bodies.length & 0xff, (PPQ >> 8) & 0xff, PPQ & 0xff]);
  return Uint8Array.from([header, ...bodies].flat()).buffer;
}

export const notesToMidi = (notes: Note[], bpm: number, name = "PulseForge"): ArrayBuffer => writeMidi([{ name, channel: 0, notes }], bpm);

// ---------- read ----------
export interface ParsedMidi {
  notes: Note[];
  bpm: number | null;
  name: string;
}

export function parseMidi(data: ArrayBuffer): ParsedMidi {
  const bytes = new Uint8Array(data);
  const view = new DataView(data);
  if (bytes.length < 14 || String.fromCharCode(...bytes.subarray(0, 4)) !== "MThd") throw new Error("Not a MIDI file");
  const numTracks = view.getUint16(10);
  const division = view.getUint16(12);
  if (division & 0x8000) throw new Error("SMPTE time division not supported");
  if (!division) throw new Error("This MIDI file is damaged");
  const scale = PPQ / division;

  let pos = 14;
  const notes: Note[] = [];
  let bpm: number | null = null;
  let name = "";

  for (let t = 0; t < numTracks && pos + 8 <= bytes.length; t++) {
    if (String.fromCharCode(...bytes.subarray(pos, pos + 4)) !== "MTrk") break;
    const len = view.getUint32(pos + 4);
    let p = pos + 8;
    const end = Math.min(p + len, bytes.length);
    let tick = 0;
    let running = 0;
    const open = new Map<number, { tick: number; velocity: number }>();

    const readVlq = () => {
      let v = 0;
      while (p < end) {
        const b = bytes[p++]!;
        v = v * 128 + (b & 0x7f);
        if (v > 0x0fffffff) throw new Error("This MIDI file is damaged"); // four bytes is the most the format allows
        if (!(b & 0x80)) break;
      }
      return v;
    };

    const close = (pitch: number) => {
      const start = open.get(pitch);
      if (!start) return;
      open.delete(pitch);
      notes.push({
        id: newId("n"),
        pitch,
        startTick: Math.round(start.tick * scale),
        lengthTicks: Math.max(1, Math.round((tick - start.tick) * scale)),
        velocity: start.velocity / 127,
        pan: 0,
        probability: 1,
      });
    };

    while (p < end) {
      tick += readVlq();
      if (p >= end) break;
      let status = bytes[p]!;
      if (status < 0x80) status = running;
      else { p++; running = status; }
      const type = status & 0xf0;
      if (status === 0xff) {
        const metaType = bytes[p++]!;
        const metaLen = readVlq();
        if (metaType === 0x51 && metaLen === 3) {
          const us = (bytes[p]! << 16) | (bytes[p + 1]! << 8) | bytes[p + 2]!;
          if (us) bpm ??= Math.min(400, Math.max(20, Math.round((60_000_000 / us) * 10) / 10)); // the tempo it starts with
        } else if (metaType === 0x03 && !name) {
          name = new TextDecoder().decode(bytes.subarray(p, Math.min(end, p + metaLen))).slice(0, 200);
        }
        p += metaLen;
      } else if (status === 0xf0 || status === 0xf7) {
        p += readVlq();
      } else if (type === 0x90 || type === 0x80) {
        if (p + 2 > end) break;
        const pitch = bytes[p++]! & 0x7f;
        const vel = bytes[p++]! & 0x7f;
        if (type === 0x90 && vel > 0) {
          close(pitch); // struck again before it was let go
          open.set(pitch, { tick, velocity: vel });
        } else close(pitch);
      } else if (type === 0xc0 || type === 0xd0) {
        p += 1;
      } else {
        p += 2;
      }
    }
    for (const pitch of [...open.keys()]) close(pitch); // never let go: it ends with the track
    pos = end;
  }
  return { notes, bpm, name };
}
