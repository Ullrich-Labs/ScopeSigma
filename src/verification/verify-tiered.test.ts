import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { evaluateCommandEvidence } from "./command-evidence";
import { POWERSHELL_DEPLOY_TEST_COUNT, POWERSHELL_DEPLOY_TEST_FILE } from "./powershell-test-support";
import { LIVE_PROJECT } from "./live-compose-project";
import expectedSmoke from "../../config/gate/browser-smoke.json";

const smokeSpecs = expectedSmoke.tests.map(id => {
  const [projectName, file, ...title] = id.split(" › ");
  return { file: file!.replace(/^tests\/e2e\//, ""), title: title.join(" › "), tags: ["smoke"], tests: [{ projectName, expectedStatus: "passed" }] };
});
const coreSpec = { file: "bug-report.spec.ts", title: "mapped core case", tags: ["core"],
  tests: [{ projectName: "chromium", expectedStatus: "passed" }] };
const unitReport = { numTotalTests: 123, testResults: [{ name: "/app/unit.test.ts" }] };
const browserReport = (specs: unknown[]) => ({ suites: [{ specs }] });

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), mkdir: vi.fn(), readFile: vi.fn(), writeFile: vi.fn(), log: vi.fn(), append: vi.fn() }));
const statfs = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, appendFileSync: mocks.append, readFileSync: vi.fn(fs.readFileSync) };
});
vi.mock("node:fs/promises", async importOriginal => ({ ...(await importOriginal<typeof import("node:fs/promises")>()), mkdir: mocks.mkdir, readFile: mocks.readFile, writeFile: mocks.writeFile, statfs,
  rm: async (file: string, options?: { recursive?: boolean; force?: boolean }) => {
    if (!file.endsWith("/browser.json")) rmSync(file, options);
  },
}));
function childResult(code: number, stdout = "") {
  const child = Object.assign(new EventEmitter(), { stdout: Readable.from([stdout]), stderr: null });
  setImmediate(() => { child.emit("exit", code); child.emit("close", code); });
  return child;
}
const originalExitCode = process.exitCode;
const commandLines = () => mocks.spawn.mock.calls.map(([command, args]) => [command, ...args].join(" "));
const record = () => JSON.parse(mocks.writeFile.mock.calls.find(([path]) => path === "reports/m7/gate-run.json")![1]);

beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(mocks.log);
  vi.stubEnv("SCOPESIGMA_COMPOSE_PROJECT", "scopesigma-dev-test");
  for (const [name, database] of [
    ["DATABASE_ADMIN_URL", "postgres"],
    ["TEST_DATABASE_URL", "unit"], ["APP_TEST_DATABASE_URL", "unit"],
    ["CLEAN_DATABASE_URL", "clean"],
    ["E2E_DATABASE_URL", "browser"], ["E2E_APP_DATABASE_URL", "browser"],
    ["E2E_FRESH_DATABASE_URL", "fresh"], ["E2E_FRESH_APP_DATABASE_URL", "fresh"],
  ] as const) vi.stubEnv(name, `postgresql://test:secret@postgres:5432/${database}`);
  vi.stubEnv("RECOVERY_SOURCE_ADMIN_URL", "postgresql://admin:secret@recovery-source-postgres:5432/postgres");
  for (const name of ["RECOVERY_TARGET_ADMIN_URL", "RECOVERY_APPLICATION_URL"]) vi.stubEnv(name, "postgresql://app:secret@recovery-test-postgres:5432/postgres");
  vi.stubEnv("VERIFICATION_MILESTONE", "m7");
  vi.stubEnv("GATE_BASE", "a".repeat(40)); vi.stubEnv("GATE_HEAD", "b".repeat(40)); vi.stubEnv("SOURCE_REVISION", "b".repeat(40)); vi.stubEnv("SOURCE_DIRTY", "true");
  vi.stubEnv("GATE_CHANGED_PATHS", "src/features/bug-report/bug-report-dialog.tsx\ndocs/README.md\n");
  vi.stubEnv("GATE_RELEASE_TAG", "");
  vi.stubEnv("GATE_FORCE_FULL", ""); vi.stubEnv("GATE_PLAN_ONLY", "");
  vi.stubEnv("PURGE_DB_USER", "test_purge");
  vi.stubEnv("PURGE_DB_PASSWORD", "test_password");
  vi.stubEnv("GATE_HOST_ROLE", "gate-test");
  vi.stubEnv("GATE_LANES", undefined);
  vi.stubEnv("BACKUP_DIRECTORY", "/tmp/synthetic/backups");
  statfs.mockResolvedValue({ bavail: 16n, bsize: 1024n ** 3n });
  for (const name of ["GATE_PROFILE_JSON", "GATE_LOWEST_WORKERS", "GATE_MEASURE_WORKERS", "GATE_WORKER_CEILINGS", "GATE_RETRY_LIMIT", "GATE_EXPORT_DIRECTORY"]) {
    vi.stubEnv(name, undefined);
  }
  vi.stubEnv("SCOPESIGMA_E2E_WORKERS", undefined);
  vi.stubEnv("SCOPESIGMA_UNIT_CPUS", undefined);
  mocks.spawn.mockImplementation((_command, args: string[]) => childResult(0, args[0] === "test:budget" ? "Test cases: 4.\nTest files: 1.\n" : ""));
  mocks.readFile.mockImplementation(async (file: string) => JSON.stringify(
    file.includes("browser") ? browserReport([...smokeSpecs, coreSpec]) : unitReport,
  ));
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); process.exitCode = originalExitCode; });

