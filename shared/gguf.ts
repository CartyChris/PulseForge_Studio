/**
 * Just enough of the GGUF format to look at a model file before loading it: is it really GGUF, is
 * it a chat model, how big a context was it trained for, which quantisation. Reads only the header.
 * Spec: github.com/ggml-org/ggml/blob/master/docs/gguf.md
 */
export interface GgufInfo {
  version: number;
  arch?: string;
  name?: string;
  /** "1.2B" */
  sizeLabel?: string;
  /** "Q4_K_M" */
  quant?: string;
  contextLength?: number;
  blocks?: number;
  /** split files: part n of count */
  split?: { no: number; count: number };
  /** why this file can't be used for writing beats (null = fine) */
  problem: string | null;
}

// llama.cpp `enum llama_ftype`
const FTYPE: Record<number, string> = {
  0: "F32", 1: "F16", 2: "Q4_0", 3: "Q4_1", 7: "Q8_0", 8: "Q5_0", 9: "Q5_1", 10: "Q2_K", 11: "Q3_K_S", 12: "Q3_K_M", 13: "Q3_K_L",
  14: "Q4_K_S", 15: "Q4_K_M", 16: "Q5_K_S", 17: "Q5_K_M", 18: "Q6_K", 19: "IQ2_XXS", 20: "IQ2_XS", 21: "Q2_K_S", 22: "IQ3_XS",
  23: "IQ3_XXS", 24: "IQ1_S", 25: "IQ4_NL", 26: "IQ3_S", 27: "IQ3_M", 28: "IQ2_S", 29: "IQ2_M", 30: "IQ4_XS", 31: "IQ1_M", 32: "BF16",
};
const SCALAR: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
const T_STRING = 8, T_ARRAY = 9;

class OutOfData extends Error {}

/** Parse the header out of the first bytes of a file. A header cut short is fine: we keep what we got. */
export function parseGgufHeader(buf: ArrayBuffer): GgufInfo {
  const v = new DataView(buf);
  if (buf.byteLength < 24 || v.getUint32(0, false) !== 0x47475546) {
    return { version: 0, problem: "This isn't a GGUF model file." };
  }
  const version = v.getUint32(4, true);
  if (version < 2 || version > 3) return { version, problem: `This GGUF is version ${version}, which can't be read here.` };
  let at = 24;
  const kv: Record<string, string | number | boolean> = {};
  const need = (n: number) => { if (at + n > buf.byteLength) throw new OutOfData(); };
  const u32 = () => { need(4); const x = v.getUint32(at, true); at += 4; return x; };
  const u64 = () => { need(8); const x = Number(v.getBigUint64(at, true)); at += 8; return x; };
  const str = () => { const n = u64(); need(n); const s = new TextDecoder().decode(new Uint8Array(buf, at, n)); at += n; return s; };
  const scalar = (t: number): string | number | boolean => {
    const size = SCALAR[t];
    if (!size) throw new OutOfData(); // unknown type: stop here rather than misread
    need(size);
    const p = at;
    at += size;
    switch (t) {
      case 0: return v.getUint8(p);
      case 1: return v.getInt8(p);
      case 2: return v.getUint16(p, true);
      case 3: return v.getInt16(p, true);
      case 4: return v.getUint32(p, true);
      case 5: return v.getInt32(p, true);
      case 6: return v.getFloat32(p, true);
      case 7: return v.getUint8(p) !== 0;
      case 10: return Number(v.getBigUint64(p, true));
      case 11: return Number(v.getBigInt64(p, true));
      default: return v.getFloat64(p, true);
    }
  };
  const skip = (t: number): void => {
    if (t === T_STRING) { const n = u64(); need(n); at += n; return; }
    if (t === T_ARRAY) {
      const et = u32();
      const n = u64();
      const size = SCALAR[et];
      if (size) { need(size * n); at += size * n; } else for (let i = 0; i < n; i++) skip(et);
      return;
    }
    scalar(t);
  };
  try {
    const count = Number(v.getBigUint64(16, true));
    for (let i = 0; i < count; i++) {
      const key = str();
      const t = u32();
      if (t === T_ARRAY) skip(t);
      else kv[key] = t === T_STRING ? str() : scalar(t);
    }
  } catch (e) {
    if (!(e instanceof OutOfData) && !(e instanceof RangeError)) throw e;
  }

  const text = (k: string) => (typeof kv[k] === "string" && kv[k] ? (kv[k] as string).slice(0, 120) : undefined);
  const num = (k: string) => (typeof kv[k] === "number" && Number.isFinite(kv[k]) ? (kv[k] as number) : undefined);
  const arch = text("general.architecture");
  const type = text("general.type");
  const ftype = num("general.file_type");
  const splitCount = num("split.count");
  let problem: string | null = null;
  if (type === "mmproj" || arch === "clip") problem = "This is a vision add-on (mmproj), not a chat model. Pick the model's main .gguf file.";
  else if (type === "adapter") problem = "This is a LoRA adapter, not a whole model. Pick the model's main .gguf file.";
  else if (type === "imatrix") problem = "This is calibration data (imatrix), not a model.";
  else if (arch && /bert|embed|t5encoder|wavtokenizer/i.test(arch)) problem = "This is an embedding or audio model, which can't write text. Pick a chat (instruct) model.";
  else if ((splitCount ?? 1) > 1) problem = `This is one piece of a model split into ${splitCount} files. Use a single-file version.`;
  return {
    version, arch,
    name: text("general.name") ?? text("general.basename"),
    sizeLabel: text("general.size_label"),
    quant: ftype === undefined ? undefined : FTYPE[ftype],
    contextLength: arch ? num(`${arch}.context_length`) : undefined,
    blocks: arch ? num(`${arch}.block_count`) : undefined,
    ...((splitCount ?? 1) > 1 ? { split: { no: num("split.no") ?? 0, count: splitCount! } } : {}),
    problem,
  };
}

/** Read the header of a picked file (or any Blob). */
export async function readGguf(file: Blob): Promise<GgufInfo> {
  // the facts we want come before the (large) tokenizer tables, so 1 MB is nearly always plenty
  return parseGgufHeader(await file.slice(0, 1 << 20).arrayBuffer());
}

/** "Qwen3-1.7B-Q4_K_M.gguf" → quant tag from a file name, for headers that don't carry one. */
export const quantFromName = (name: string): string | undefined => /(?:^|[-_.])((?:I?Q\d(?:_[A-Z0-9]+)*)|F16|F32|BF16)(?=[-_.]|$)/i.exec(name)?.[1]?.toUpperCase();

export const fmtBytes = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

/** Will a model of this size run here? Phones close a page that takes too much memory. */
export function fitAdvice(bytes: number, phone: boolean): { level: "ok" | "tight" | "big"; text: string } {
  if (phone) {
    if (bytes <= 750e6) return { level: "ok", text: "Fits an iPhone comfortably" };
    if (bytes <= 1.3e9) return { level: "tight", text: "Tight on a phone: works on recent iPhones, and close other apps first" };
    return { level: "big", text: "Probably too big for a phone: iOS may close the app while it loads. Under 1 GB is safest" };
  }
  if (bytes <= 2.2e9) return { level: "ok", text: "Fits in this browser" };
  if (bytes <= 3.6e9) return { level: "tight", text: "Large for a browser: it may take a minute to load" };
  return { level: "big", text: "Probably too big for a browser. Ollama or LM Studio will run it better" };
}
