import { readdirSync, readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import config from "../../config/gate/performance-lane.json";
import { gateConcurrency } from "./gate-concurrency";
import { performanceLaneProblems, selectPerformanceLane } from "./performance-lane";

function repositoryFiles() {
  return new Set(["package.json", "pnpm-lock.yaml", ...["src", "scripts", "tests", "config", "docs", "drizzle"].flatMap(root =>
    readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => `${entry.parentPath}/${entry.name}`))]);
}
const read = (file: string) => readFileSync(file, "utf8");
afterEach(() => { vi.unstubAllEnvs(); });

it("lists every budget importer and covers its fixtures, tooling and selected product paths", () => {
  expect(performanceLaneProblems(config, repositoryFiles(), read)).toEqual([]);
});

it.each([
  [undefined, config.files.length],
  [2, 2],
  [1, 1],
  [config.files.length + 1, config.files.length],
])("isolates concurrent F-19 files with DB worker budget %s and a cap of %i", async (dbIsolatedWorkers, maxWorkers) => {
  vi.stubEnv("GATE_WORKER_PLAN", dbIsolatedWorkers === undefined ? undefined : JSON.stringify({
    ...gateConcurrency(8), dbIsolatedWorkers,
  }));
  vi.resetModules();
  const { default: vitest } = await import("../../config/vitest-f19.config");
  expect(vitest.test).toMatchObject({
    include: config.files, pool: "forks", isolate: true, fileParallelism: true, maxWorkers,
    globalSetup: ["./tests/vitest-db-global-setup.ts"], setupFiles: ["./tests/vitest-db-setup.ts"],
  });
});

it("guards concurrent setup hooks and their transitive helpers", () => {
  const path = "config/vitest-f19.config.ts", setup = "tests/performance-setup.ts", helper = "tests/performance-helper.ts";
  const sources: Record<string, string> = {
    [path]: 'export default defineConfig({ test: { setupFiles: "./tests/performance-setup.ts" } });',
    [setup]: 'import "./performance-helper";',
    [helper]: 'export const example = true;',
  };
  const files = new Set([...repositoryFiles(), ...Object.keys(sources)]);
  const fixtureRead = (file: string) => sources[file] ?? read(file);
  const candidate = { ...config, triggers: [...config.triggers, setup] };
  expect(performanceLaneProblems(candidate, files, fixtureRead)).toContain(
    setup + ": references " + helper + ", not covered by performance triggers",
  );
  expect(performanceLaneProblems({ ...candidate, triggers: [...candidate.triggers, helper] }, files, fixtureRead)).toEqual([]);
});


it.each([
  ["ordinary full change", "full", ["src/application/baseline-service.ts", "src/domain/project-refresh/plan.ts", "src/domain/project-transfer/analyze.ts"], {}, { runs: false, reason: "no changed path matches a performance-lane trigger" }],
  ["protected dependency", "full", ["docs/a.md", "src/db/schema.ts"], {}, { runs: true, reason: "src/db/schema.ts matches src/db/**" }],
  ["gate evidence contract", "full", ["src/verification/gate-evidence.json"], {}, { runs: true, reason: "src/verification/gate-evidence.json matches src/verification/gate-evidence.json" }],
  ["forced", "full", [], { forceFull: true }, { runs: true, reason: "forced by --full" }],
  ["release candidate", "full", [], { releaseTag: "v0.1.0-rc.1" }, { runs: true, reason: "release tag v0.1.0-rc.1" }],
  ["unrelated tag", "full", ["README.md"], { releaseTag: "backup-snapshot" }, { runs: false, reason: "no changed path matches a performance-lane trigger" }],
  ["change tier with a trigger", "change", ["src/db/schema.ts"], {}, { runs: true, reason: "src/db/schema.ts matches src/db/**" }],
  ["fast tier", "fast", ["src/db/schema.ts"], { releaseTag: "v0.4.0" }, { runs: false, reason: "fast tier excludes the performance lane" }],
] as const)("selects the performance lane for %s", (_name, tier, paths, options, expected) => {
  expect(selectPerformanceLane(tier, paths, config, options)).toEqual(expected);
});