it("fails preflight before starting a change gate that selects the backup spec", async () => {
  vi.stubEnv("GATE_CHANGED_PATHS", "tests/e2e/download-backup.spec.ts");
  statfs.mockResolvedValue({ bavail: 6n, bsize: 1024n ** 3n });

  await expect(import("../../scripts/dev/verify-tiered")).rejects.toThrow(/low disk.*6\.00 GiB free.*8\.00 GiB required/i);
  expect(record()).toMatchObject({ tier: "change", result: "FAIL" });
  expect(commandLines()).toEqual([]);
});

it("runs the selected change tier with guarded commands, per-lane evidence and browser counts", async () => {
  vi.stubEnv("TEST_DATABASE_URL", "POSTGRESQL://test:secret@postgres:5432/unit");
  vi.stubEnv("CI", undefined);
  vi.stubEnv("SCOPESIGMA_FORBID_FOCUSED_TESTS", undefined);
  vi.stubEnv("GATE_CHANGED_PATHS", process.env.GATE_CHANGED_PATHS + "src/domain/decimal.test.ts\n");
  await import("../../scripts/dev/verify-tiered");

  expect(statfs).not.toHaveBeenCalled();
  const lines = commandLines();
  expect(lines).toEqual(expect.arrayContaining([
    "pnpm lint", "pnpm typecheck", "pnpm db:check", "pnpm db:migrate:clean", "pnpm audit --prod",
    "pnpm test:budget --changed-files src/domain/decimal.test.ts", "pnpm build",
  ]));
  const unit = mocks.spawn.mock.calls.find(([, args]) => args[0] === "test");
  expect(unit?.[2].env).toMatchObject({
    TEST_DATABASE_URL: "postgresql://test:secret@postgres:5432/unit", SCOPESIGMA_FORBID_FOCUSED_TESTS: "1",
  });
  expect(JSON.parse(unit?.[2].env.GATE_UNIT_PLAN)).toMatchObject({ groups: expect.arrayContaining(["write-protocol"]) });
  const browser = mocks.spawn.mock.calls.find(([, args]) => args.includes("--reporter=list,json"));
  expect(browser?.[1]).toEqual(expect.arrayContaining(["test:e2e:gate", "--grep", expect.stringContaining("@smoke")]));
  const grep = new RegExp(browser?.[1][browser[1].indexOf("--grep") + 1]);
  expect(grep.test("chromium app-shell.spec.ts shared smoke case @smoke")).toBe(true);
  expect(grep.test("chromium bug-report.spec.ts mapped core case @core")).toBe(true);
  expect(grep.test("chromium app-shell.spec.ts unmapped core case @core")).toBe(false);
  expect(browser?.[2].env.E2E_GROUPS).toContain("entra-auth");
  expect(browser?.[2].env.SCOPESIGMA_FORBID_FOCUSED_TESTS).toBe("1");
  expect(lines.filter(line => line.startsWith("pnpm test:e2e:gate"))).toHaveLength(2);
  expect(mocks.writeFile.mock.calls.map(([file]) => file)).toEqual([
    "reports/m7/lanes/static.log", "reports/m7/lanes/unit.log", "reports/m7/lanes/build.log", "reports/m7/lanes/browser.log",
    "reports/m7/gate-run.json",
  ]);
  expect(record()).toMatchObject({
    schema: "scopesigma-gate-run/2", tier: "change", base: "a".repeat(40), head: "b".repeat(40), host: "gate-test",
    sourceDirty: "true", result: "PASS", fullGateRecord: null,
    budgetSelection: { static: { files: 1, fingerprint: expect.any(String) } },
    budgetTotal: {
      seconds: expect.any(Number), budgetSeconds: 120, recordedSeconds: null,
      fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/), workers: expect.objectContaining({ pure: expect.any(Number) }),
    },
    lanes: [
      { lane: "static", status: "PASS", seconds: expect.any(Number), tests: 4, files: 1, comparisonSkipped: "host role has no reference" },
      { lane: "unit", status: "PASS", seconds: expect.any(Number), tests: 123, files: 1 },
      { lane: "build", status: "PASS", seconds: expect.any(Number), tests: 0, files: 0 },
      { lane: "browser", status: "PASS", seconds: expect.any(Number), tests: smokeSpecs.length + 1, files: new Set([...smokeSpecs, coreSpec].map(spec => spec.file)).size },
    ],
  });
});

