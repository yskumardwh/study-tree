import { defineConfig, devices } from "@playwright/test";

// Starts both parts with the fake provider, so end-to-end tests are free and give the same result every run.
// Own ports (4311/5311), so the tests never touch a `pnpm dev` that may be running with real Claude.
// PROVIDER=fake here wins over .env: Node's --env-file never overrides variables that are already set.
const API_PORT = "4311";
const WEB_PORT = "5311";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
  webServer: [
    {
      command: "pnpm --filter @study-tree/api start",
      url: `http://127.0.0.1:${API_PORT}/api/health`,
      env: { PROVIDER: "fake", EMBEDDER: "fake", API_PORT, DATA_DIR: "memory", BACKUP_DIR: "off", FAKE_DELAY_MS: "20" },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm --filter @study-tree/web dev",
      url: `http://127.0.0.1:${WEB_PORT}`,
      env: { API_PORT, WEB_PORT },
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
