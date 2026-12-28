import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseCLI } from "vitest/node";
import performance from "../../config/gate/performance-lane.json";
import groupConfig from "../../config/unit-test-groups.json";
import * as gateResources from "../../scripts/dev/gate-resources.mjs";
import { runUnitTests } from "../../scripts/dev/unit-test-runner";
import { gateConcurrency } from "./gate-concurrency";
import * as unitGroups from "./unit-test-groups";

const { availableParallelism } = vi.hoisted(() => ({ availableParallelism: vi.fn(() => 6) }));
vi.mock("node:os", async importOriginal => ({ ...await importOriginal<typeof import("node:os")>(), availableParallelism }));

let directory: string;
const vitest = vi.fn(async (args: string[]) => {
  // The subprocess boundary stands in for Vitest's per-child JSON writer.
  const report = args.find(arg => arg.startsWith("--outputFile="));
  if (report) {
    writeFileSync(report.slice("--outputFile=".length), JSON.stringify({
      numTotalTests: 1, numPassedTests: 1, testResults: [{ name: report }],
    }));
  }
  return 0;
});

beforeEach(() => {
  vitest.mockClear();
  availableParallelism.mockReturnValue(6);
  vi.spyOn(console, "log").mockImplementation(() => {});
  directory = mkdtempSync(join(tmpdir(), "scopesigma-unit-cli-"));
  vi.stubEnv("SCOPESIGMA_UNIT_LOG_DIR", directory);
  vi.stubEnv("SCOPESIGMA_UNIT_CPUS", "6");
  vi.stubEnv("SCOPESIGMA_CHECK_UNIT_TIMINGS", undefined);
  vi.stubEnv("GATE_UNIT_PLAN", undefined);
  vi.stubEnv("GATE_WORKER_PLAN", undefined);
  vi.stubEnv("GATE_MEASURE_WORKERS", undefined);
  vi.stubEnv("UNIT_CLONE_DATABASE_ADMIN_URL", undefined);
  vi.stubEnv("UNIT_CLONE_TEST_DATABASE_URL", undefined);
  vi.stubEnv("UNIT_CLONE_APP_TEST_DATABASE_URL", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

it.each([
  [["--reporter=junit", "--outputFile=results.xml"], "--reporter=junit"],
  [["--reporter", "html"], "--reporter=html"],
  [["--reporter=./custom-reporter.ts"], "--reporter=./custom-reporter.ts"],
  [["--outputFile.junit=results.xml"], "--outputFile.junit"],
  [["--output-file.html", "report.html"], "--output-file.html"],
  [["--coverage"], "--coverage"],
  [["--coverage.reporter=html"], "--coverage"],
  [["--merge-reports"], "--merge-reports"],
  [["--merge-reports=old-blobs", "--outputFile=combined.json"], "--merge-reports"],
  [["--reporter=json"], "--reporter=json"],
  [["--outputFile"], "--outputFile"],
])("refuses grouped arguments %j before launching Vitest", async (args, diagnostic) => {
  const result = runUnitTests(args, vitest);
  const jsonAlternative = !["--coverage", "--merge-reports"].includes(diagnostic);
  await expect(result).rejects.toThrow(diagnostic);
  if (jsonAlternative) await expect(result).rejects.toThrow("Use --outputFile=<file>");
  else await expect(result).rejects.not.toThrow("Use --outputFile=<file>");
  expect(vitest).not.toHaveBeenCalled();
});

it.each([
  ["src/domain/decimal.test.ts", "--coverage"],
  ["--project=pure", "--reporter=junit"],
  ["--project=pure", "--merge-reports=old-blobs"],
  ["--shard=1/2", "--outputFile.html=report.html"],
])("forwards the Vitest selection and flags unchanged (%j %j)", async (selection, flag) => {
  await expect(runUnitTests([selection, flag], vitest)).resolves.toBe(0);
  expect(vitest.mock.calls).toHaveLength(1);
  expect(vitest.mock.calls[0]![0]).toEqual([selection, flag]);
});

it.each([
  [],
  ["--exclude", "src/application/baseline-sealing.integration.test.ts"],
].map(args => [args]))("keeps grouped execution for %j", async args => {
  vi.spyOn(unitGroups, "unitGroupProblems").mockReturnValue([]);
  await expect(runUnitTests(args, vitest)).resolves.toBe(0);
  expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/^\[unit groups\] durationMs=\d+$/));
  expect(vitest.mock.calls.length).toBeGreaterThan(1);
  for (const [call] of vitest.mock.calls) expect(call.slice(0, args.length)).toEqual(args);
});

const configureCloneCluster = () => {
  vi.stubEnv("UNIT_CLONE_DATABASE_ADMIN_URL", "postgresql://owner:fixture@unit-db-isolated-postgres:5432/postgres");
  vi.stubEnv("UNIT_CLONE_TEST_DATABASE_URL", "postgresql://owner:fixture@unit-db-isolated-postgres:5432/scopesigma_test");
  vi.stubEnv("UNIT_CLONE_APP_TEST_DATABASE_URL", "postgresql://app:fixture@unit-db-isolated-postgres:5432/scopesigma_test");
};

it.each([
  { oom: true, suiteFailure: false, resource: true, testFailure: false },
  { oom: false, suiteFailure: false, resource: false, testFailure: true },
  { oom: true, suiteFailure: true, resource: false, testFailure: true },
])("attributes a Vitest fork exit to the database phase when it has OOM evidence (%j)", async ({
  oom, suiteFailure, resource, testFailure,
}) => {
  vi.spyOn(unitGroups, "unitGroupProblems").mockReturnValue([]);
  configureCloneCluster();
  vi.stubEnv("GATE_WORKER_PLAN", JSON.stringify(gateConcurrency(4)));
  vi.stubEnv("GATE_UNIT_PLAN", JSON.stringify({ coreExcludes: [], files: [], groups: [], recovery: false, performance: false }));
  let oomKills = 0;
  vi.spyOn(gateResources, "probeResources").mockImplementation(() => ({
    cpus: 4, limitBytes: 16 * 1024 ** 3, currentBytes: null, oomKills,
    kernelOomKills: null, swapBytes: null, memoryStallUs: null, cpuStallUs: null,
  }));
  await expect(runUnitTests([], async (args, log) => {
    if (!args.includes("db-isolated")) return vitest(args);
    if (oom) oomKills++;
    const message = "[vitest-pool]: Worker forks emitted error.";
    writeFileSync(log!, `Error: ${message}\nCaused by: Error: Worker exited unexpectedly\n`);
    const report = args.find(arg => arg.startsWith("--outputFile="))!.slice("--outputFile=".length);
    writeFileSync(report, JSON.stringify({ testResults: [
      { status: "failed", message, assertionResults: [] },
      ...(suiteFailure ? [{ status: "failed", message: "Cannot find module during setup", assertionResults: [] }] : []),
    ] }));
    return 1;
  })).resolves.toBe(1);
  const logs = vi.mocked(console.log).mock.calls.flat();
  expect(logs.includes("[gate worker resource] database: cgroup OOM kill")).toBe(resource);
  expect(logs.includes("[gate failure] Vitest reported a failing test.")).toBe(testFailure);
});

it("starts shared serial beside the clone cluster and selects shared files once", async () => {
  vi.spyOn(unitGroups, "unitGroupProblems").mockReturnValue([]);
  configureCloneCluster();
  const selected = "src/application/admin-purge.integration.test.ts";
  const excluded = "src/application/backup-download.integration.test.ts";
  const singleton = "src/verification/release-update.test.ts";
  vi.stubEnv("GATE_UNIT_PLAN", JSON.stringify({
    coreExcludes: [selected, excluded],
    files: [selected, singleton, "src/application/write-protocol.integration.test.ts"],
    groups: ["write-protocol"],
    recovery: true, performance: true,
  }));
  const observed: Array<{ projects: string[]; exclude: string[] | undefined; filter: string[] }> = [];
  let finishParallel!: () => void;
  const parallelDone = new Promise<void>(resolve => { finishParallel = resolve; });
  const running = runUnitTests([], async args => {
    const { filter, options } = parseCLI(["vitest", "run", ...args]);
    const projects = options.project as string[];
    observed.push({ projects, exclude: options.exclude, filter });
    if (projects.includes("db-isolated")) await parallelDone;
    return vitest(args);
  });
  const early = [...observed];
  finishParallel();
  await expect(running).resolves.toBe(0);
  expect(early.map(call => call.projects)).toEqual([["pure", "db-isolated"], ["serial"], ["serial-write-protocol"]]);
  expect(observed).toHaveLength(4);
  expect(observed).toContainEqual({ projects: ["serial-release-update"], exclude: undefined, filter: [singleton] });
  expect(early[0]?.exclude).toContain(excluded);
  expect(early[1]?.exclude).toContain(excluded);
  expect(early[1]?.exclude).not.toContain(selected);
  expect(early[1]?.filter).toEqual([]);
});

it.each([
  { arch: "x64", platformExcludes: [], skipped: [] },
  // Release preflight stays in both plans. Only its full builder case skips on ARM64.
  { arch: "arm64", platformExcludes: ["src/verification/release-cutover.test.ts"],
    skipped: ["serial-release-cutover"] },
] as const)("prints the complete Linux/$arch project plan without starting Vitest", async ({ arch, platformExcludes, skipped }) => {
  // Vitest applies platform includes when its configuration is loaded.
  vi.resetModules();
  const platform = await import("../../config/test-platform-selection");
  const { platformFileSkips } = platform;
  vi.spyOn(platform, "platformFileSkips").mockImplementation(() => platformFileSkips({ platform: "linux", arch }));
  vi.spyOn(await import("./unit-test-groups"), "unitGroupProblems").mockReturnValue([]);
  const { runUnitTests: planUnitTests } = await import("../../scripts/dev/unit-test-runner");
  const { default: config } = await import("../../config/vitest.config");
  configureCloneCluster();
  await expect(planUnitTests(["--plan"], vitest)).resolves.toBe(0);
  expect(vitest).not.toHaveBeenCalled();
  const plan = JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0]);
  const cutover = skipped.length ? [] : ["serial-release-cutover"];
  expect(plan.parallelProjects).toEqual([["pure", "db-isolated"]]);
  expect(plan.overlap).toBe(true);
  expect(plan.concurrent.map((job: { name: string }) => job.name)).toEqual([
    "serial", "serial-deploy-cutover", "serial-deploy-scripts", "serial-deploy-entra",
    "serial-gate-wrapper", "serial-release-update", "serial-integrity-audit", "serial-write-protocol",
    "serial-integrity-audit-guards", "serial-gate-operations", ...cutover, "serial-restore-drill", "serial-task-cleanup",
  ]);
  expect(plan.skipped).toEqual(skipped);

  const projects = config.test!.projects as { test: { name: string; include: string[] } }[];
  const declared = {
    pure: groupConfig.parallel, "db-isolated": groupConfig.dbIsolated,
    ...Object.fromEntries(Object.entries(groupConfig.serialGroups).map(([name, group]) => [`serial-${name}`, group.files])),
  };
  const assigned = new Set([...Object.values(declared).flat(), ...performance.files]);
  const sharedSerial = globSync("src/**/*.test.ts").filter(file => !assigned.has(file));
  const expectedFiles: Record<string, string[]> = { ...declared, serial: sharedSerial };
  const unavailable = new Set<string>(platformExcludes);
  const resolveJobs = (jobs: unitGroups.UnitGroupInvocation[]) => jobs.flatMap(job => {
    const { filter, options } = parseCLI(["vitest", "run", ...job.arguments]);
    return job.projects.map(project => {
      const files = projects.find(entry => entry.test.name === project)!.test.include;
      return [project, files.filter(file =>
        !(options.exclude ?? []).includes(file) && (!filter.length || filter.includes(file))).sort()];
    });
  });
  expect(resolveJobs([plan.parallel, ...plan.concurrent])).toEqual([
    "pure", "db-isolated", ...plan.concurrent.map((job: { name: string }) => job.name),
  ].map(project => [project, expectedFiles[project]!.filter(file => !unavailable.has(file)).sort()]));
  expect(plan.quiet).toEqual([{ name: "f19", projects: ["serial"], arguments: performance.files }]);
  expect(resolveJobs(plan.quiet)).toEqual([["serial", [...performance.files].sort()]]);
});

