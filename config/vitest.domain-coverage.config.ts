import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Coverage evidence for the pure domain modules (N6). Not part of `pnpm test` or the gate;
// pure domain tests need no database, so the official DB global setup is not used here.
export default defineConfig({
  // This file lives in config/; keep the repository root as the project root so
  // include globs, global setup and coverage/report directories resolve as before.
  root: fileURLToPath(new URL("..", import.meta.url)),
  resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
  test: {
    environment: "node",
    // v8 instrumentation slows the 4,999-row refresh-plan test past the 5 s default on a busy host.
    testTimeout: 30_000,
    include: ["src/domain/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/domain/**/*.ts"],
      exclude: ["**/*.test.ts"],
      reporter: ["text", "json-summary"],
      reportsDirectory: "coverage/domain",
    },
  },
});
