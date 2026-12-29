/** Web MIDI: reading a controller. Knows nothing about the studio; it turns bytes into messages. */

export type MidiMessage =
  | { type: "on"; ch: number; note: number; velocity: number }
  | { type: "off"; ch: number; note: number }
  | { type: "cc"; ch: number; num: number; value: number }
  | { type: "bend"; ch: number; amount: number } // -1 to 1
  | { type: "pressure"; ch: number; value: number };

/** Clock, sysex and anything else the studio has no use for is null. Channels are 1–16. */
export function decodeMidi(data: ArrayLike<number> | null | undefined): MidiMessage | null {
  if (!data || data.length < 2) return null;
  const ch = (data[0]! & 0x0f) + 1, a = data[1]! & 0x7f, b = (data[2] ?? 0) & 0x7f;
  switch (data[0]! & 0xf0) {
    case 0x90: return b ? { type: "on", ch, note: a, velocity: b } : { type: "off", ch, note: a };
    case 0x80: return { type: "off", ch, note: a };
    case 0xb0: return { type: "cc", ch, num: a, value: b };
    case 0xd0: return { type: "pressure", ch, value: a };
    case 0xe0: { const v = ((b << 7) | a) - 8192; return { type: "bend", ch, amount: v < 0 ? v / 8192 : v / 8191 }; }
    default: return null;
  }
}

export interface MidiDevice { id: string; name: string }
export interface MidiListener {
  onMessage(m: MidiMessage, deviceId: string, timeStamp: number): void;
  onDevices(devices: MidiDevice[]): void;
  /** a device that was sending is gone */
  onGone(deviceId: string): void;
}

export const midiSupported = (): boolean => typeof navigator !== "undefined" && typeof navigator.requestMIDIAccess === "function";

/** Ask for access and listen to every device, now and when plugged in later. Returns a stop function. Throws if refused. */
export async function listenToMidi(l: MidiListener): Promise<() => void> {
  const access = await navigator.requestMIDIAccess({ sysex: false });
  let known = new Map<string, MIDIInput>();
  const scan = () => {
    const now = new Map<string, MIDIInput>();
    access.inputs.forEach((input) => { if (input.state !== "disconnected") now.set(input.id, input); });
    for (const [id, input] of known) if (!now.has(id)) { input.onmidimessage = null; l.onGone(id); }
    for (const [id, input] of now) {
      if (known.get(id) !== input) input.onmidimessage = (e) => { const m = decodeMidi(e.data); if (m) l.onMessage(m, id, e.timeStamp); };
    }
    known = now;
    l.onDevices([...now.values()].map((i) => ({ id: i.id, name: i.name || "MIDI device" })));
  };
  access.onstatechange = scan;
  scan();
  return () => { access.onstatechange = null; for (const i of known.values()) i.onmidimessage = null; };
}
