/**
 * iPhone: web audio follows the mute switch unless the page says it is a player, so on silent every
 * beat was inaudible while the playhead moved. Safari refuses the microphone in that mode, so
 * anything that records switches first and switches back after. Does nothing in other browsers.
 */
export function setAudioSession(type: "playback" | "play-and-record"): void {
  try {
    const s = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
    if (s) s.type = type;
  } catch { /* not supported */ }
}
