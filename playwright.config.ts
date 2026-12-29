import { defineConfig, devices } from "@playwright/test";

/** `npm run test:engines`: one spec that touches everything, in the browsers the other specs don't run in */
const ENGINES = !!process.env.PF_ENGINES;
const desktop = { viewport: { width: 1440, height: 900 } };
const studio = {
  command: "node scripts/start.mjs --port 7802 --api-port 7803 --no-open",
  url: "http://127.0.0.1:7802/api/health",
  reuseExistingServer: false,
  timeout: 60_000,
};

export default defineConfig({
  testDir: "e2e",
  timeout: 180_000,
  retries: 0,
  fullyParallel: !!process.env.CI, // lets --shard split long files; each shard still runs one test at a time
  workers: process.env.CI ? 1 : undefined,
  ...(ENGINES ? {
    testMatch: "engines.spec.ts",
    use: { baseURL: "https://127.0.0.1:7804", ignoreHTTPSErrors: true },
    projects: [
      { name: "webkit", use: { ...desktop, browserName: "webkit" } },
      { name: "iphone", use: devices["iPhone 14"] },
      { name: "firefox", use: { ...desktop, browserName: "firefox" } },
    ],
    webServer: [studio, { command: "node e2e/https.mjs 7804 7802", port: 7804, reuseExistingServer: false }],
  } : {
    testIgnore: "engines.spec.ts",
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
    webServer: studio,
  }),
});