it("fails the change gate when Playwright discovers zero browser tests", async () => {
  mocks.readFile.mockImplementation(async (file: string) => JSON.stringify(
    file.includes("browser") ? { suites: [] } : unitReport,
  ));
  await import("../../scripts/dev/verify-tiered");
  expect(process.exitCode).toBe(1);
  expect(record().lanes[3]).toMatchObject({ lane: "browser", status: "FAIL" });
  expect(mocks.log.mock.calls.flat().join("\n")).toContain("Playwright discovered zero tests");
  expect(commandLines().filter(line => line.startsWith("pnpm test:e2e:gate"))).toHaveLength(1);
});

it.each([
  ["mapped", "tests/e2e/bug-report.spec.ts", ""],
  ["whole", "tests/e2e/about.spec.ts", "\ntests/e2e/about.spec.ts"],
])("fails the browser lane when a %s spec has no runnable listed cases", async (_kind, spec, paths) => {
  vi.stubEnv("GATE_CHANGED_PATHS", process.env.GATE_CHANGED_PATHS + paths);
  const skippedSpec = {
    ...coreSpec, file: spec.replace("tests/e2e/", ""),
    tests: [{ projectName: "chromium", expectedStatus: "skipped" }],
  };
  mocks.readFile.mockImplementation(async (file: string) => JSON.stringify(
    file.includes("browser") ? browserReport([...smokeSpecs, ...(paths ? [coreSpec, skippedSpec] : [])]) : unitReport,
  ));
  await import("../../scripts/dev/verify-tiered");
  expect(record().lanes[3]).toMatchObject({ lane: "browser", status: "FAIL", error: expect.stringContaining(spec) });
  expect(commandLines().filter(line => line.startsWith("pnpm test:e2e:gate"))).toHaveLength(1);
});

it("runs a mapped spec whole when Playwright collects only its untagged conditional case", async () => {
  const { spawnSync } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  mkdirSync(".tmp", { recursive: true });
  const fixture = mkdtempSync(".tmp/conditional-browser-");
  let collected;
  try {
    const config = path.join(fixture, "playwright.config.ts");
    writeFileSync(config, 'export default {projects: [{name: "chromium"}]};');
    writeFileSync(path.join(fixture, "bug-report.spec.ts"), `
      import { test } from "@playwright/test";
      for (const tagged of [false]) test("untagged variant", tagged ? { tag: "@core" } : {}, () => {});
    `);
    const listed = spawnSync(process.execPath, ["node_modules/@playwright/test/cli.js", "test", "--config", config,
      "--list", "--reporter=json"], { encoding: "utf8", env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_FILE: undefined } });
    expect(listed.status, listed.stderr).toBe(0);
    collected = JSON.parse(listed.stdout).suites[0].specs;
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
  mocks.readFile.mockImplementation(async (file: string) => JSON.stringify(
    file.includes("browser") ? browserReport([...smokeSpecs, ...collected]) : unitReport,
  ));
  await import("../../scripts/dev/verify-tiered");
  const run = mocks.spawn.mock.calls.find(([, args]) => args.includes("--reporter=list,json"));
  const grep = new RegExp(run?.[1][run[1].indexOf("--grep") + 1]);
  expect(grep.test("chromium bug-report.spec.ts untagged variant")).toBe(true);
  expect(record().plan.browser.wholeSpecs).toContain("tests/e2e/bug-report.spec.ts");
});

it("passes the change tier and reports a skipped timing comparison when smoke cases are renamed", async () => {
  const renamed = { ...smokeSpecs[0]!, title: "renamed smoke case" };
  mocks.readFile.mockImplementation(async (file: string) => JSON.stringify(
    file.includes("browser") ? browserReport([renamed, ...smokeSpecs.slice(1), coreSpec]) : unitReport,
  ));
  await import("../../scripts/dev/verify-tiered");
  expect(record()).toMatchObject({ tier: "change", result: "PASS" });
  expect(record().lanes[3]).toMatchObject({ lane: "browser", status: "PASS", recordedSeconds: null });
  expect(mocks.log.mock.calls.flat().join("\n")).toContain("Budget comparison skipped: smoke inventory drift");
});