it("rejects missing importers, stale entries, duplicates and uncovered dependencies or lane definition", () => {
  const files = repositoryFiles();
  expect(performanceLaneProblems({ ...config, files: config.files.slice(1) }, files, read)).toContain(`${config.files[0]}: budget importer missing from performance lane`);
  expect(performanceLaneProblems({ ...config, files: [...config.files, "src/verification/gate-tier.test.ts", "src/missing.test.ts", config.files[0]!] }, files, read)).toEqual(expect.arrayContaining([
    "src/verification/gate-tier.test.ts: does not import tests/f19-budgets.ts", "src/missing.test.ts: does not exist", "performance files listed more than once",
  ]));
  const removed = ["src/db/**", "src/application/project-import-service.ts", "src/application/project-refresh-service.ts", "config/vitest.config.ts"];
  expect(performanceLaneProblems({ ...config, triggers: config.triggers.filter(trigger => !removed.includes(trigger)) }, files, read)).toEqual(expect.arrayContaining([
    expect.stringMatching(/references src\/db\/.*not covered by performance triggers/),
    ...removed.slice(0, 3).map(trigger => `${trigger}: required performance trigger is missing`),
    "config/vitest.config.ts: lane definition not covered by performance triggers",
  ]));
});

it("guards the lane selector and host entrypoints as part of the lane definition", () => {
  const removed = [
    "src/verification/performance-lane.ts", "src/verification/performance-lane-config.mjs", "scripts/dev/verify-tiered.ts", "scripts/gate.sh",
    "src/verification/gate-evidence.json", "src/verification/gate-evidence.ts",
  ];
  const candidate = { ...config, triggers: config.triggers.filter(trigger => !removed.includes(trigger)) };
  expect(performanceLaneProblems(candidate, repositoryFiles(), read)).toEqual(expect.arrayContaining(
    removed.map(file => `${file}: lane definition not covered by performance triggers`),
  ));
});

it("selects the performance lane for a SQL-only migration", () => {
  expect(selectPerformanceLane("full", ["drizzle/0099_x.sql"], config)).toEqual({
    runs: true, reason: "drizzle/0099_x.sql matches drizzle/**",
  });
});

it("selects the performance lane for each direct setup dependency", () => {
  for (const file of ["scripts/ops/database-support.ts", "scripts/ops/application-role.ts", "scripts/ops/recovery-connection.ts"]) {
    expect(selectPerformanceLane("full", [file], config).runs, file).toBe(true);
  }
});

it("rejects uncovered dependencies of Vitest global setup", () => {
  const candidate = { ...config, triggers: config.triggers.filter(trigger => trigger !== "scripts/ops/database-support.ts") };
  expect(performanceLaneProblems(candidate, repositoryFiles(), read)).toContain(
    "tests/vitest-global-setup.ts: references scripts/ops/database-support.ts, not covered by performance triggers",
  );
});

it.each([
  ["inherited globalSetup", 'test: { globalSetup: "./tests/performance-setup.ts", projects: [{ extends: true, test: { name: "serial" } }] }'],
  ["inherited setupFiles", 'test: { setupFiles: ["./tests/performance-setup.ts"], projects: [{ extends: true, test: { name: "serial" } }] }'],
  ["serial globalSetup", 'test: { projects: [{ extends: true, test: { name: "serial", globalSetup: ["./tests/performance-setup.ts"] } }] }'],
  ["serial setupFiles", 'test: { projects: [{ extends: true, test: { name: "serial", setupFiles: "./tests/performance-setup.ts" } }] }'],
])("guards the transitive dependency closure of %s from the Vitest config", (_name, testConfig) => {
  const setup = "tests/performance-setup.ts", helper = "scripts/ops/performance-setup-helper.ts";
  const dependency = "src/domain/decimal.ts";
  const sources: Record<string, string> = {
    "config/vitest.config.ts": `export default defineConfig({ ${testConfig} });`,
    [setup]: 'import "../scripts/ops/performance-setup-helper";',
    [helper]: 'import "../../src/domain/decimal";',
  };
  const files = new Set([...repositoryFiles(), ...Object.keys(sources)]);
  const fixtureRead = (file: string) => sources[file] ?? read(file);
  const candidate = { ...config, triggers: [...config.triggers, setup] };
  expect(performanceLaneProblems(candidate, files, fixtureRead)).toEqual(expect.arrayContaining([
    `${setup}: references ${helper}, not covered by performance triggers`,
    `${setup}: references ${dependency}, not covered by performance triggers`,
  ]));
  expect(performanceLaneProblems({ ...candidate, triggers: [...candidate.triggers, helper, dependency] }, files, fixtureRead)).toEqual([]);
});

it("requires directory coverage for migrations read by setup, including future SQL files", () => {
  const files = repositoryFiles();
  const candidate = { ...config, triggers: [
    ...config.triggers.filter(trigger => trigger !== "drizzle/**"),
    ...[...files].filter(file => file.startsWith("drizzle/")),
  ] };
  expect(performanceLaneProblems(candidate, files, read)).toContain(
    "drizzle/**: required performance trigger is missing",
  );
});

