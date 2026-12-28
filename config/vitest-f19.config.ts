import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { plannedGateConcurrency } from "../src/verification/adaptive-gate";
import { loadPerformanceLaneConfig } from "../src/verification/performance-lane";

const performanceLane = loadPerformanceLaneConfig();

export default defineConfig({
  root: fileURLToPath(new URL("..", import.meta.url)),
  resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
  test: {
    name: "f19-concurrent",
    environment: "node",
    testTimeout: process.env.SCOPESIGMA_CHECK_UNIT_TIMINGS === "1" ? 0 : undefined,
    allowOnly: process.env.SCOPESIGMA_FORBID_FOCUSED_TESTS === "1" ? false : undefined,
    include: performanceLane.files,
    pool: "forks",
    isolate: true,
    fileParallelism: true,
    maxWorkers: Math.min(plannedGateConcurrency()?.dbIsolatedWorkers ?? Infinity, performanceLane.files.length),
    // Prepare the schema and roles once. Each fork receives a different clone
    // before importing the test file. Global teardown removes all the clones.
    globalSetup: ["./tests/vitest-db-global-setup.ts"],
    setupFiles: ["./tests/vitest-db-setup.ts"],
  },
});