it("refuses a unit group guard failure even when the tooling suite is excluded", async () => {
  vi.spyOn(unitGroups, "unitGroupProblems").mockReturnValue(["fixture: unit group guard failed"]);

  await expect(runUnitTests(["--exclude", "src/verification/unit-test-groups.test.ts"], vitest))
    .rejects.toThrow("fixture: unit group guard failed");
  expect(vitest).not.toHaveBeenCalled();
});

it.each([
  ["--no-coverage", "--no-reporter", "--output-file=combined.json"],
  ["--reporter=default", "--reporter", "json", "--output-file.json", "combined.json"],
].map(args => [args]))("writes one combined JSON report for %j", async args => {
  vi.spyOn(unitGroups, "unitGroupProblems").mockReturnValue([]);
  vi.stubEnv("SCOPESIGMA_CHECK_UNIT_TIMINGS", "1");
  // The gate exports its own report path; this test reads the default one.
  vi.stubEnv("SCOPESIGMA_UNIT_TIMING_REPORT", join(directory, "unit-timings.json"));
  const target = join(directory, "combined.json");
  await expect(runUnitTests(args.map(arg => arg.replace("combined.json", target)), vitest)).resolves.toBe(0);
  const calls = vitest.mock.calls.map(([args]) => args);
  expect(calls.length).toBeGreaterThan(1);
  const childReports = calls.map(args => parseCLI(["vitest", "run", ...args]).options.outputFile);
  expect(new Set(childReports).size).toBe(calls.length);
  expect(childReports).not.toContain(target);
  for (const args of calls) {
    expect(args).not.toContain("--no-coverage");
    expect(args).not.toContain("--no-reporter");
    expect(args.filter(arg => arg.startsWith("--reporter"))).toEqual(["--reporter=default", "--reporter=json"]);
  }
  const combined = JSON.parse(readFileSync(target, "utf8"));
  expect(combined).toMatchObject({ success: true, numTotalTests: calls.length, numPassedTests: calls.length });
  expect(combined.testResults).toHaveLength(calls.length);
  const timings = JSON.parse(readFileSync(join(directory, "unit-timings.json"), "utf8"));
  expect(timings.unit).toMatchObject({ durationMs: combined.durationMs, baselineMs: 200_000, flagged: false });
});