it("fails if the test run omits a smoke case present in discovery", async () => {
  let browserReads = 0;
  mocks.readFile.mockImplementation(async (file: string) => JSON.stringify(
    file.includes("browser") ? browserReport([...smokeSpecs.slice(browserReads++ > 0 ? 1 : 0), coreSpec]) : unitReport,
  ));
  await import("../../scripts/dev/verify-tiered");
  expect(record().lanes[3]).toMatchObject({ lane: "browser", status: "FAIL" });
  expect(mocks.log.mock.calls.flat().join("\n")).toContain("Playwright did not run discovered smoke cases");
});

it("starts type checking only after the build has finished generating types", async () => {
  let buildFinished = false;
  const typecheckStarts: boolean[] = [];
  mocks.spawn.mockImplementation((_command, args: string[]) => {
    const child = childResult(0);
    if (args[0] === "build") child.prependOnceListener("close", () => { buildFinished = true; });
    if (args[0] === "typecheck") typecheckStarts.push(buildFinished);
    return child;
  });
  await import("../../scripts/dev/verify-tiered");
  expect(typecheckStarts).toEqual([true]);
  expect(mocks.spawn.mock.calls
    .filter(([, args]) => args[0] === "build" || args[0] === "typecheck")
    .map(([command, args]) => [command, ...args]))
    .toEqual([["pnpm", "build"], ["pnpm", "typecheck"]]);
});

it("reports an elapsed overrun without changing the gate exit code", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now += 30_000);
  await import("../../scripts/dev/verify-tiered");
  expect(record().lanes[0]).toMatchObject({ lane: "static", budgetSeconds: null, recordedSeconds: null, overBudget: 0 });
  expect(record()).toMatchObject({ result: "PASS", budgetTotal: { budgetSeconds: 120, recordedSeconds: null } });
  expect(mocks.log.mock.calls.flat().join("\n")).toMatch(/total: .* over the 120 s budget/);
  expect(process.exitCode).toBe(originalExitCode);
});

it("can never be read as a full pass", async () => {
  vi.stubEnv("SOURCE_DIRTY", "false");
  await import("../../scripts/dev/verify-tiered");
  expect(evaluateCommandEvidence(record(), "b".repeat(40), { gateRecord: {}, f19Files: [] })).toBe("FAIL");
});

it("rejects the unit database sharing the E2E database before spawning any change gate command", async () => {
  vi.stubEnv("TEST_DATABASE_URL", process.env.E2E_DATABASE_URL);
  await expect(import("../../scripts/dev/verify-tiered")).rejects.toThrow(/TEST_DATABASE_URL and E2E_DATABASE_URL name the same database/);
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(record()).toMatchObject({ tier: "change", result: "FAIL" });
  expect(record().lanes.every((row: { status: string }) => row.status === "NOT_RUN")).toBe(true);
});

it("records the first failed change lane and propagates its exit code", async () => {
  mocks.spawn.mockImplementation((_command, args: string[]) => childResult(args[0] === "lint" ? 2 : 0));
  await import("../../scripts/dev/verify-tiered");
  expect(process.exitCode).toBe(2);
  expect(record()).toMatchObject({
    result: "FAIL",
    lanes: [
      { lane: "static", status: "FAIL", exitCode: 2 },
      { lane: "unit", status: "NOT_RUN", reason: "cancelled after static failed" },
      { lane: "build", status: "NOT_RUN", reason: "cancelled after static failed" },
      { lane: "browser", status: "NOT_RUN", reason: "cancelled after static failed" },
    ],
  });
});

it.each([["a full-gate path", "Dockerfile", ""], ["the --full flag", "src/features/shell/app-bar.tsx", "1"]])("runs the unchanged full gate for %s", async (_name, path, force) => {
  vi.stubEnv("GATE_CHANGED_PATHS", path); vi.stubEnv("GATE_FORCE_FULL", force);
  await import("../../scripts/dev/verify-tiered");
  expect(commandLines()).toEqual(["pnpm verify"]);
  expect(record()).toMatchObject({ schema: "scopesigma-gate-run/1" });
  expect(record()).not.toHaveProperty("lanes");
  expect(mocks.spawn.mock.calls[0]![2].env.VERIFICATION_MILESTONE).toBe("m7");
  expect(record()).toMatchObject({ tier: "full", forced: force === "1", result: "PASS", fullGateRecord: "reports/m7/verification-run.json", browserSpecs: [], slowUnitFilesExcluded: [] });
});

