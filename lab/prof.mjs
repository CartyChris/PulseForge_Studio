// where the time of one edit goes, by function (unminified build)
import { chromium } from "@playwright/test";
const b = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] }), p = await (await b.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" })).newPage();
await p.addInitScript(() => { localStorage.setItem("pf_level", "expert"); localStorage.setItem("pf_onboarded", "1"); });
await p.goto(process.argv[2]); await p.waitForFunction(() => window.__pulseforge?.useStudio.getState().projectLoaded); await p.waitForTimeout(2500);
await p.evaluate(() => { const pf = window.__pulseforge; pf.useStudio.getState().setProject(pf.PROJECT_TEMPLATES.find((t) => t.id === "hyperpop").create()); }); await p.keyboard.press("Shift"); await p.waitForTimeout(1500);
const s = await p.context().newCDPSession(p); await s.send("Profiler.enable"); await s.send("Profiler.setSamplingInterval", { interval: 200 });
for (const tab of ["mixer", "channel-rack", "playlist", "piano-roll"]) {
  await p.evaluate((t) => window.__pulseforge.useStudio.getState().setTab(t), tab); await p.waitForTimeout(900);
  await s.send("Profiler.start"); const n = 60;
  const sync = await p.evaluate(async (n) => { const st = window.__pulseforge.useStudio; let t = 0; for (let i = 0; i < n; i++) { await new Promise((r) => requestAnimationFrame(r)); const a = performance.now(); st.getState().update((q) => ({ ...q, mixer: { ...q.mixer, channels: q.mixer.channels.map((c, k) => (k === 1 ? { ...c, volumeDb: c.volumeDb + (i % 2 ? 0.5 : -0.5) } : c)) } })); t += performance.now() - a; } return t / n; }, n);
  const { profile } = await s.send("Profiler.stop");
  const dt = profile.timeDeltas, self = new Map(), parent = new Map(), by = new Map(profile.nodes.map((x) => [x.id, x])); for (const x of profile.nodes) for (const c of x.children ?? []) parent.set(c, x.id);
  const own = new Map(); profile.samples.forEach((id, i) => own.set(id, (own.get(id) ?? 0) + dt[i]));
  const total = new Map(); for (const [id, t] of own) { const seen = new Set(); for (let q = id; q; q = parent.get(q)) { const f = by.get(q).callFrame.functionName || "(anon)"; if (!seen.has(f)) { seen.add(f); total.set(f, (total.get(f) ?? 0) + t); } } const f = by.get(id).callFrame.functionName || "(anon)"; self.set(f, (self.get(f) ?? 0) + t); }
  const top = (m, k) => [...m].sort((a, b) => b[1] - a[1]).slice(0, k).map(([f, t]) => `${f} ${(t / 1000 / n).toFixed(2)}`).join(", ");
  console.log(`@@M ${tab}: update() itself ${sync.toFixed(2)} ms. SELF ${top(self, 22)}`); console.log(`@@M   TOTAL ${top(total, 60)}`);
}
await b.close();
