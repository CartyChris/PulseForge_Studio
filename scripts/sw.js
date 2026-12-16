/**
 * Service worker: the studio opens with no connection (a plane, a dead spot), like an installed app.
 * vite.config.ts fills in the two constants and writes this to dist/sw.js on every production build.
 *
 * Each build gets its own cache holding one complete, matching set of files, so a page never mixes
 * two versions. Online, opening the app still asks the network first, so updates arrive as before.
 */
const VERSION = "__VERSION__";
const FILES = __FILES__;
const APP = `pf-app-${VERSION}`;
const SAMPLES = "pf-samples"; // sampled instruments: kept the first time each one plays
const SLOW_MS = 3500;

self.addEventListener("install", (e) => {
  // "reload" skips the HTTP cache: a half-updated set is exactly what this must never store
  e.waitUntil(caches.open(APP).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith("pf-app-") && k !== APP) await caches.delete(k);
    await self.clients.claim();
  })());
});

const kept = async (path) => (await caches.open(APP)).match(path, { ignoreVary: true });

async function openApp(request) {
  const net = fetch(request);
  net.catch(() => {}); // handled below; this only stops a late failure from being reported as unhandled
  const slow = new Promise((r) => setTimeout(r, SLOW_MS, null));
  try {
    const res = await Promise.race([net, slow]);
    if (res && res.status < 500) return res;
  } catch { /* offline */ }
  return (await kept("/")) || net;
}

async function sample(request) {
  const cache = await caches.open(SAMPLES);
  const hit = await cache.match(request.url, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(request);
  if (res.status === 200) cache.put(request.url, res.clone()).catch(() => {}); // storage full: still plays
  return res;
}

self.addEventListener("fetch", (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") { e.respondWith(openApp(request)); return; }
  if (url.pathname.startsWith("/samples/")) { e.respondWith(sample(request)); return; }
  if (FILES.includes(url.pathname)) e.respondWith(kept(url.pathname).then((hit) => hit || fetch(request)));
});
