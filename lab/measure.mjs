// speed of two builds on one machine, taking turns. usage: measure.mjs name=url name=url
import { chromium } from "@playwright/test";
const targets = process.argv.slice(2).map((a) => { const i = a.indexOf("="); return [a.slice(0, i), a.slice(i + 1)]; });
const med = (a) => { const s = [...a].filter((x) => x != null).sort((x, y) => x - y); return s.length ? Math.round(s[s.length >> 1] * 10) / 10 : null; };
const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required", "--enable-precise-memory-info"] });
const init = (lv) => { localStorage.setItem("pf_level", lv); localStorage.setItem("pf_onboarded", "1"); localStorage.setItem("pf_ai", "1"); window.__long = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push([e.startTime, e.duration]); }).observe({ type: "longtask", buffered: true }); };
async function load(url, phone) {
  const c = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: "block" } : { viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  const p = await c.newPage(); await p.addInitScript(init, "beginner"); const s = await c.newCDPSession(p); await s.send("Network.enable");
  let bytes = 0; s.on("Network.loadingFinished", (e) => { bytes += e.encodedDataLength; });
  if (phone) { await s.send("Emulation.setCPUThrottlingRate", { rate: 4 }); await s.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 }); }
  await p.goto(url, { waitUntil: "commit" });
  const ready = await p.waitForFunction(() => document.querySelector(".page .hero h1") && window.__pulseforge?.useStudio.getState().projectLoaded ? performance.now() : 0, undefined, { polling: 30, timeout: 90000 }).then((h) => h.jsonValue());
  const at = bytes; const fcp = await p.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime);
  const block = await p.evaluate((r) => window.__long.filter((x) => x[0] < r).reduce((a, x) => a + Math.max(0, x[1] - 50), 0), ready);
  await p.waitForTimeout(300); await c.close(); return { fcp, ready, block, kb: at / 1024 };
}
async function work(url, song, rate) {
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  const p = await c.newPage(); await p.addInitScript(init, "expert"); await p.goto(url); await p.waitForFunction(() => window.__pulseforge?.useStudio.getState().projectLoaded); await p.waitForTimeout(2500);
  await p.evaluate((id) => { const pf = window.__pulseforge; pf.useStudio.getState().setProject(pf.PROJECT_TEMPLATES.find((t) => t.id === id).create()); }, song);
  await p.keyboard.press("Shift");
  const s = await c.newCDPSession(p); await s.send("Emulation.setCPUThrottlingRate", { rate });
  const out = {};
  for (const [name, tab] of [["beat", "channel-rack"], ["melody", "piano-roll"], ["song", "playlist"], ["mix", "mixer"]]) {
    out[`open_${name}`] = await p.evaluate(async (t) => { const a = performance.now(); window.__pulseforge.useStudio.getState().setTab(t); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return performance.now() - a; }, tab);
    await p.waitForTimeout(600);
    // one undoable edit of the kind every drag makes, 24 times: how long until the screen shows it
    out[`edit_${name}`] = await p.evaluate(async () => { const st = window.__pulseforge.useStudio; const ts = []; for (let i = 0; i < 24; i++) { await new Promise((r) => requestAnimationFrame(r)); const a = performance.now(); st.getState().update((q) => ({ ...q, mixer: { ...q.mixer, channels: q.mixer.channels.map((c, k) => (k === 1 ? { ...c, volumeDb: c.volumeDb + (i % 2 ? 0.5 : -0.5) } : c)) } })); await new Promise((r) => { const ch = new MessageChannel(); ch.port1.onmessage = r; requestAnimationFrame(() => ch.port2.postMessage(0)); }); ts.push(performance.now() - a); } ts.sort((x, y) => x - y); return ts[12]; });
    out[`toast_${name}`] = await p.evaluate(async () => { const st = window.__pulseforge.useStudio; const ts = []; for (let i = 0; i < 10; i++) { await new Promise((r) => requestAnimationFrame(r)); const a = performance.now(); st.getState().setFlags({ cloudActive: i % 2 === 0 }); await new Promise((r) => { const ch = new MessageChannel(); ch.port1.onmessage = r; requestAnimationFrame(() => ch.port2.postMessage(0)); }); ts.push(performance.now() - a); } st.getState().setFlags({ cloudActive: false }); ts.sort((x, y) => x - y); return ts[5]; });
  }
  await p.evaluate(async () => { const pf = window.__pulseforge; pf.useStudio.getState().setPlayMode("song"); pf.useStudio.getState().setTab("playlist"); await pf.engine.play(); });
  await p.waitForTimeout(2500);
  for (const [name, tab] of [["song", "playlist"], ["mix", "mixer"], ["melody", "piano-roll"]]) {
    await p.evaluate((t) => window.__pulseforge.useStudio.getState().setTab(t), tab); await p.waitForTimeout(700);
    const a = await p.evaluate(async () => { window.__long = []; const t0 = performance.now(); let n = 0, worst = 0, last = t0; while (last - t0 < 4000) { const t = await new Promise((r) => requestAnimationFrame(r)); const nw = performance.now(); worst = Math.max(worst, nw - last); last = nw; n++; } return { fps: n / ((last - t0) / 1000), worst, long: window.__long.reduce((a, x) => a + x[1], 0) }; });
    out[`play_${name}_fps`] = a.fps; out[`play_${name}_worst`] = a.worst; out[`play_${name}_long`] = a.long;
  }
  out.heapMB = await p.evaluate(() => performance.memory.usedJSHeapSize / 1e6);
  await c.close(); return out;
}
const all = {}; const put = (t, k, v) => { ((all[k] ??= {})[t] ??= []).push(v); };
for (let i = 0; i < 5; i++) for (const [n, u] of i % 2 ? [...targets].reverse() : targets) { for (const [k, v] of Object.entries(await load(u, true))) put(n, `phone_${k}`, v); for (const [k, v] of Object.entries(await load(u, false))) put(n, `desk_${k}`, v); }
for (let i = 0; i < 3; i++) for (const [n, u] of i % 2 ? [...targets].reverse() : targets) for (const [k, v] of Object.entries(await work(u, "hyperpop", 4))) put(n, k, v);
for (const [k, v] of Object.entries(all)) console.log(`@@M ${k.padEnd(20)} ${targets.map(([n]) => `${n}=${med(v[n])}`).join("  ")}`);
await browser.close();
