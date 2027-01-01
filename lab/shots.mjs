// pictures of every page. usage: shots.mjs url WxH[m] level song list|all
import { chromium } from "@playwright/test";
const [url, size, level, song, list = "all"] = process.argv.slice(2);
const phone = size.endsWith("m"); const [width, height] = size.replace("m", "").split("x").map(Number);
const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required", "--use-gl=angle", "--use-angle=swiftshader"] });
const c = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: phone ? 1.5 : 1, isMobile: phone, hasTouch: phone, serviceWorkers: "block" });
const p = await c.newPage(); p.on("pageerror", (e) => console.log("@@E " + e.message));
await p.addInitScript((lv) => { localStorage.setItem("pf_level", lv); localStorage.setItem("pf_onboarded", "1"); localStorage.setItem("pf_ai", "1"); }, level);
const shot = async (n) => { const b = await p.screenshot({ type: "jpeg", quality: 52 }); const s = b.toString("base64"); console.log(`@@P ${size}-${level}-${n} ${s.length}`); for (let i = 0; i < s.length; i += 30000) console.log("@@B " + s.slice(i, i + 30000)); };
await p.goto(url); await p.waitForFunction(() => window.__pulseforge?.useStudio.getState().projectLoaded); await p.waitForTimeout(1200);
await p.evaluate((id) => { const pf = window.__pulseforge; pf.useStudio.getState().setProject(pf.PROJECT_TEMPLATES.find((t) => t.id === id).create()); }, song);
await p.keyboard.press("Shift"); 
const tabs = list === "all" ? ["home", "producer", "channel-rack", "audio-editor", "piano-roll", "instrument", "live", "playlist", "recording", "mixer", "library", "connections"] : list.split(",").filter(Boolean);
const want = new Set(tabs);
for (const t of tabs.filter((x) => !x.startsWith("+"))) { await p.evaluate((x) => window.__pulseforge.useStudio.getState().setTab(x), t); await p.waitForTimeout(1100); await shot(t); }
const extra = (await import("./extra.mjs").catch(() => ({ default: [] }))).default;
for (const [n, go] of extra) { if (list !== "all" && !want.has("+" + n)) continue; try { await go(p, { phone }); await p.waitForTimeout(700); await shot(n); } catch (e) { console.log(`@@E ${n}: ${e.message.split("\n")[0]}`); } await p.keyboard.press("Escape"); await p.waitForTimeout(250); await p.keyboard.press("Escape"); await p.waitForTimeout(250); }
await browser.close();
