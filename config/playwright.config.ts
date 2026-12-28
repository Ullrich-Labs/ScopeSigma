import { plannedGateConcurrency } from "../src/verification/adaptive-gate";
import { availableParallelism } from "node:os";
import { changeBrowserWorkers, gateConcurrency } from "../src/verification/gate-concurrency";
import { browserServerSelection, isolatedBrowserGroups } from "../src/verification/browser-isolation";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Project } from "@playwright/test";

// This file lives in config/. Playwright resolves testDir, globalSetup and outputDir
// against the config directory, so anchor them at the repository root (unchanged locations).
const root = fileURLToPath(new URL("..", import.meta.url));

const availableCpus = availableParallelism();
const workerOverride = process.env.SCOPESIGMA_E2E_WORKERS;
const gatePlan = plannedGateConcurrency();
const standardWorkers = gateConcurrency(availableCpus, { playwrightWorkers: workerOverride }).playwright;

export function formatWorkerBudget(resolvedWorkers: number, configuredWorkers = standardWorkers): string {
  const configuredSource = gatePlan ? "gate resource budget" : workerOverride === undefined ? "automatic" : "SCOPESIGMA_E2E_WORKERS";
  const source = resolvedWorkers === configuredWorkers.global ? configuredSource : "--workers";
  return `[playwright] CPUs=${availableCpus} workers=${resolvedWorkers} chromium=${configuredWorkers.chromium} source=${source}`;
}

// These files account for the longest observed tests on the shared Chromium
// server. Keep each workflow intact and let fullyParallel dispatch each case.
const longWorkflowSpecs = [
  "**/accessibility-recheck.spec.ts",
  "**/axe-editors.spec.ts",
  "**/axe-reports.spec.ts",
  "**/axe-smoke.spec.ts",
  "**/editing.spec.ts",
  "**/m6-user-guide.spec.ts",
];

export function createPlaywrightConfig(prioritizeBrowserWorkflows = false) {
  const groups = process.env.E2E_GROUPS;
  const selection = browserServerSelection(groups);
  const { playwright: fullWorkers } = gatePlan ?? gateConcurrency(availableCpus, {
    playwrightWorkers: workerOverride,
    prioritizeBrowserWorkflows,
  });
  const prioritized = groups === undefined && prioritizeBrowserWorkflows && fullWorkers.global >= 7;
  const changeWorkers = groups === undefined ? undefined : changeBrowserWorkers(availableCpus, workerOverride);
  const workerCounts = gatePlan?.playwright ?? (changeWorkers === undefined ? fullWorkers : { global: changeWorkers, chromium: changeWorkers });
  // One first-start workflow on its own unseeded database and server.
  // Retrying would reuse a populated database and conceal the precondition.
  const freshServer: Project = {
    name: "chromium-fresh-server",
    testMatch: "**/fresh-server-calculators.spec.ts",
    retries: 0,
    workers: 1,
    use: { browserName: "chromium", baseURL: "http://127.0.0.1:3102" },
  };
  const isolatedProjects: Project[] = selection.isolated.map(group => ({
    name: `chromium-${group.name}`,
    workers: group.workers,
    testMatch: group.specs.map(spec => `**/${spec}`),
    ...(group.name === "entra-auth" ? { fullyParallel: false } : {}),
    use: { browserName: "chromium", baseURL: `http://127.0.0.1:${group.port}` },
  }));
  const sharedServerIgnores = [
    "**/v0-acceptance/**",
    "**/fresh-server-calculators.spec.ts",
    ...isolatedBrowserGroups.flatMap(group => group.specs.map(spec => `**/${spec}`)),
  ];
  // Both shared-server projects may write only test-owned fixtures
  // (DEMO-EDIT-*, DEMO-LEGACY-GUARD, hidden TOUR-* practice projects).
  // Directory checks in baseline-delta.spec.ts exclude exactly that set.
  const chromium: Project = {
    name: "chromium",
    workers: workerCounts.chromium,
    testIgnore: prioritized ? [...sharedServerIgnores, ...longWorkflowSpecs] : sharedServerIgnores,
    use: { browserName: "chromium" },
  };
  const longWorkflows: Project = {
    name: "chromium-long-workflows",
    // Leave a slot available for isolated projects while the long cases start.
    workers: workerCounts.global - 1,
    testMatch: longWorkflowSpecs,
    testIgnore: sharedServerIgnores,
    use: chromium.use,
  };

  return defineConfig({
    testDir: path.join(root, "tests/e2e"),
    globalSetup: path.join(root, "tests/e2e/global-setup.ts"),
    fullyParallel: true,
    // Global setup keeps browser/server priority below the concurrent unit lane.
    workers: workerCounts.global,
    metadata: { workerBudget: workerCounts },
    outputDir: process.env.GATE_PLAYWRIGHT_OUTPUT_DIR
      ?? (process.env.BROWSER_EVIDENCE_DIR ? path.resolve(root, process.env.BROWSER_EVIDENCE_DIR, "test-results") : path.join(root, "test-results")),
    ...(process.env.GATE_PLAYWRIGHT_OUTPUT_DIR ? { preserveOutput: "failures-only" } : {}),
    forbidOnly: process.env.SCOPESIGMA_FORBID_FOCUSED_TESTS === "1" || Boolean(process.env.CI),
    retries: process.env.CI ? 2 : 0,
    reporter: process.env.GATE_BROWSER_RESULT ? [
      [process.env.CI ? "github" : "list"], ["json", { outputFile: process.env.GATE_BROWSER_RESULT }],
    ] : process.env.CI ? "github" : "list",
    use: {
      baseURL: "http://127.0.0.1:3100",
      trace: "on-first-retry",
      screenshot: "only-on-failure",
    },
    // With no dependencies, Playwright dispatches ready groups in project order.
    // Put the bulk project last so isolated jobs can get slots before the tail.
    projects: prioritized
      ? [longWorkflows, freshServer, ...isolatedProjects, chromium]
      : [...(selection.fresh ? [freshServer] : []), chromium, ...isolatedProjects],
  });
}

export default createPlaywrightConfig();
