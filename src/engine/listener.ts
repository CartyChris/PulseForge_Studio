/**
 * Firefox's audio contexts have no settings for where the listener stands, and Tone won't start without them. The studio
 * never moves the listener, so where they are missing Tone gets some that lead nowhere.
 */
const PLACE = { positionX: 0, positionY: 0, positionZ: 0, forwardX: 0, forwardY: 0, forwardZ: -1, upX: 0, upY: 1, upZ: 0 };

export function withListener<T extends BaseAudioContext>(raw: T): T {
  for (const [key, value] of Object.entries(PLACE)) {
    if (key in raw.listener) continue;
    const { offset } = raw.createConstantSource();
    offset.value = value;
    Object.defineProperty(raw.listener, key, { value: offset });
  }
  return raw;
}
