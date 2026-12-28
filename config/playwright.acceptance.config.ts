import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import { evidenceDirectory, viewport } from "../tests/e2e/v0-acceptance/settings";

// This file lives in config/; testDir and globalSetup stay anchored at the repository root.
const root = fileURLToPath(new URL("..", import.meta.url));

/** Acceptance is available only through this explicitly selected config. */
export default defineConfig({
  testDir: path.join(root, "tests/e2e"),
  globalSetup: path.join(root, "tests/e2e/v0-acceptance/global-setup.ts"),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  outputDir: `${evidenceDirectory}/test-results`,
  use: {
    browserName: "chromium",
    baseURL: "http://127.0.0.1:3102",
    viewport,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium-v0-acceptance", testMatch: "**/v0-acceptance/acceptance.spec.ts" }],
});
