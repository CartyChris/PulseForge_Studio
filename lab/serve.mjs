// static server with brotli, like the hosted site. usage: serve.mjs dir port
import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import zlib from "node:zlib";
const [dir, port] = process.argv.slice(2); const cache = new Map();
const T = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".webmanifest": "application/json", ".png": "image/png", ".mp3": "audio/mpeg", ".ogg": "audio/ogg" };
http.createServer((q, r) => {
  let p = decodeURIComponent(q.url.split("?")[0]); if (p === "/") p = "/index.html";
  const f = path.join(dir, p); if (!f.startsWith(path.resolve(dir)) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end("{}"); }
  const ext = path.extname(f), txt = /html|js|css|json|wasm|webmanifest/.test(ext);
  if (!cache.has(f)) { const b = fs.readFileSync(f); cache.set(f, txt ? zlib.brotliCompressSync(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } }) : b); }
  r.writeHead(200, { "content-type": T[ext] ?? "application/octet-stream", ...(txt ? { "content-encoding": "br" } : {}), "cache-control": ext === ".html" ? "no-cache" : "public,max-age=31536000" }); r.end(cache.get(f));
}).listen(Number(port), "127.0.0.1");