it.each(["compose.future.yaml", "Dockerfile"])("selects the performance lane for runtime definition %s", file => {
  expect(selectPerformanceLane("full", [file], config).runs).toBe(true);
});

it.each([
  "...sharedConfig",
  "test: sharedTest",
  "test: { ...sharedTest }",
  "test: { projects: [sharedProject] }",
  'test: { projects: [{ ...sharedProject, test: { name: "serial" } }] }',
  "test: { globalSetup }",
])("rejects opaque Vitest setup configuration: %s", configSource => {
  const fixtureRead = (file: string) => file === "config/vitest.config.ts"
    ? `export default defineConfig({ ${configSource} });` : read(file);
  expect(performanceLaneProblems(config, repositoryFiles(), fixtureRead)).toContainEqual(
    expect.stringMatching(/config\/vitest.config.ts: .*setup discovery requires/),
  );
});


it("rejects a future Vitest config import whose transitive dependencies lack triggers", () => {
  const helper = "config/future-helper.ts", dependency = "config/future-data.json";
  const sources: Record<string, string> = {
    "config/vitest.config.ts": `import "./future-helper"; export default defineConfig({ test: {} });`,
    [helper]: 'import "./future-data.json";',
    [dependency]: '{}',
  };
  const files = new Set([...repositoryFiles(), ...Object.keys(sources)]);
  const fixtureRead = (file: string) => sources[file] ?? read(file);
  const candidate = { ...config, triggers: [...config.triggers, helper] };
  expect(performanceLaneProblems(candidate, files, fixtureRead)).toContain(
    `config/vitest.config.ts: references ${dependency}, not covered by performance triggers`,
  );
  expect(performanceLaneProblems({ ...candidate, triggers: [...candidate.triggers, dependency] }, files, fixtureRead)).toEqual([]);
});

it("treats paths named as config data as leaves rather than executable dependencies", () => {
  const helper = "config/path-helper.ts", data = "config/test-list.json";
  const unrelatedConfig = "config/unrelated-browser.config.ts", unrelatedTest = "src/unrelated.test.ts";
  const dependency = "src/verification/unrelated-browser.ts";
  const sources: Record<string, string> = {
    "config/vitest.config.ts": `import "./path-helper"; import "./test-list.json"; export default defineConfig({ test: {} });`,
    // A configuration string can name a path without loading its code.
    [helper]: `export const configPath = "${unrelatedConfig}";`,
    [data]: JSON.stringify({ tests: [unrelatedTest] }),
    [unrelatedConfig]: `import "../${dependency}";`,
    [unrelatedTest]: `import "./verification/unrelated-browser";`,
    [dependency]: "export const browser = true;",
  };
  const files = new Set([...repositoryFiles(), ...Object.keys(sources)]);
  const fixtureRead = (file: string) => sources[file] ?? read(file);
  const candidate = { ...config, triggers: [...config.triggers, helper, data] };
  expect(performanceLaneProblems(candidate, files, fixtureRead)).toEqual([]);
  expect(performanceLaneProblems({ ...candidate, triggers: candidate.triggers.filter(trigger => trigger !== data) }, files, fixtureRead)).toContain(
    `config/vitest.config.ts: references ${data}, not covered by performance triggers`,
  );
});

it.each([{ paths: [] }, { paths: ["", "  "] }])("skips performance for an empty change set: $paths", ({ paths }) => {
  expect(selectPerformanceLane("full", paths, config)).toEqual({ runs: false, reason: "no changed paths. Use --full to run the performance lane" });
});

it("does not trigger performance for e2e-only dependencies", () => {
  const files = ["config/playwright.config.ts", "tests/e2e/global-setup.ts", "scripts/ops/child-environment.ts", "tests/e2e/d089-legacy-seed.ts"];
  expect(selectPerformanceLane("full", files, config).runs).toBe(false);
});

it("keeps test helpers required by the budget import closure", () => {
  const seed = "tests/e2e/seed-data.ts", domainFixture = "src/domain/project-transfer/fixtures.ts";
  expect(selectPerformanceLane("full", [seed], config).runs).toBe(true);
  expect(selectPerformanceLane("full", [domainFixture], config).runs).toBe(true);
  expect(performanceLaneProblems({ ...config, triggers: config.triggers.filter(trigger => trigger !== seed && trigger !== domainFixture) }, repositoryFiles(), read)).toEqual(expect.arrayContaining([
    `src/application/baseline-sealing.integration.test.ts: references ${seed}, not covered by performance triggers`,
    `src/domain/project-transfer/analyze.performance.test.ts: references ${domainFixture}, not covered by performance triggers`,
  ]));
});
