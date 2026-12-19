/**
 * Flash meter for the visualizer: steps every scene by hand through 8 synthetic beats and reads the pixels back.
 * Fails on invalid (NaN/Inf) pixels in the feedback buffer, on frames that jump to white, and on a lost picture
 * when the resolution changes. Run: node e2e/viz-meter.mjs [--shots dir]   (needs `vite build` first)
 */
import { chromium } from "playwright";
import { preview } from "vite";

const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : "";
const server = await preview({ preview: { port: 7931, strictPort: true, host: "127.0.0.1" }, logLevel: "error" });
const browser = await chromium.launch({ args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.addInitScript(() => { window.__noRaf = false; const raf = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (f) => (window.__noRaf ? setTimeout(() => {}, 1e9) : raf(f)); });
await page.goto("http://127.0.0.1:7931/", { waitUntil: "networkidle" });
await page.evaluate(() => { const b = [...document.querySelectorAll("button, [role=tab], a")].find((x) => /^visualizer$/i.test((x.getAttribute("aria-label") || x.textContent || "").trim())); b?.click(); });
await page.waitForSelector(".viz-canvas");
await page.waitForTimeout(600);
const gpu = await page.evaluate(() => {
  window.__noRaf = true;
  const h = [...window.__pfViz].find((x) => x.canvas.classList.contains("viz-canvas"));
  window.__h = h; h.renderer.settings = { ...h.renderer.settings, quality: 1, grain: 0 };
  window.__base = { ...h.step() };
  const d = h.renderer.gl.getExtension("WEBGL_debug_renderer_info");
  return d ? h.renderer.gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : "?";
});
console.log("GPU:", gpu);
await page.evaluate(() => {
  let t = 10;
  window.__frame = (i, playing) => {
    const beat = (i / 60) * 2, ph = beat % 1, n = Math.floor(beat);
    t += 1 / 60;
    const kick = playing ? Math.exp(-ph * 5) : 0, snare = playing && n % 2 ? Math.exp(-ph * 5) : 0, hat = playing ? Math.exp(-((beat * 4) % 1) * 4) : 0;
    const spectrum = new Float32Array(128).map((_, k) => (playing ? Math.max(0, Math.min(1, (0.9 - k / 190) * (0.55 + 0.45 * Math.sin(k * 0.7 + i * 0.13)) + kick * (k < 24 ? 0.3 : 0))) : 0));
    const wave = new Float32Array(1024).map((_, k) => (playing ? 0.7 * Math.sin(k * 0.05 + i * 0.1) * (0.6 + 0.4 * kick) : 0));
    const b = window.__base;
    return { ...b, time: t, dt: 1 / 60, playing, beats: beat, beatPhase: ph, barPhase: (beat / 4) % 1, kick, snare, hat, cymbal: 0, bass: kick * 0.8, chords: playing ? 0.5 : 0, lead: playing ? 0.4 : 0, rms: playing ? 0.8 : 0, peak: playing ? 0.95 : 0, energy: playing ? 0.8 : 0,
      bands: playing ? { sub: 0.9, bass: 0.8, lowMid: 0.6, mid: 0.6, highMid: 0.5, air: 0.5 } : { sub: 0, bass: 0, lowMid: 0, mid: 0, highMid: 0, air: 0 },
      spectrum, peaks: spectrum, waveL: wave, waveR: wave.map((v, k) => v * Math.cos(k * 0.01)), orbs: b.orbs.map((o, k) => ({ ...o, level: playing ? (k % 2 ? snare : kick) : 0 })), stepPos: playing ? (beat * 4) % Math.max(1, b.grid.steps) : -100 };
  };
  window.__read = () => {
    const r = window.__h.renderer, gl = r.gl, w = r.canvas.width, h = r.canvas.height;
    const px = new Uint8Array(w * h * 4); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    let sum = 0, white = 0, n = 0;
    for (let i = 0; i < px.length; i += 4 * 7) { const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; sum += l; if (l > 240) white++; n++; }
    const t = r.targets[r.ping ? 0 : 1], f = new Float32Array(t.w * t.h * 4); let bad = 0, max = 0;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb); gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.FLOAT, f); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    for (let i = 0; i < f.length; i++) { const v = f[i]; if (!Number.isFinite(v) || v < 0) bad++; else if (v > max) max = v; }
    return { lum: sum / n / 255, white: white / n, bad, max };
  };
});
const ids = ["flow", "halo", "nebula", "skyline", "orbs", "matrix", "warp", "galaxy", "kaleido", "phosphor", "monolith", "cavern", "planet"];
let failed = 0;
for (const id of ids) {
  const r = await page.evaluate((id) => {
    const R = window.__h.renderer; R.setScene(id);
    const s = { bad: 0, jump: 0, maxLum: 0, white: 0, peak: 0, resize: 0 }; let last = null;
    for (let i = 0; i < 240; i++) {
      R.render(window.__frame(i, i >= 60));
      if (i < 3 || i % 2) continue;
      const m = window.__read();
      s.bad = Math.max(s.bad, m.bad); s.white = Math.max(s.white, m.white); s.maxLum = Math.max(s.maxLum, m.lum); s.peak = Math.max(s.peak, m.max);
      if (last !== null && i > 8) s.jump = Math.max(s.jump, Math.abs(m.lum - last)); last = m.lum;
    }
    // what adaptive quality does while playing
    for (let i = 240; i < 254; i++) R.render(window.__frame(i, true)); last = window.__read().lum;
    R.settings = { ...R.settings, quality: 0.8 }; R.render(window.__frame(254, true)); s.resize = Math.abs(window.__read().lum - last);
    R.settings = { ...R.settings, quality: 1 }; R.render(window.__frame(255, true));
    return s;
  }, id);
  const why = [r.bad && "invalid pixels", r.white > 0.12 && "white", r.jump > 0.12 && "flash", r.resize > 0.06 && "resize jump"].filter(Boolean);
  if (why.length) failed++;
  console.log(id.padEnd(9), `bad ${String(r.bad).padStart(7)}  white ${(r.white * 100).toFixed(1).padStart(5)}%  lum ${r.maxLum.toFixed(3)}  jump ${r.jump.toFixed(3)}  resize ${r.resize.toFixed(3)}  hdr ${r.peak.toFixed(1)}`, why.length ? `← ${why.join(", ")}` : "ok");
  if (shots) for (const playing of [true, false]) {
    const url = await page.evaluate(({ id, playing }) => { const R = window.__h.renderer; R.setScene(id === "flow" ? "halo" : "flow"); R.render(window.__frame(0, playing)); R.setScene(id); for (let i = 0; i < 97; i++) R.render(window.__frame(i, playing)); return R.canvas.toDataURL("image/jpeg", 0.85); }, { id, playing });
    const { writeFileSync } = await import("node:fs"); writeFileSync(`${shots}/${id}-${playing ? "play" : "idle"}.jpg`, Buffer.from(url.split(",")[1], "base64"));
  }
}
if (errors.length) { console.log("page errors:", errors); failed++; }
await browser.close(); await server.close?.(); server.httpServer?.close();
process.exit(failed ? 1 : 0);
