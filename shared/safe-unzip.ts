/** Unzip a file someone handed us. The sizes it claims are checked before anything is unpacked, so a tiny file can't fill the memory. */
import { unzipSync } from "fflate";

const MAX_ENTRY = 512 * 1024 * 1024, MAX_FILES = 20_000;
/** quiet recordings shrink a lot; nothing real of any size shrinks more than this */
const FREE = 512 * 1024 * 1024, RATIO = 30;

export function unzipSafely(data: ArrayBuffer): Record<string, Uint8Array> {
  let total = 0, files = 0;
  const limit = Math.max(FREE, data.byteLength * RATIO);
  return unzipSync(new Uint8Array(data), {
    filter: ({ name, originalSize }) => {
      if (name.split(/[\\/]/).includes("..") || /^[\\/]|^[a-zA-Z]:/.test(name)) throw new Error(`Unsafe path in the file: ${name.slice(0, 80)}`);
      total += originalSize;
      if (originalSize > MAX_ENTRY || total > limit || ++files > MAX_FILES) throw new Error("This file unpacks to far more than a real project holds, so it was not opened");
      return !name.endsWith("/");
    },
  });
}
