import { defineConfig, devices } from "@playwright/test";

// Starts both parts with the fake provider, so end-to-end tests are free and give the same result every run.
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:5310",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "pnpm --filter @study-tree/api start",
      url: "http://127.0.0.1:4310/api/health",
      env: { PROVIDER: "fake", API_PORT: "4310", DATA_DIR: "memory", FAKE_DELAY_MS: "20" },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm --filter @study-tree/web dev",
      url: "http://127.0.0.1:5310",
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