it.each([
  ["GATE_UNIT_PLAN", JSON.stringify({ groups: ["write-protocol"], coreExcludes: [], files: [] })],
  ["E2E_GROUPS", "entra-auth"],
])("clears inherited %s before starting full verification", async (name, value) => {
  vi.stubEnv("GATE_FORCE_FULL", "1");
  vi.stubEnv(name, value);
  await import("../../scripts/dev/verify-tiered");
  expect(commandLines()).toEqual(["pnpm verify"]);
  expect(mocks.spawn.mock.calls[0]![2].env).not.toHaveProperty(name);
  expect(record()).toMatchObject({ tier: "full", result: "PASS" });
});

it("propagates a failing full gate", async () => {
  vi.stubEnv("GATE_CHANGED_PATHS", "Dockerfile");
  mocks.spawn.mockImplementation(() => { const child = new EventEmitter(); queueMicrotask(() => child.emit("exit", 1)); return child; });
  await import("../../scripts/dev/verify-tiered");
  expect(process.exitCode).toBe(1);
  expect(record()).toMatchObject({ tier: "full", result: "FAIL" });
});

it("records the configured worker overrides and passes them to the full verifier", async () => {
  vi.stubEnv("GATE_FORCE_FULL", "1");
  vi.stubEnv("SCOPESIGMA_E2E_WORKERS", "3");
  vi.stubEnv("SCOPESIGMA_UNIT_CPUS", "2");
  await import("../../scripts/dev/verify-tiered");
  expect(commandLines()).toEqual(["pnpm verify"]);
  expect(mocks.spawn.mock.calls[0]![2].env).toMatchObject({
    SCOPESIGMA_E2E_WORKERS: "3", SCOPESIGMA_UNIT_CPUS: "2",
  });
  expect(record()).toMatchObject({ workerOverrides: { playwrightWorkers: 3, unitCpus: 2 } });
});

it("keeps a passing gate successful if the advisory timing config cannot be read", async () => {
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  const read = vi.mocked(readFileSync).mockImplementation((file, options) => {
    if (file === "config/gate/lane-budgets.json") throw new Error("test timing config read error");
    return fs.readFileSync(file, options);
  });
  try {
    await import("../../scripts/dev/verify-tiered");
    expect(record().result).toBe("PASS");
    expect(process.exitCode).toBe(originalExitCode);
    expect(mocks.log.mock.calls.flat().join("\n")).toContain("Budget report unavailable: test timing config read error");
  } finally {
    read.mockImplementation(fs.readFileSync);
  }
});

it("runs nothing for a docs-only change and records that no application gate was required", async () => {
  vi.stubEnv("GATE_CHANGED_PATHS", "docs/README.md\nAGENTS.md");
  vi.stubEnv("TEST_DATABASE_URL", process.env.E2E_DATABASE_URL);
  await expect(import("../../scripts/dev/verify-tiered")).resolves.toBeDefined();
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(record()).toMatchObject({ tier: "none", result: "NOT_REQUIRED", commands: [] });
});

it("prints the plan without running or recording anything in plan-only mode", async () => {
  vi.stubEnv("GATE_PLAN_ONLY", "1");
  vi.stubEnv("TEST_DATABASE_URL", process.env.E2E_DATABASE_URL);
  await expect(import("../../scripts/dev/verify-tiered")).resolves.toBeDefined();
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(mocks.writeFile).not.toHaveBeenCalled();
  const output = mocks.log.mock.calls.flat().join("\n");
  expect(output).toContain("Gate tier: CHANGE");
  expect(output).toContain("write-protocol: RUNS (always-on write protocol)");
  expect(output).toContain("performance: SKIPPED (nightly: no changed path matches a performance-lane trigger)");
});

it.each(["GATE_BASE", "GATE_HEAD", "GATE_CHANGED_PATHS"])("refuses to run without %s from the host wrapper", async name => {
  vi.stubEnv(name, undefined);
  await expect(import("../../scripts/dev/verify-tiered")).rejects.toThrow(name);
  expect(mocks.spawn).not.toHaveBeenCalled();
});

it("refuses a head that differs from the recorded source revision", async () => {
  vi.stubEnv("SOURCE_REVISION", "c".repeat(40));
  await expect(import("../../scripts/dev/verify-tiered")).rejects.toThrow("SOURCE_REVISION");
});

it("refuses the live project before running any tier", async () => {
  vi.stubEnv("SCOPESIGMA_COMPOSE_PROJECT", LIVE_PROJECT);
  await expect(import("../../scripts/dev/verify-tiered")).rejects.toThrow("SCOPESIGMA_COMPOSE_PROJECT");
  expect(mocks.spawn).not.toHaveBeenCalled();
});

