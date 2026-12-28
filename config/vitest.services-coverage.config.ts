import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Coverage evidence for route handlers and application services. Not part of `pnpm test` or
// the gate and has no threshold. It runs the tests that can reach route/application code with the
// official database global setup (narrowed include below), so it needs `TEST_DATABASE_URL` (the quality container).
export default defineConfig({
  // This file lives in config/; keep the repository root as the project root so
  // include globs, global setup and coverage/report directories resolve as before.
  root: fileURLToPath(new URL("..", import.meta.url)),
  resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
  test: {
    environment: "node",
    fileParallelism: false,
    maxConcurrency: 3,
    // v8 instrumentation slows database and subprocess tests on a busy host.
    testTimeout: 120_000,
    hookTimeout: 120_000,
    globalSetup: ["./tests/vitest-global-setup.ts"],
    // A selected subset: everything under src/app and src/application, plus the other test
    // files that import `@/application/` or `@/app/api/` directly. Tests reaching application
    // code only indirectly (e.g. src/config/cli-actor.test.ts via project-command-schemas) and
    // code run in child processes (CLIs, recovery worker) are not counted, so the numbers are
    // a lower bound. Re-check with grep when adding tests elsewhere.
    include: [
      "src/app/**/*.test.ts",
      "src/application/**/*.test.ts",
      "src/db/client.test.ts",
      "src/domain/delta/customer-report.test.ts",
      "src/domain/project-transfer/analyze.fuzz.test.ts",
      "src/domain/project-transfer/json-budget.test.ts",
      "src/features/editing/decimal-drafts.test.ts",
      "src/features/projects/refresh-presentation.test.ts",
      "src/proxy.test.ts",
    ],
    coverage: {
      provider: "v8",
      include: ["src/app/api/**/*.ts", "src/application/**/*.ts"],
      exclude: ["**/*.test.ts"],
      reporter: [["text", { maxCols: 200 }], "text-summary", "json-summary"],
      reportsDirectory: "coverage/services",
      // Evidence run: still print the numbers if an unrelated test fails.
      reportOnFailure: true,
    },
  },
});