it("returns 1 when a grouped Vitest child exits nonzero", async () => {
  vi.spyOn(unitGroups, "unitGroupProblems").mockReturnValue([]);
  const failingReport = `--outputFile=${join(directory, "f19.json")}`;

  await expect(runUnitTests([], async args => {
    await vitest(args);
    return args.includes(failingReport) ? 2 : 0;
  })).resolves.toBe(1);
});

it("keeps the shared group behind clone cleanup, bounds overlap and isolates the results cache", async () => {
  vi.stubEnv("SCOPESIGMA_UNIT_CPUS", undefined);
  vi.spyOn(unitGroups, "unitGroupProblems").mockReturnValue([]);
  for (const cpus of [4, 6, 10]) {
    availableParallelism.mockReturnValue(cpus);
    let releaseParallel!: () => void;
    const parallelDone = new Promise<void>(done => { releaseParallel = done; });
    const started: string[] = [];
    const whileParallel: string[] = [];
    let parallelFinished = false;
    let pureFinished = false;
    let active = 0;
    let peak = 0;
    const running = runUnitTests(["--cache"], async args => {
      const options = parseCLI(["vitest", "run", ...args]).options;
      const name = String(options.outputFile).split("/").at(-1)!.replace(".json", "");
      active++;
      peak = Math.max(peak, active);
      started.push(name);
      try {
        const overlap = cpus >= 6;
        expect(options.cache).toEqual(name === "f19" || (name === "parallel" && !overlap) ? {} : false);
        if (name === "parallel-pure") pureFinished = true;
        else if (name === "parallel" || name === "parallel-db") {
          if (cpus === 6) expect(pureFinished).toBe(true);
          await parallelDone;
          parallelFinished = true;
        } else if (!parallelFinished) whileParallel.push(name);
        if (name === "serial" || name === "f19") expect(parallelFinished).toBe(true);
        return await vitest(args);
      } finally { active--; }
    });
    // Observe the first wave before releasing the clone project.
    if (cpus === 6) {
      await vi.waitFor(() => expect(started).toHaveLength(3));
      expect(started.slice(0, 2)).toEqual(["parallel-pure", "parallel-db"]);
      expect(whileParallel).toEqual([expect.stringMatching(/^serial-(?:integrity-audit(?:-guards)?|write-protocol)$/)]);
    } else {
      expect(started[0]).toBe("parallel");
      expect(started).toHaveLength(cpus === 10 ? 3 : 1);
      expect(whileParallel.every(name => name.startsWith("serial-"))).toBe(true);
    }
    releaseParallel();
    await expect(running).resolves.toBe(0);
    expect(peak).toBeLessThanOrEqual(cpus === 10 ? 3 : 2);
    expect(started.at(-1)).toBe("f19");
  }
});