it("still writes a failed record when a gate command cannot be spawned", async () => {
  mocks.spawn.mockImplementation((_command, args: string[]) => {
    const child = new EventEmitter();
    queueMicrotask(() => {
      if (args[0] === "lint") child.emit("error", new Error("spawn pnpm ENOENT"));
      else child.emit("close", 0);
    });
    return child;
  });
  await import("../../scripts/dev/verify-tiered");
  expect(process.exitCode).toBe(1);
  const run = record();
  expect(run.result).toBe("FAIL");
  expect(run.lanes[0]).toMatchObject({ lane: "static", status: "FAIL", exitCode: null, error: "spawn pnpm ENOENT" });
});


it("lists mapped isolated calculator specs through the gate Playwright config", async () => {
  vi.stubEnv("GATE_CHANGED_PATHS", "src/features/calculators/configured-calculator-editor.tsx");
  await import("../../scripts/dev/verify-tiered");
  const browser = commandLines().find(line => line.startsWith("pnpm test:e2e:gate"));
  expect(browser).toContain("configured-calculators");
});

it.each([
  ["unmapped.txt", "", false, "no changed path matches a performance-lane trigger"],
  ["src/db/schema.ts\nunmapped.txt", "", true, "src/db/schema.ts matches src/db/**"],
  ["scripts/ops/probe.sh", "1", true, "forced by --full"],
])("records and passes the performance decision for %s (forced=%s)", async (path, force, runs, reason) => {
  vi.stubEnv("GATE_CHANGED_PATHS", path); vi.stubEnv("GATE_FORCE_FULL", force);
  await import("../../scripts/dev/verify-tiered");
  expect(record().performanceLane).toEqual({ runs, reason });
  expect(JSON.parse(mocks.spawn.mock.calls[0]![2].env.GATE_PERFORMANCE_LANE)).toEqual({ runs, reason });
  expect(mocks.log.mock.calls.flat().join("\n")).toContain(`Performance lane: ${runs ? "RUNS" : "SKIPPED"} (${reason})`);
});

it("runs the full tier and performance lane on a release candidate head even for a UI-only change", async () => {
  vi.stubEnv("GATE_RELEASE_TAG", "v0.1.0-rc.1");
  await import("../../scripts/dev/verify-tiered");
  expect(commandLines()).toEqual(["pnpm verify"]);
  expect(record()).toMatchObject({ tier: "full", forced: false, performanceLane: { runs: true, reason: "release tag v0.1.0-rc.1" } });
});

it("prints SKIPPED and explains how to opt in for an empty change set in the host plan", async () => {
  vi.stubEnv("GATE_CHANGED_PATHS", ""); vi.stubEnv("GATE_PLAN_ONLY", "1");
  await import("../../scripts/dev/verify-tiered");
  expect(mocks.log.mock.calls.flat().join("\n")).toContain("Performance lane: SKIPPED (no changed paths. Use --full to run the performance lane)");
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(mocks.writeFile).not.toHaveBeenCalled();
});

it("explains each selected and skipped unit suite in the host plan", async () => {
  vi.stubEnv("GATE_CHANGED_PATHS", "unmapped.txt\nscripts/ops/cutover-scopesigma.sh");
  vi.stubEnv("GATE_PLAN_ONLY", "1");
  await import("../../scripts/dev/verify-tiered");
  const lines = mocks.log.mock.calls.flat().join("\n");
  expect(lines).toContain("Unit suite gate-tooling: SKIPPED (no changed path matches its triggers)");
  expect(lines).toContain("Unit suite release-update: SKIPPED (no changed path matches its triggers)");
  expect(lines).toContain("Unit suite release-cutover: RUNS (scripts/ops/cutover-scopesigma.sh matches scripts/ops/cutover-scopesigma.sh)");
});

it("passes product-only exclusions to the full verifier", async () => {
  vi.stubEnv("GATE_CHANGED_PATHS", "unmapped.txt\nsrc/domain/calculators/index.ts");
  await import("../../scripts/dev/verify-tiered");
  expect(commandLines()).toEqual(["pnpm verify"]);
  expect(JSON.parse(mocks.spawn.mock.calls[0]![2].env.GATE_UNIT_EXCLUDES)).toEqual([
    "src/verification/gate-wrapper.test.ts",
    "src/verification/unit-test-groups.test.ts",
    "src/verification/gate-status.test.ts",
    "src/verification/run-unit-tests.test.ts",
    "src/verification/gate-shards-transport.test.ts",
    "src/verification/release-update.test.ts",
    "src/verification/release-cutover.test.ts",
  ]);
});

