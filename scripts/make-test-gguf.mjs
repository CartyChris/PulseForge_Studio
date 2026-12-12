// Writes a tiny, valid, random-weight llama GGUF (a few hundred KB) for testing "load your own
// .gguf" end to end without downloading anything. It speaks gibberish, on purpose.
//   node scripts/make-test-gguf.mjs out.gguf [megabytes-of-padding]
import fs from "node:fs";

const out = process.argv[2] ?? "tiny-test-Q4_0.gguf";
const padMB = Number(process.argv[3] ?? 0);
const EMB = 64, FF = 128, HEADS = 2, LAYERS = 1, CTX = 4096;

// SPM vocab: specials, every byte, then printable ASCII as ordinary tokens
const tokens = ["<unk>", "<s>", "</s>"], types = [2, 3, 3], scores = [0, 0, 0];
for (let i = 0; i < 256; i++) { tokens.push(`<0x${i.toString(16).toUpperCase().padStart(2, "0")}>`); types.push(6); scores.push(0); }
for (const c of "▁abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,:;'\"{}[]-_#!?/()") { tokens.push(c); types.push(1); scores.push(-tokens.length); }
const V = tokens.length;

const bufs = [];
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const f32 = (n) => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const str = (s) => { const b = Buffer.from(s, "utf8"); return Buffer.concat([u64(b.length), b]); };
const kv = [];
const S = (k, v) => kv.push(Buffer.concat([str(k), u32(8), str(v)]));
const U = (k, v) => kv.push(Buffer.concat([str(k), u32(4), u32(v)]));
const F = (k, v) => kv.push(Buffer.concat([str(k), u32(6), f32(v)]));
const A = (k, t, vs, enc) => kv.push(Buffer.concat([str(k), u32(9), u32(t), u64(vs.length), ...vs.map(enc)]));
S("general.architecture", "llama"); S("general.name", "PulseForge tiny test"); S("general.size_label", "150K"); U("general.file_type", 0);
U("llama.context_length", CTX); U("llama.embedding_length", EMB); U("llama.block_count", LAYERS); U("llama.feed_forward_length", FF);
U("llama.attention.head_count", HEADS); U("llama.attention.head_count_kv", HEADS); U("llama.rope.dimension_count", EMB / HEADS); U("llama.vocab_size", V);
F("llama.attention.layer_norm_rms_epsilon", 1e-5);
S("tokenizer.ggml.model", "llama");
A("tokenizer.ggml.tokens", 8, tokens, str); A("tokenizer.ggml.scores", 6, scores, f32); A("tokenizer.ggml.token_type", 5, types, i32);
U("tokenizer.ggml.bos_token_id", 1); U("tokenizer.ggml.eos_token_id", 2); U("tokenizer.ggml.unknown_token_id", 0);
S("tokenizer.chat_template", "{% for m in messages %}{{ m['role'] }}: {{ m['content'] }}\n{% endfor %}assistant: ");

let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 0.2;
const tensors = [
  ["token_embd.weight", [EMB, V]], ["output_norm.weight", [EMB], 1], ["output.weight", [EMB, V]],
  ["blk.0.attn_norm.weight", [EMB], 1], ["blk.0.attn_q.weight", [EMB, EMB]], ["blk.0.attn_k.weight", [EMB, EMB]], ["blk.0.attn_v.weight", [EMB, EMB]], ["blk.0.attn_output.weight", [EMB, EMB]],
  ["blk.0.ffn_norm.weight", [EMB], 1], ["blk.0.ffn_gate.weight", [EMB, FF]], ["blk.0.ffn_down.weight", [FF, EMB]], ["blk.0.ffn_up.weight", [EMB, FF]],
];
let off = 0;
const infos = [], datas = [];
for (const [name, dims, one] of tensors) {
  const n = dims.reduce((a, b) => a * b, 1);
  const d = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) d.writeFloatLE(one ? 1 : rnd(), i * 4);
  // steer it to plain text: random bytes are invalid UTF-8, which stops the engine. The first
  // dimension is a constant every token carries, and only readable tokens score on it.
  if (name === "token_embd.weight") for (let t = 0; t < V; t++) d.writeFloatLE(3, t * EMB * 4);
  if (name === "output.weight") for (let t = 0; t < V; t++) d.writeFloatLE(t === 2 || t >= 259 ? 6 : -6, t * EMB * 4);
  infos.push(Buffer.concat([str(name), u32(dims.length), ...dims.map(u64), u32(0), u64(off)]));
  const pad = (32 - (d.length % 32)) % 32;
  datas.push(d, Buffer.alloc(pad));
  off += d.length + pad;
}
bufs.push(Buffer.from("GGUF"), u32(3), u64(tensors.length), u64(kv.length), ...kv, ...infos);
const head = Buffer.concat(bufs);
fs.writeFileSync(out, Buffer.concat([head, Buffer.alloc((32 - (head.length % 32)) % 32), ...datas, Buffer.alloc(padMB * 1e6)]));
console.log(`${out}: ${fs.statSync(out).size} bytes, vocab ${V}`);
