import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // This file lives in config/; keep the repository root as the project root so
  // include globs, global setup and coverage/report directories resolve as before.
  root: fileURLToPath(new URL("..", import.meta.url)),
  resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
  test: {
    allowOnly: process.env.SCOPESIGMA_FORBID_FOCUSED_TESTS === "1" ? false : undefined,
    environment: "node", fileParallelism: false, globalSetup: ["./tests/recovery/setup.ts"], include: ["tests/recovery/**/*.test.ts", "src/verification/database-recovery.test.ts"], testTimeout: 120_000,
  },
});
