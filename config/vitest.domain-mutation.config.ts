import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Test runner for Stryker mutation testing of the pure domain modules (`pnpm test:mutation`).
// Not part of `pnpm test`, `pnpm verify` or the gate; pure domain tests need no database,
// so the official DB global setup is not used here.
export default defineConfig({
  // This file lives in config/; keep the repository root as the project root so
  // include globs, global setup and coverage/report directories resolve as before.
  root: fileURLToPath(new URL("..", import.meta.url)),
  resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
  test: {
    environment: "node",
    // Instrumented mutant runs slow the large refresh-plan tests on a busy host.
    testTimeout: 30_000,
    include: ["src/domain/**/*.test.ts"],
  },
});
