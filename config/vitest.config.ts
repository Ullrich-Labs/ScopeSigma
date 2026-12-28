import { readdirSync } from "node:fs";
import { pureUnitWorkers } from "../scripts/dev/gate-resources.mjs";
import { plannedGateConcurrency } from "../src/verification/adaptive-gate";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";

import UnitTestSequencer from "./unit-test-sequencer";
import { defineConfig } from "vitest/config";
import { gateConcurrency } from "../src/verification/gate-concurrency";
import { unitTestGroup } from "../src/verification/unit-test-groups";
import { platformFileSkips, reportPlatformSkip } from "./test-platform-selection";
import groups from "./unit-test-groups.json" with { type: "json" };

// Use includes for every partition: a project-level exclude would override the
// fast gate's CLI --exclude list when Vitest merges the inherited configuration.
export const serialFiles = readdirSync(new URL("../src", import.meta.url), { recursive: true })
  .filter((file): file is string => typeof file === "string" && file.endsWith(".test.ts"))
  .map(file => `src/${file}`).filter(file => unitTestGroup(file, groups) === "serial");

const platformSkips = platformFileSkips();
const unavailableFiles = new Set(platformSkips.map(skip => skip.file));
const platformInclude = (files: readonly string[]) => files.filter(file => !unavailableFiles.has(file));

const gatePlan = plannedGateConcurrency();
const minimumGate = process.env.GATE_LOWEST_WORKERS === "1" || process.env.GATE_MEASURE_WORKERS === "1";
const pureWorkers = minimumGate ? 1 : pureUnitWorkers(gatePlan?.serialUnitGroups);

