import { defineConfig } from "@playwright/test";
process.env.PF_SONGS = "all"; // TEMP

export default defineConfig({
  testDir: "e2e", testMatch: "songs*.spec.ts",
  timeout: 180_000,
  retries: 0,
  fullyParallel: !!process.env.CI, // lets --shard split long files; each shard still runs one test at a time
  workers: process.env.CI ? 1 : undefined,
  use: {
    baseURL: "http://127.0.0.1:7802",
    permissions: ["microphone"],
    launchOptions: {
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        "--autoplay-policy=no-user-gesture-required",
      ],
    },
  },
  webServer: {
    command: "node scripts/start.mjs --port 7802 --api-port 7803 --no-open",
    url: "http://127.0.0.1:7802/api/health",
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