it("records host-only PowerShell skips in gate-run.json when pwsh is absent and clears them when pwsh is present (#688)", async () => {
  vi.stubEnv("PATH", "");
  await import("../../scripts/dev/verify-tiered");
  const absentRecord = record();
  expect(absentRecord.hostOnlySkips).toEqual([{
    status: "NOT_RUN",
    file: POWERSHELL_DEPLOY_TEST_FILE,
    requires: "pwsh",
    skippedCount: POWERSHELL_DEPLOY_TEST_COUNT,
    reason: "pwsh not installed (host-only PowerShell deploy-script tests)",
  }]);
  expect(mocks.log.mock.calls.flat().join("\n")).toContain(
    `Host-only PowerShell tests: skipped ${POWERSHELL_DEPLOY_TEST_COUNT} tests in ${POWERSHELL_DEPLOY_TEST_FILE} (pwsh not installed (host-only PowerShell deploy-script tests))`,
  );

  const stubDir = mkdtempSync(path.join(tmpdir(), "scopesigma-verify-tiered-pwsh-"));
  try {
    writeFileSync(path.join(stubDir, "pwsh"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
    vi.resetModules();
    mocks.writeFile.mockClear();
    mocks.log.mockClear();
    vi.stubEnv("PATH", stubDir);
    await import("../../scripts/dev/verify-tiered");
    const presentRecord = record();
    expect(presentRecord.hostOnlySkips).toEqual([]);
    expect(mocks.log.mock.calls.flat().join("\n")).not.toContain("Host-only PowerShell tests:");

    vi.resetModules();
    mocks.writeFile.mockClear();
    mocks.log.mockClear();
    vi.stubEnv("PATH", "");
    vi.stubEnv("GATE_CHANGED_PATHS", "unmapped.txt\nsrc/domain/calculators/index.ts");
    vi.stubEnv("GATE_LANES", "e2e");
    await import("../../scripts/dev/verify-tiered");
    expect(record().hostOnlySkips).toEqual([]);
    expect(mocks.log.mock.calls.flat().join("\n")).not.toContain("Host-only PowerShell tests:");
  } finally {
    rmSync(stubDir, { recursive: true, force: true });
  }
});

it("reruns only the browser command after a target crash and records the lower worker count", async () => {
  vi.stubEnv("GATE_PROFILE_JSON", '{"schema":1,"reserveMiB":0,"workerMiB":{"browser":1},"overrides":{"browser":3}}');
  const counts: number[] = [];
  mocks.spawn.mockImplementation((_command, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    if (!args.includes("--reporter=list,json")) return childResult(0);
    const plan = JSON.parse(options.env.GATE_WORKER_PLAN!);
    counts.push(plan.playwright.global);
    return counts.length === 1 ? childResult(1, "Error: browserContext.newPage: Target crashed\n") : childResult(0);
  });
  await import("../../scripts/dev/verify-tiered");
  expect(counts).toEqual([3, 2]);
  expect(commandLines().filter(command => command === "pnpm build")).toHaveLength(1);
  expect(commandLines().filter(command => command.startsWith("pnpm test --reporter="))).toHaveLength(1);
  expect(record()).toMatchObject({ result: "PASS", resources: { retries: 1, initial: { browser: 3 }, workers: { browser: 2 } } });
});

it("keeps a structured test failure when the browser also reports a crash", async () => {
  vi.stubEnv("GATE_PROFILE_JSON", '{"schema":1,"reserveMiB":0,"workerMiB":{"browser":1},"overrides":{"browser":3}}');
  let attempts = 0;
  mocks.spawn.mockImplementation((_command, args: string[]) => {
    if (!args.includes("--reporter=list,json")) return childResult(0);
    attempts++;
    return childResult(1, "Error: browserContext.newPage: Target crashed\n");
  });
  mocks.readFile.mockImplementation(async (file: string) => JSON.stringify(file.includes("browser")
    ? attempts === 0 ? browserReport([...smokeSpecs, coreSpec]) : browserReport([{ ...coreSpec, tests: [{
      status: "unexpected", results: [{ status: "failed", errors: [{ message: "form did not load" }] }],
    }] }])
    : unitReport));
  await import("../../scripts/dev/verify-tiered");
  expect(attempts).toBe(1);
  expect(record()).toMatchObject({ result: "FAIL", resources: { retries: 0, testFailure: true } });
});

async function mockOomCounter() {
  const resources = await import("../../scripts/dev/gate-resources.mjs");
  let oomKills = 0;
  vi.spyOn(resources, "probeResources").mockImplementation(() => ({
    cpus: 4, limitBytes: 16 * 1024 ** 3, currentBytes: null, oomKills,
    kernelOomKills: null, swapBytes: null, memoryStallUs: null, cpuStallUs: null,
  }));
  return () => { oomKills++; };
}

it.each([
  { name: "recovery", argv: "test:recovery", path: "tests/recovery/backup.test.ts" },
  { name: "performance", argv: "exec", path: "src/domain/project-copy/plan.ts" },
])("records a killed $name fork as a runner error in the change tier", async ({ name, argv, path }) => {
  vi.stubEnv("GATE_CHANGED_PATHS", process.env.GATE_CHANGED_PATHS + path + "\n");
  const oomKill = await mockOomCounter();
  let runs = 0;
  mocks.spawn.mockImplementation((_command, args: string[]) => {
    if (args[0] !== argv) return childResult(0);
    runs++;
    oomKill();
    return childResult(1, "Error: Worker exited unexpectedly\n");
  });
  mocks.readFile.mockImplementation(async (file: string) => JSON.stringify(
    file.endsWith(`/${name}.json`) ? { testResults: [
      { status: "failed", message: "[vitest-pool]: Worker forks emitted error.", assertionResults: [] },
    ] } : file.includes("browser") ? browserReport([...smokeSpecs, coreSpec]) : unitReport,
  ));

  await import("../../scripts/dev/verify-tiered");
  expect(runs).toBe(1);
  expect(process.exitCode).toBe(75);
  expect(record()).toMatchObject({ result: "RUNNER_ERROR", resources: {
    resource: "cgroup OOM kill", retryWhole: true, retries: 0, testFailure: false,
  } });
});

it.each(["lint", "typecheck", "build"])("keeps a %s failure red when the cgroup OOM count rises", async command => {
  const oomKill = await mockOomCounter();
  mocks.spawn.mockImplementation((_command, args: string[]) => {
    if (args[0] !== command) return childResult(0);
    oomKill();
    return childResult(1, `${command} failed\n`);
  });
  await import("../../scripts/dev/verify-tiered");
  expect(process.exitCode).toBe(1);
  expect(record()).toMatchObject({ result: "FAIL", resources: { retries: 0, testFailure: true } });
});

it.each(["PostgreSQL resource limit", "cgroup OOM kill"])("reduces only the database budget after a grouped unit failure from %s", async reason => {
  vi.stubEnv("GATE_PROFILE_JSON", '{"schema":1,"reserveMiB":0,"overrides":{"database":2,"serial":2}}');
  const oomKill = await mockOomCounter();
  const counts: { database: number; serial: number }[] = [];
  mocks.spawn.mockImplementation((_command, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    if (args[0] !== "test") return childResult(0);
    const plan = JSON.parse(options.env.GATE_WORKER_PLAN!);
    counts.push({ database: plan.dbIsolatedWorkers, serial: plan.serialUnitGroups });
    if (counts.length !== 1) return childResult(0);
    if (reason === "cgroup OOM kill") oomKill();
    return childResult(1, `[gate worker resource] database: ${reason}\n`);
  });
  mocks.readFile.mockImplementation(async (file: string) => JSON.stringify(file.includes("browser")
    ? browserReport([...smokeSpecs, coreSpec])
    : reason === "cgroup OOM kill" && counts.length === 1
      ? { testResults: [{ status: "failed", message: "[vitest-pool]: Worker forks emitted error.", assertionResults: [] }] }
      : unitReport));
  await import("../../scripts/dev/verify-tiered");
  expect(counts).toEqual([{ database: 2, serial: 2 }, { database: 1, serial: 2 }]);
  expect(record()).toMatchObject({ result: "PASS", resources: { retries: 1, initial: { database: 2 }, workers: { database: 1 } } });
});

it("records fewer pure workers when retrying the grouped unit command", async () => {
  vi.stubEnv("GATE_PROFILE_JSON", '{"schema":1,"reserveMiB":0,"workerMiB":{"serial":1},"overrides":{"serial":2}}');
  let runs = 0;
  mocks.spawn.mockImplementation((_command, args: string[]) => {
    if (args[0] !== "test") return childResult(0);
    return ++runs === 1
      ? childResult(1, "[gate worker resource] serial: exit 137\n")
      : childResult(0);
  });
  await import("../../scripts/dev/verify-tiered");
  const gate = record();
  expect(gate).toMatchObject({ result: "PASS", resources: { pureWorkers: 1, retries: 1 } });
  expect(gate.resources.attempts.filter((attempt: { lane: string }) => attempt.lane === "unit"))
    .toEqual(expect.arrayContaining([expect.objectContaining({ pureWorkers: 2 }), expect.objectContaining({ pureWorkers: 1 })]));
});