export default defineConfig({
  plugins: [{
    name: "unit-platform-selection",
    configureVitest({ vitest, project }) {
      // The grouped runner already records this plan once in its combined evidence.
      if (project !== vitest.projects[0] || process.env.SCOPESIGMA_GROUPED_UNIT_CHILD === "1") return;
      const activeProjects = new Set(vitest.projects.map(current => current.name));
      for (const record of platformSkips) {
        if (activeProjects.has(unitTestGroup(record.file, groups))) reportPlatformSkip(record);
      }
    },
  }],
  // This file lives in config/; keep the repository root as the project root so
  // include globs, global setup and coverage/report directories resolve as before.
  root: fileURLToPath(new URL("..", import.meta.url)),
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("../src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    allowOnly: process.env.SCOPESIGMA_FORBID_FOCUSED_TESTS === "1" ? false : undefined,
    env: { SCOPESIGMA_SIGN_IN: "unprotected-local" },
    pool: "forks",
    isolate: true,
    maxWorkers: pureWorkers,
    // Gate runs record slow cases and use the wrapper deadline for hangs.
    // Keep a standalone timeout for test invocations outside the gate.
    testTimeout: process.env.SCOPESIGMA_CHECK_UNIT_TIMINGS === "1" ? 0 : 30_000,
    // Cap for files opting into concurrent tests (restore-drill subprocess cases).
    maxConcurrency: 3,
    sequence: { sequencer: UnitTestSequencer },
    projects: [
      {
        extends: true,
        test: {
          name: "pure",
          pool: "forks", isolate: true, maxWorkers: pureWorkers,
          fileParallelism: true,
          include: platformInclude(groups.parallel),
          globalSetup: [],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: "db-isolated",
          pool: "forks", isolate: true, maxWorkers: (gatePlan ?? gateConcurrency(availableParallelism())).dbIsolatedWorkers,
          fileParallelism: true,
          include: platformInclude(groups.dbIsolated),
          globalSetup: ["./tests/vitest-db-global-setup.ts"],
          setupFiles: ["./tests/vitest-db-setup.ts"],
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: "serial",
          pool: "forks", isolate: true, maxWorkers: 1,
          fileParallelism: false,
          include: platformInclude(serialFiles),
          globalSetup: ["./tests/vitest-global-setup.ts"],
          // Keep direct runs on a shared fallback cluster ordered.
          sequence: { groupOrder: 2 },
        },
      },
      {
        extends: true,
        test: {
          name: "serial-release-update",
          pool: "forks", isolate: true, maxWorkers: 1,
          fileParallelism: false,
          include: platformInclude(groups.serialGroups["release-update"].files),
          globalSetup: ["./tests/vitest-serial-global-setup.ts"],
          setupFiles: ["./tests/vitest-serial-setup.ts"],
          sequence: { groupOrder: 3 },
        },
      },
      {
        extends: true,
        test: {
          name: "serial-release-cutover",
          pool: "forks", isolate: true, maxWorkers: 1,
          fileParallelism: false,
          include: platformInclude(groups.serialGroups["release-cutover"].files),
          globalSetup: ["./tests/vitest-serial-global-setup.ts"],
          setupFiles: ["./tests/vitest-serial-setup.ts"],
          sequence: { groupOrder: 4 },
        },
      },
      {
        extends: true,
        test: {
          name: "serial-deploy-scripts",
          pool: "forks", isolate: true, maxWorkers: 1,
          fileParallelism: false,
          include: platformInclude(groups.serialGroups["deploy-scripts"].files),
          globalSetup: ["./tests/vitest-serial-global-setup.ts"],
          setupFiles: ["./tests/vitest-serial-setup.ts"],
          sequence: { groupOrder: 5 },
        },
      },
      {
        extends: true,
        test: {
          name: "serial-deploy-entra",
          pool: "forks", isolate: true, maxWorkers: 1,
          fileParallelism: false,
          include: platformInclude(groups.serialGroups["deploy-entra"].files),
          globalSetup: ["./tests/vitest-serial-global-setup.ts"],
          setupFiles: ["./tests/vitest-serial-setup.ts"],
          sequence: { groupOrder: 6 },
        },
      },
      {
        extends: true,
        test: {
          name: "serial-deploy-cutover",
          pool: "forks", isolate: true, maxWorkers: 1,
          fileParallelism: false,
          include: platformInclude(groups.serialGroups["deploy-cutover"].files),
          globalSetup: ["./tests/vitest-serial-global-setup.ts"],
          setupFiles: ["./tests/vitest-serial-setup.ts"],
          sequence: { groupOrder: 7 },
        },
      },
      {
        extends: true,
        test: {
          name: "serial-restore-drill",
          pool: "forks", isolate: true, maxWorkers: 1,
          fileParallelism: false,
          include: platformInclude(groups.serialGroups["restore-drill"].files),
          globalSetup: ["./tests/vitest-serial-global-setup.ts"],
          setupFiles: ["./tests/vitest-serial-setup.ts"],
          sequence: { groupOrder: 8 },
        },
      },
      {
        extends: true,
        test: {
          name: "serial-task-cleanup",
          pool: "forks", isolate: true, maxWorkers: 1,
          fileParallelism: false,
          include: platformInclude(groups.serialGroups["task-cleanup"].files),
          globalSetup: ["./tests/vitest-serial-global-setup.ts"],
          setupFiles: ["./tests/vitest-serial-setup.ts"],
          sequence: { groupOrder: 9 },
        },
      },
      {
        extends: true,
        test: {
          name: "serial-integrity-audit",
          pool: "forks", isolate: true, maxWorkers: 1,
          fileParallelism: false,
          include: platformInclude(groups.serialGroups["integrity-audit"].files),
          globalSetup: ["./tests/vitest-serial-global-setup.ts"],
          setupFiles: ["./tests/vitest-serial-setup.ts"],
          sequence: { groupOrder: 10 },
        },
      },
      {
        extends: true,
        test: {
          name: "serial-write-protocol",
          pool: "forks", isolate: true, maxWorkers: 1,
          fileParallelism: false,
          include: platformInclude(groups.serialGroups["write-protocol"].files),
          globalSetup: ["./tests/vitest-serial-global-setup.ts"],
          setupFiles: ["./tests/vitest-serial-setup.ts"],
          sequence: { groupOrder: 11 },
        },
      },
      {
        extends: true,
        test: {
          name: "serial-integrity-audit-guards",
          pool: "forks", isolate: true, maxWorkers: 1,
          fileParallelism: false,
          include: platformInclude(groups.serialGroups["integrity-audit-guards"].files),
          globalSetup: ["./tests/vitest-serial-global-setup.ts"],
          setupFiles: ["./tests/vitest-serial-setup.ts"],
          sequence: { groupOrder: 12 },
        },
      },
      {
        extends: true,
        test: {
          name: "serial-gate-wrapper",
          pool: "forks", isolate: true, maxWorkers: 1,
          fileParallelism: false,
          include: platformInclude(groups.serialGroups["gate-wrapper"].files),
          globalSetup: ["./tests/vitest-serial-global-setup.ts"],
          setupFiles: ["./tests/vitest-serial-setup.ts"],
          sequence: { groupOrder: 13 },
        },
      },
      {
        extends: true,
        test: {
          name: "serial-gate-operations",
          pool: "forks", isolate: true, maxWorkers: 1,
          fileParallelism: false,
          include: platformInclude(groups.serialGroups["gate-operations"].files),
          globalSetup: ["./tests/vitest-serial-global-setup.ts"],
          setupFiles: ["./tests/vitest-serial-setup.ts"],
          sequence: { groupOrder: 14 },
        },
      },
    ],
    coverage: {
      reporter: ["text", "html"],
    },
  },
});
