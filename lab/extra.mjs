const ev = (n, d) => (p) => p.evaluate(([a, b]) => window.dispatchEvent(new CustomEvent(a, { detail: b })), [n, d]);
export default [
  ["settings", ev("pf-settings", "appearance")],
  ["palette", async (p) => { await p.evaluate(() => window.__pulseforge.useStudio.getState().setFlags({ paletteOpen: true })); await p.waitForTimeout(500); await p.keyboard.type("bass"); }],
  ["touch", async (p) => { await p.evaluate(() => window.__pulseforge.useStudio.getState().setTab("channel-rack")); await p.waitForTimeout(900); await p.getByRole("button", { name: "Touch FX" }).click(); await p.waitForTimeout(900); await p.getByRole("radio", { name: "Repeat" }).click(); const b = await p.locator(".tfx-pad").boundingBox(); await p.mouse.move(b.x + b.width * .62, b.y + b.height * .4); await p.mouse.down(); }],
  ["blueprint", async (p) => { await p.evaluate(() => window.__pulseforge.useStudio.getState().setTab("playlist")); await p.waitForTimeout(900); await p.getByRole("button", { name: "Song blueprint" }).click(); }],
];
