// the first frames of a slow start, as pictures
import { chromium } from "@playwright/test";
const url = process.argv[2], browser = await chromium.launch();
for (const [n, v, m] of [["phone", { width: 390, height: 844 }, true], ["desk", { width: 1440, height: 900 }, false]]) {
  const c = await browser.newContext({ viewport: v, isMobile: m, serviceWorkers: "block" }), p = await c.newPage(), s = await c.newCDPSession(p);
  await s.send("Network.enable"); await s.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 8e4, uploadThroughput: 1e5 });
  await p.route("**/*.js", (r) => r.abort());
  await p.goto(url, { waitUntil: "commit" }); await p.waitForTimeout(1800);
  const b = (await p.screenshot({ type: "jpeg", quality: 60 })).toString("base64"); console.log(`@@P boot-${n} ${b.length}`); for (let i = 0; i < b.length; i += 30000) console.log("@@B " + b.slice(i, i + 30000));
  await c.close();
}
await browser.close();
