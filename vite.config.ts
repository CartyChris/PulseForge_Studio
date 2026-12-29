import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/** Writes dist/sw.js: scripts/sw.js plus the exact list of files this build needs to open offline. */
function offlineApp(): Plugin {
  let dir = "", base = "/";
  return {
    name: "pulseforge-offline",
    apply: "build",
    configResolved(c) { dir = path.resolve(c.root, c.build.outDir); base = c.base; },
    closeBundle() {
      if (base !== "/" || !existsSync(dir)) return; // the Claude artifact build: no service workers there
      const files = (readdirSync(dir, { recursive: true }) as string[]).map((f) => f.split(path.sep).join("/"))
        .filter((f) => /\.[a-z0-9]+$/i.test(f) && !f.startsWith("samples/") && f !== "sw.js").sort();
      const hash = createHash("sha256");
      for (const f of files) hash.update(f).update(readFileSync(path.join(dir, f)));
      const sw = readFileSync("scripts/sw.js", "utf8");
      hash.update(sw);
      writeFileSync(path.join(dir, "sw.js"), sw
        .replace("__VERSION__", hash.digest("hex").slice(0, 12))
        .replace("__FILES__", JSON.stringify(files.map((f) => (f === "index.html" ? "/" : `/${f}`)))));
    },
  };
}

export default defineConfig({
  plugins: [react(), offlineApp()],
  server: {
    port: 7800,
    proxy: {
      "/api": { target: "http://127.0.0.1:7801", changeOrigin: false },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      output: {
        // libraries change far less often than the app: separate chunks stay cached across updates
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "vendor-react";
          if (/node_modules\/(tone|standardized-audio-context|automation-events)\//.test(id)) return "vendor-audio";
          return "vendor";
        },
      },
    },
  },
});
