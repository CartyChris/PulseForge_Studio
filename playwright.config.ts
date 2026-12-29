import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  timeout: 180_000,
  retries: 0,
  fullyParallel: !!process.env.CI, // lets --shard split long files; each shard still runs one test at a time
  workers: process.env.CI ? 1 : undefined,
  use: { baseURL: "http://127.0.0.1:7802" },
  projects: [
    {
      name: "chromium",
      testIgnore: "engines.spec.ts",
      use: {
        permissions: ["microphone"],
        launchOptions: {
          args: [
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
            "--autoplay-policy=no-user-gesture-required",
          ],
        },
      },
    },
    // the other browsers: one spec that touches everything (npx playwright install webkit firefox first)
    { name: "webkit", testMatch: "engines.spec.ts", use: { browserName: "webkit", viewport: { width: 1440, height: 900 } } },
    { name: "iphone", testMatch: "engines.spec.ts", use: devices["iPhone 14"] },
    { name: "firefox", testMatch: "engines.spec.ts", use: { browserName: "firefox", viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: "node scripts/start.mjs --port 7802 --api-port 7803 --no-open",
    url: "http://127.0.0.1:7802/api/health",
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
