import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import contract from "./gate-evidence.json" with { type: "json" };
import type { GateLane } from "./gate-evidence";
import { evaluateCommandEvidence, verificationCommands } from "./command-evidence";
import unitGroups from "../../config/unit-test-groups.json" with { type: "json" };
import { serialGroupAdminVariable, serialGroupHost } from "@/verification/serial-group-protocol";
import { LIVE_PROJECT } from "./live-compose-project";

const mocks = vi.hoisted(() => ({ error: vi.fn(), spawn: vi.fn(), mkdir: vi.fn(), writeFile: vi.fn(), appendFileSync: vi.fn(), readFileSync: vi.fn(), readFile: vi.fn(), availableParallelism: vi.fn(), postgresClient: vi.fn(), fixturePoolMax: undefined as number | undefined, postgres: { connect: vi.fn(), query: vi.fn(), end: vi.fn() } }));
const statfs = vi.hoisted(() => vi.fn());
const runWithPlaywrightArtifacts = vi.hoisted(() => vi.fn());
vi.mock("../../scripts/dev/gate-playwright-artifacts", () => ({ runWithPlaywrightArtifacts }));
vi.mock("node:os", async importOriginal => ({ ...await importOriginal<typeof import("node:os")>(), availableParallelism: mocks.availableParallelism, totalmem: () => 64 * 1024 ** 3 }));
vi.mock("pg", async importOriginal => {
  const pg = await importOriginal<typeof import("pg")>();
  return {
    Client: class { constructor(options: { connectionString: string }) { mocks.postgresClient(new URL(options.connectionString).hostname); return mocks.postgres; } },
    Pool: class extends pg.Pool {
      constructor() { super({ max: mocks.fixturePoolMax }); }
    },
  };
});
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("node:fs", async importOriginal => ({
  ...await importOriginal<typeof import("node:fs")>(),
  appendFileSync: mocks.appendFileSync,
  readFileSync: mocks.readFileSync,
}));
vi.mock("node:fs/promises", () => ({ mkdir: mocks.mkdir, writeFile: mocks.writeFile, readFile: mocks.readFile, statfs }));
const originalExitCode = process.exitCode;
const unitGroupsFile = "config/unit-test-groups.json";
const head = "a".repeat(40);
const budgetFile = "src/application/baseline-sealing.integration.test.ts";
const recoveryWithReport = "pnpm test:recovery --reporter=default --reporter=json --outputFile=reports/m7/lanes/recovery-vitest.json";
const browserProjects = [
  "chromium-fresh-server", "chromium", "chromium-backup", "chromium-guided-tour", "chromium-project-setup",
  "chromium-project-admin", "chromium-project-import", "chromium-project-refresh", "chromium-configured-calculators",
  "chromium-entra-auth", "chromium-staffing",
];
const manifest = () => JSON.parse(mocks.writeFile.mock.calls.find(([file]) => file === "reports/m7/verification-run.json")![1]);
const mockGateConfig = (files: string[]) => {
  mocks.readFileSync.mockImplementation(name => {
    if (name === "/sys/fs/cgroup/memory.max") return String(64 * 1024 ** 3);
    if (String(name).startsWith("/proc/") || String(name).startsWith("/sys/")) return undefined;
    return JSON.stringify({ files, triggers: [] });
  });
  mocks.readFile.mockImplementation(async name => {
    if (name === unitGroupsFile) return JSON.stringify(unitGroups);
    if (name === "reports/m7/lanes/browser-projects.json") return JSON.stringify(browserProjects);
    if (name === "reports/m7/lanes/f19-vitest.json") {
      return JSON.stringify({ testResults: files.map(file => ({ name: file, startTime: 1000, endTime: 1123, status: "passed", assertionResults: [{ status: "passed" }] })) });
    }
    throw new Error(`Unexpected read: ${name}`);
  });
};
const child = (code: number, diagnostic = "diagnostic\n") => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  queueMicrotask(() => {
    child.stdout.end("first\nlast fragment"); child.stderr.end(diagnostic);
    setImmediate(() => child.emit("close", code));
  });
  return child;
};

beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks();
  mocks.availableParallelism.mockReturnValue(6);
  mocks.postgres.query.mockReset().mockResolvedValue({ rows: [{ usable: 290 }] });
  vi.stubEnv("SCOPESIGMA_E2E_WORKERS", undefined);
  vi.stubEnv("SCOPESIGMA_UNIT_CPUS", undefined);
  vi.stubEnv("SCOPESIGMA_COMPOSE_PROJECT", "scopesigma-dev-test");
  for (const [name, database] of [
    ["DATABASE_ADMIN_URL", "postgres"], ["TEST_DATABASE_URL", "unit"],
    ["APP_TEST_DATABASE_URL", "unit"], ["CLEAN_DATABASE_URL", "clean"],
  ] as const) {
    vi.stubEnv(name, `postgresql://admin:secret@postgres:5432/${database}`);
  }
  vi.stubEnv("UNIT_CLONE_DATABASE_ADMIN_URL", "postgresql://admin:secret@unit-db-isolated-postgres:5432/postgres");
  vi.stubEnv("UNIT_CLONE_TEST_DATABASE_URL", "postgresql://admin:secret@unit-db-isolated-postgres:5432/scopesigma_test");
  vi.stubEnv("UNIT_CLONE_APP_TEST_DATABASE_URL", "postgresql://app:secret@unit-db-isolated-postgres:5432/scopesigma_test");
  vi.stubEnv("RECOVERY_SOURCE_ADMIN_URL", "postgresql://admin:secret@recovery-source-postgres:5432/postgres");
  for (const name of ["RECOVERY_TARGET_ADMIN_URL", "RECOVERY_APPLICATION_URL"]) vi.stubEnv(name, "postgresql://app:secret@recovery-test-postgres:5432/postgres");
  vi.stubEnv("VERIFICATION_MILESTONE", "m7");
  vi.stubEnv("GATE_PERFORMANCE_LANE", "");
  vi.stubEnv("GATE_UNIT_EXCLUDES", undefined);
  vi.stubEnv("GATE_LANES", undefined);
  vi.stubEnv("BACKUP_DIRECTORY", "/tmp/synthetic/backups");
  statfs.mockResolvedValue({ bavail: 16n, bsize: 1024n ** 3n });
  vi.stubEnv("GATE_F19_MODE", undefined);
  vi.stubEnv("GATE_EXPORT_DIRECTORY", undefined);
  for (const name of ["GATE_PROFILE_JSON", "GATE_LOWEST_WORKERS", "GATE_MEASURE_WORKERS", "GATE_WORKER_CEILINGS", "GATE_RETRY_LIMIT"]) {
    vi.stubEnv(name, undefined);
  }
  vi.stubEnv("SOURCE_TREE", undefined);
  vi.stubEnv("SOURCE_REVISION", head);
  for (const name of ["integrity-audit", "integrity-audit-guards", "write-protocol"]) {
    vi.stubEnv(serialGroupAdminVariable(name), `postgresql://admin:secret@${serialGroupHost(name)}:5432/postgres`);
  }
  vi.stubEnv("E2E_DATABASE_URL", "postgresql://admin:secret@postgres:5432/browser");
  vi.stubEnv("E2E_FRESH_DATABASE_URL", "postgresql://admin:secret@postgres:5432/browser_fresh");
  vi.stubEnv("E2E_APP_DATABASE_URL", "postgresql://app:secret@postgres:5432/browser");
  vi.stubEnv("E2E_FRESH_APP_DATABASE_URL", "postgresql://app:secret@postgres:5432/browser_fresh");
  vi.stubEnv("PURGE_DB_USER", "purge");
  vi.stubEnv("PURGE_DB_PASSWORD", "purge-secret");
  mockGateConfig([budgetFile]);
  mocks.spawn.mockImplementation(() => child(0));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(mocks.error);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); process.exitCode = originalExitCode; });

it("stops the full gate before starting any lane when backup storage is low", async () => {
  statfs.mockResolvedValue({ bavail: 5n, bsize: 512n * 1024n ** 2n });

  await expect(import("../../scripts/dev/verify")).rejects.toThrow(/low disk.*2\.50 GiB free.*8\.00 GiB required/i);
  expect(statfs).toHaveBeenCalledWith("/tmp/synthetic/backups", { bigint: true });
  expect(mocks.postgresClient).not.toHaveBeenCalled();
  expect(mocks.spawn).not.toHaveBeenCalled();
});

it("accepts exactly 8 GiB from an injected disk reader", async () => {
  const { assertGateBackupSpace } = await import("../../scripts/dev/gate-backup-space");
  const readFreeBytes = async () => 8n * 1024n ** 3n;

  await expect(assertGateBackupSpace("/tmp/synthetic/backups", readFreeBytes)).resolves.toBeUndefined();
});

it("collects evidence for the Playwright command of an exported e2e lane", async () => {
  vi.stubEnv("GATE_LANES", "e2e");
  vi.stubEnv("GATE_EXPORT_DIRECTORY", "/gate-evidence");
  statfs.mockRejectedValueOnce(Object.assign(new Error("Directory does not exist yet"), { code: "ENOENT" }));
  runWithPlaywrightArtifacts.mockImplementation(async (_directory, run) => run("/tmp/synthetic/test-results"));
  mocks.spawn.mockImplementation((_command, args) => child(args[0] === "test:e2e:gate" ? 1 : 0));
  await import("../../scripts/dev/verify");
  expect(statfs).toHaveBeenLastCalledWith("/tmp/synthetic", { bigint: true });
  expect(runWithPlaywrightArtifacts).toHaveBeenCalledExactlyOnceWith("/gate-evidence", expect.any(Function));
  expect(mocks.spawn).toHaveBeenCalledWith("pnpm", ["test:e2e:gate"], expect.objectContaining({
    env: expect.objectContaining({ GATE_PLAYWRIGHT_OUTPUT_DIR: "/tmp/synthetic/test-results" }),
  }));
  expect(manifest().commands.find((row: { command: string }) => row.command === "pnpm test:e2e:gate"))
    .toMatchObject({ status: "FAIL", exitCode: 1 });
});

it("keeps the standalone full browser project list when E2E_GROUPS is empty", async () => {
  vi.stubEnv("E2E_GROUPS", undefined);
  // The full gate passes its worker plan to Vitest, but this test exercises standalone scheduling.
  vi.stubEnv("GATE_WORKER_PLAN", undefined);
  const { createPlaywrightConfig } = await import("../../config/playwright.config");
  const configured = createPlaywrightConfig(true).projects!.map(project => project.name);
  expect(configured).toHaveLength(11);
  vi.stubEnv("E2E_GROUPS", "");
  vi.stubEnv("GATE_UNIT_PLAN", JSON.stringify({ groups: ["write-protocol"], coreExcludes: [], files: [] }));
  await import("../../scripts/dev/verify");

  expect(mocks.spawn.mock.calls.every(([, , { env }]) =>
    !Object.hasOwn(env, "E2E_GROUPS") && !Object.hasOwn(env, "GATE_UNIT_PLAN"))).toBe(true);
  const browser = mocks.spawn.mock.calls.find(([, args]) => args[0] === "test:e2e:gate")!;
  vi.stubEnv("E2E_GROUPS", browser[2].env.E2E_GROUPS);
  expect(createPlaywrightConfig(true).projects!.map(project => project.name)).toEqual(configured);
  expect(manifest().commands.find((row: { command: string }) => row.command === contract.browser.test).browserProjects).toEqual(configured);
});

it("includes path-selected exclusions in the executed and recorded ordinary unit step", async () => {
  vi.stubEnv("GATE_UNIT_EXCLUDES", JSON.stringify(["src/verification/gate-wrapper.test.ts"]));
  await import("../../scripts/dev/verify");
  const argv = ["pnpm", "test", "--exclude", budgetFile, "--exclude", "src/verification/gate-wrapper.test.ts"];
  expect(mocks.spawn.mock.calls.map(([command, args]) => [command, ...args])).toContainEqual(argv);
  expect(manifest().commands.find((row: { command: string }) => row.command === "pnpm test").steps[0].argv).toEqual(argv);
});

it("runs all commands sequentially on four CPUs and records the decision in the M7 manifest", async () => {
  mocks.availableParallelism.mockReturnValue(4);
  vi.stubEnv("SOURCE_DIRTY", "false");
  await import("../../scripts/dev/verify");
  const calls = mocks.spawn.mock.calls.map(([command, args]) => [command, ...args].join(" "));
  for (const command of verificationCommands) {
    expect(calls.some(call => call === command
      || (command === "pnpm test" && call.startsWith("pnpm test --exclude"))
      || (command === "pnpm test:recovery" && call === recoveryWithReport)), command).toBe(true);
  }
  expect(calls).toContain(`pnpm test --exclude ${budgetFile}`);
  expect(calls).toContain(`pnpm exec vitest run --config config/vitest.config.ts --project serial ${budgetFile} --reporter=default --reporter=json --outputFile=reports/m7/lanes/f19-vitest.json`);
  expect(calls).toContain(`${process.execPath} scripts/dev/check-test-budget.mjs --timings reports/m7/lanes/f19-vitest.json config/gate/test-budget-timings.json reports/m7/lanes/f19-timings.json`);
  expect(mocks.spawn).toHaveBeenCalledTimes(verificationCommands.length + 2);
  expect(manifest().commands).toHaveLength(verificationCommands.length);
  expect(manifest().concurrency).toEqual({
    availableCpus: 4,
    playwright: { global: 3, chromium: 2 },
    serialUnitGroups: 1,
    dbIsolatedWorkers: 1,
    overlapUnitWork: false,
    overlapDbWithSerial: false,
    laneMode: "sequential",
    f19: { mode: "serial", cpus: 4, threshold: 8, reason: "CPU and memory budget" },
    reason: expect.stringContaining("cgroup memory budget"),
  });
  expect(vi.mocked(console.log).mock.calls.filter(([line]) => line.startsWith("[gate concurrency]"))).toEqual([
    [expect.stringContaining(manifest().concurrency.reason)],
  ]);
  expect(calls.slice(-6, -2)).toEqual([`pnpm test --exclude ${budgetFile}`, recoveryWithReport, "pnpm build", "pnpm test:e2e:gate"]);
  const gateRecord = { head, sourceRevision: head, performanceLane: manifest().performanceLane };
  expect(evaluateCommandEvidence(manifest(), head, { gateRecord, f19Files: [budgetFile] })).toBe("PASS");
  expect(manifest().commands.find((row: { command: string }) => row.command === "pnpm test").steps[1].performance)
    .toEqual({ ...manifest().concurrency.f19, files: [{ file: budgetFile, durationMs: 123 }] });
  expect(manifest().commands.find((row: { command: string }) => row.command === "pnpm test:recovery")).toEqual({
    command: "pnpm test:recovery", lane: "unit", status: "PASS", exitCode: 0, startedAt: expect.any(String), finishedAt: expect.any(String),
  });
  for (const lane of ["fail-fast", "unit", "e2e", "f19"]) {
    expect(mocks.writeFile).toHaveBeenCalledWith(`reports/m7/lanes/${lane}.log`, "");
    expect(mocks.appendFileSync).toHaveBeenCalledWith(`reports/m7/lanes/${lane}.log`, expect.stringContaining("last fragment\n"));
    expect(console.log).toHaveBeenCalledWith(`[${lane}] first`);
    expect(console.log).toHaveBeenCalledWith(`[${lane}] diagnostic`);
  }
});

it("checks the shared and dedicated PostgreSQL limits independently with 7/7 browser workers", async () => {
  mocks.availableParallelism.mockReturnValue(10);
  mocks.postgres.query.mockReset().mockResolvedValueOnce({ rows: [{ usable: 290 }] })
    .mockImplementation(async () => ({
      rows: [{ usable: mocks.postgresClient.mock.lastCall?.[0] === "unit-db-isolated-postgres" ? 117 : 97 }],
    }));
  vi.stubEnv("GATE_PERFORMANCE_LANE", JSON.stringify({ runs: false, reason: "test fixture" }));
  await import("../../scripts/dev/verify");
  expect(manifest().concurrency.playwright).toEqual({ global: 7, chromium: 7 });
  expect(mocks.postgresClient.mock.calls.flat()).toEqual([
    "postgres", "unit-integrity-audit-postgres", "unit-write-protocol-postgres",
    "unit-integrity-audit-guards-postgres", "unit-db-isolated-postgres", "recovery-source-postgres", "recovery-test-postgres",
  ]);
  for (const [host, planned, usable] of [
    ["postgres", 244, 290], ["unit-integrity-audit-postgres", 12, 97],
    ["unit-integrity-audit-guards-postgres", 12, 97], ["unit-write-protocol-postgres", 30, 97],
    ["unit-db-isolated-postgres", 99, 117], ["recovery-source-postgres", 18, 97], ["recovery-test-postgres", 30, 97],
  ]) {
    expect(console.log).toHaveBeenCalledWith(expect.stringMatching(`host=${host} planned=${planned} .* usable=${usable}`));
  }
});

it("rejects the old PostgreSQL slot budget before starting overlapping gate lanes", async () => {
  mocks.availableParallelism.mockReturnValue(10);
  mocks.postgres.query.mockResolvedValue({ rows: [{ usable: 97 }] });
  await import("../../scripts/dev/verify");
  expect(process.exitCode).toBe(75);
  expect(manifest().resources.resource).toBe("PostgreSQL resource limit");
  expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining("non-reserved slots are configured"));
  expect(manifest().resources.attempts.map((row: { workers: { database: number } }) => row.workers.database)).toEqual([3, 2, 1]);
  expect(mocks.spawn).not.toHaveBeenCalled();
});

it("rejects a dedicated service with insufficient slots on a unit-only shard", async () => {
  vi.stubEnv("GATE_LANES", "unit");
  let query = 0;
  mocks.postgres.query.mockImplementation(async () => ({ rows: [{ usable: ++query % 3 === 0 ? 11 : 290 }] }));
  await import("../../scripts/dev/verify");
  expect(process.exitCode).toBe(75);
  expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining("only 11 non-reserved slots are configured"));
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(mocks.spawn).not.toHaveBeenCalled();
});

it("rejects an unreported PostgreSQL slot limit", async () => {
  mocks.postgres.query.mockResolvedValueOnce({ rows: [] });
  await expect(import("../../scripts/dev/verify")).rejects.toThrow("could not determine usable PostgreSQL connections on postgres");
  expect(mocks.postgres.end).toHaveBeenCalledOnce();
  expect(mocks.spawn).not.toHaveBeenCalled();
});

it.each([
  ["UNIT_SERIAL_INTEGRITY_AUDIT_GUARDS_ADMIN_URL", "postgresql://admin:secret@postgres:5432/postgres"],
  ["UNIT_SERIAL_WRITE_PROTOCOL_ADMIN_URL", "postgresql://admin:secret@unit-write-protocol-postgres:5432/postgres?host=postgres"],
  ["E2E_FRESH_DATABASE_URL", "postgresql://admin:secret@recovery-source-postgres:5432/postgres"],
  ["UNIT_CLONE_APP_TEST_DATABASE_URL", "postgresql://app:secret@postgres:5432/scopesigma_test"],
])("rejects a redirected %s before connecting or starting commands", async (name, value) => {
  vi.stubEnv(name, value);
  await expect(import("../../scripts/dev/verify")).rejects.toThrow(name);
  expect(mocks.postgresClient).not.toHaveBeenCalled();
  expect(mocks.spawn).not.toHaveBeenCalled();
});

it.each([
  ["TEST_DATABASE_URL", "postgresql://admin:secret@postgres:5432/browser", "E2E_DATABASE_URL"],
  ["TEST_DATABASE_URL", "postgresql://admin:secret@postgres:5432/%62rowser", "E2E_DATABASE_URL"],
  ["APP_TEST_DATABASE_URL", "postgresql://app:secret@postgres:5432/browser_fresh", "E2E_FRESH_DATABASE_URL"],
  ["CLEAN_DATABASE_URL", "postgresql://admin:secret@postgres:5432/unit", "TEST_DATABASE_URL"],
  ["E2E_APP_DATABASE_URL", "postgresql://app:secret@postgres:5432/clean", "CLEAN_DATABASE_URL"],
  ["E2E_FRESH_DATABASE_URL", "postgresql://admin:secret@postgres:5432/browser", "E2E_DATABASE_URL"],
  ["CLEAN_DATABASE_URL", "postgresql://admin:secret@postgres:5432/postgres", "CLEAN_DATABASE_URL"],
  ["E2E_FRESH_APP_DATABASE_URL", "postgresql://app:secret@postgres:5432/scopesigma", "E2E_FRESH_APP_DATABASE_URL"],
  ["TEST_DATABASE_URL", "postgresql://admin:secret@postgres/unit", "TEST_DATABASE_URL"],
  ["TEST_DATABASE_URL", "postgresql://admin:secret@postgres:5432/", "TEST_DATABASE_URL"],
  ["TEST_DATABASE_URL", "postgresql://admin:secret@postgres:5432/unit%2Fother", "TEST_DATABASE_URL"],
  ["PGHOST", "another-host", "PGHOST"],
  ["PGHOSTADDR", "127.0.0.1", "PGHOSTADDR"],
  ["PGPORT", "9999", "PGPORT"],
  ["PGSERVICE", "test", "PGSERVICE"],
  ["PGDATABASE", "", "PGDATABASE"],
])("rejects unsafe %s=%s before connecting or starting commands", async (name, value, message) => {
  vi.stubEnv(name, value);
  await expect(import("../../scripts/dev/verify")).rejects.toThrow(message);
  expect(mocks.postgresClient).not.toHaveBeenCalled();
  expect(mocks.spawn).not.toHaveBeenCalled();
});

it.each([
  ["TEST_DATABASE_URL", "browser_backup", "E2E_DATABASE_URL"],
  ["APP_TEST_DATABASE_URL", "browser_backup", "E2E_DATABASE_URL"],
  ["CLEAN_DATABASE_URL", "unit_tpl", "TEST_DATABASE_URL"],
  ["E2E_FRESH_DATABASE_URL", "unit_w3", "TEST_DATABASE_URL"],
  ["E2E_FRESH_APP_DATABASE_URL", "unit_w3", "TEST_DATABASE_URL"],
  ["APP_TEST_DATABASE_URL", "unit_w1", "TEST_DATABASE_URL"],
  ["E2E_APP_DATABASE_URL", "browser_guided_tour", "E2E_DATABASE_URL"],
])("rejects %s using derived database %s before connecting or starting commands", async (name, database, source) => {
  vi.stubEnv(name, `postgresql://test:secret@postgres:5432/${database}`);
  await expect(import("../../scripts/dev/verify")).rejects.toThrow(
    `Verification gate requires ${name} to avoid derived clone database names for ${source}.`,
  );
  expect(mocks.postgresClient).not.toHaveBeenCalled();
  expect(mocks.spawn).not.toHaveBeenCalled();
});

it("uses configured and default pool limits in every service budget", async () => {
  mocks.availableParallelism.mockReturnValue(10);
  mocks.postgres.query.mockReset().mockResolvedValueOnce({ rows: [{ usable: 382 }] })
    .mockImplementation(async () => ({
      rows: [{ usable: mocks.postgresClient.mock.lastCall?.[0] === "unit-db-isolated-postgres" ? 150 : 97 }],
    }));
  vi.doMock("@/db/pool-limits", () => ({
    APPLICATION_POOL_MAX: 11,
    BROWSER_SEED_POOL_MAX: 13,
    DIAGNOSTIC_POOL_MAX: 2,
    PURGE_POOL_MAX: 3,
    WRITE_PROTOCOL_WRITER_POOL_MAX: 9,
    RECALCULATION_PARITY_POOL_MAX: 2,
    MIGRATION_POOL_MAX: 3,
    REFRESH_FIXTURE_POOL_MAX: 4,
    SINGLE_CONNECTION_TEST_POOL_MAX: 2,
    TEST_FIXTURE_POOL_MAX: 6,
  }));
  mocks.fixturePoolMax = 12;
  try {
    await import("../../scripts/dev/verify");
    expect(process.exitCode).toBe(0);
    expect(vi.mocked(console.log).mock.calls.flat().filter(line => line.startsWith("[gate connections]"))).toEqual([
      expect.stringMatching(/host=postgres planned=321 .* f19=78 /),
      expect.stringContaining("host=unit-integrity-audit-postgres planned=15 "),
      expect.stringContaining("host=unit-write-protocol-postgres planned=35 "),
      expect.stringContaining("host=unit-integrity-audit-guards-postgres planned=14 "),
      expect.stringContaining("host=unit-db-isolated-postgres planned=126 "),
      expect.stringContaining("host=recovery-source-postgres planned=22 "),
      expect.stringContaining("host=recovery-test-postgres planned=36 "),
    ]);
  } finally {
    vi.doUnmock("@/db/pool-limits");
    mocks.fixturePoolMax = undefined;
    vi.resetModules();
  }
});

it("fails and records a red recovery step, lets e2e finish and never starts F-19", async () => {
  mocks.spawn.mockImplementation((_command, args: string[]) => child(args[0] === "test:recovery" ? 1 : 0));
  await import("../../scripts/dev/verify");
  const record = manifest();
  expect(process.exitCode).toBe(1);
  expect(record.commands.find((row: { command: string }) => row.command === "pnpm test:recovery")).toMatchObject({ status: "FAIL", exitCode: 1 });
  expect(record.commands.find((row: { command: string }) => row.command === "pnpm build")).toMatchObject({ status: "PASS" });
  expect(record.commands.find((row: { command: string }) => row.command === "pnpm test").steps[1]).toMatchObject({ status: "NOT_RUN", startedAt: null });
  expect(mocks.spawn).toHaveBeenCalledTimes(verificationCommands.length);
});

it.each([false, true])("writes a failed record when spawning fails (synchronous=%s)", async synchronous => {
  mocks.spawn.mockImplementation(() => {
    if (synchronous) throw new Error("ENOENT");
    const failed = new EventEmitter(); queueMicrotask(() => failed.emit("error", new Error("ENOENT"))); return failed;
  });
  await import("../../scripts/dev/verify");
  expect(process.exitCode).toBe(1);
  expect(manifest().commands[0]).toMatchObject({ status: "FAIL", exitCode: null, error: "ENOENT", finishedAt: expect.any(String) });
  expect(manifest().commands.slice(1).every((row: { status: string }) => row.status === "NOT_RUN")).toBe(true);
});

it.each(["SCOPESIGMA_COMPOSE_PROJECT", "RECOVERY_SOURCE_ADMIN_URL", "RECOVERY_TARGET_ADMIN_URL", "RECOVERY_APPLICATION_URL"])("refuses missing %s before spawning any gate command", async name => {
  vi.stubEnv(name, undefined);
  await expect(import("../../scripts/dev/verify")).rejects.toThrow(name);
  expect(mocks.spawn).not.toHaveBeenCalled();
});

it("refuses the live project even with syntactically valid recovery URLs", async () => {
  vi.stubEnv("SCOPESIGMA_COMPOSE_PROJECT", LIVE_PROJECT);
  await expect(import("../../scripts/dev/verify")).rejects.toThrow("SCOPESIGMA_COMPOSE_PROJECT");
  expect(mocks.spawn).not.toHaveBeenCalled();
});


it("refuses an empty F-19 selection and still records every command as NOT_RUN", async () => {
  mockGateConfig([]);
  await expect(import("../../scripts/dev/verify")).rejects.toThrow("No F-19 budget test files");
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(manifest().commands).toHaveLength(verificationCommands.length);
  expect(manifest().commands.every((row: { status: string }) => row.status === "NOT_RUN")).toBe(true);
});


it("gives both e2e commands dedicated logins without changing unit or recovery roles", async () => {
  const unitUrl = new URL(process.env.APP_TEST_DATABASE_URL!).href;
  vi.stubEnv("APP_TEST_DATABASE_URL", unitUrl.replace(/^postgresql:/, "POSTGRESQL:"));
  await import("../../scripts/dev/verify");
  const environmentFor = (script: string) => mocks.spawn.mock.calls.find(([, args]) => args[0] === script)![2].env;
  const browser = environmentFor("test:e2e:gate"), build = environmentFor("build"), unit = environmentFor("test"), recovery = environmentFor("test:recovery");
  expect(unit.SCOPESIGMA_CHECK_UNIT_TIMINGS).toBe("1");
  for (const environment of [browser, unit, recovery]) expect(environment.SCOPESIGMA_FORBID_FOCUSED_TESTS).toBe("1");
  const app = new URL(browser.E2E_APP_DATABASE_URL), fresh = new URL(browser.E2E_FRESH_APP_DATABASE_URL);
  expect(app.username).not.toBe("app");
  expect(app.username).toMatch(/^gate_e2e_app_[0-9a-f]{32}$/);
  expect(fresh.username).toBe(app.username);
  expect(browser.PURGE_DB_USER).toMatch(/^gate_e2e_purge_[0-9a-f]{32}$/);
  expect(browser.PURGE_DB_USER).not.toBe("purge");
  expect(build.E2E_APP_DATABASE_URL).toBe(browser.E2E_APP_DATABASE_URL);
  expect(build.PURGE_DB_USER).toBe(browser.PURGE_DB_USER);
  expect(app.pathname).toBe("/browser"); expect(fresh.pathname).toBe("/browser_fresh");
  expect(app.password).toBe("secret"); expect(browser.PURGE_DB_PASSWORD).toBe("purge-secret");
  for (const environment of [unit, recovery]) {
    expect(new URL(environment.E2E_APP_DATABASE_URL).username).toBe("app");
    expect(environment.PURGE_DB_USER).toBe("purge");
    expect(environment.APP_TEST_DATABASE_URL).toBe(unitUrl);
    expect(environment.RECOVERY_APPLICATION_URL).toBe(process.env.RECOVERY_APPLICATION_URL);
  }
  expect(new URL(process.env.E2E_APP_DATABASE_URL!).username).toBe("app");
  expect(process.env.PURGE_DB_USER).toBe("purge");
});

it("uses configured performance files and records a planned skip without spawning the lane", async () => {
  const performanceLane = { runs: false, reason: "no changed path matches a performance-lane trigger" };
  vi.stubEnv("GATE_PERFORMANCE_LANE", JSON.stringify(performanceLane));
  await import("../../scripts/dev/verify");
  expect(process.exitCode).toBe(0);
  expect(mocks.spawn).toHaveBeenCalledTimes(verificationCommands.length);
  const unit = manifest().commands.find((row: { command: string }) => row.command === "pnpm test");
  expect(unit).toMatchObject({ status: "PASS_WITH_SKIPS", steps: [expect.objectContaining({ argv: ["pnpm", "test", "--exclude", budgetFile] }), expect.objectContaining({ status: "NOT_RUN", reason: performanceLane.reason })] });
  expect(manifest().performanceLane).toEqual(performanceLane);
  expect(unit.steps[1].performance).toBeUndefined();
});

it.each([0, 9])("records all concurrent F-19 files and propagates Vitest exit %s", async code => {
  vi.stubEnv("GATE_LANES", "f19");
  if (code === 0) mocks.availableParallelism.mockReturnValue(10);
  else vi.stubEnv("GATE_F19_MODE", "concurrent");
  const { files } = await import("../../config/gate/performance-lane.json");
  mockGateConfig(files);
  const path = "reports/m7/lanes/f19-vitest.json";
  mocks.readFile.mockImplementation(async name => name === path
    ? JSON.stringify({ testResults: files.map((file, index) => ({
      name: file, startTime: 1000, endTime: 1100 + index, status: index === 0 && code ? "failed" : "passed",
      assertionResults: [{ status: index === 0 && code ? "failed" : "passed" }],
    })) })
    : JSON.stringify(unitGroups));
  // A missing advisory timing report cannot change the Vitest verdict.
  mocks.spawn.mockImplementation(command => child(command === "pnpm" ? code : 2));
  await import("../../scripts/dev/verify");

  expect(mocks.spawn).toHaveBeenCalledTimes(2);
  expect(mocks.spawn.mock.calls[0]![1]).toEqual([
    "exec", "vitest", "run", "--config", "config/vitest-f19.config.ts",
    ...files, "--reporter=default", "--reporter=json", expect.stringContaining(path),
  ]);
  expect(process.exitCode).toBe(code ? 1 : 0);
  const reason = code === 0 ? "CPU and memory budget" : "measurement override";
  expect(manifest().concurrency.f19).toEqual({ mode: "concurrent", cpus: code === 0 ? 10 : 6, threshold: 8, reason });
  const unit = manifest().commands.find((row: { command: string }) => row.command === "pnpm test");
  expect(unit.steps[1]).toMatchObject({
    status: code ? "FAIL" : "PASS", exitCode: code,
    performance: {
      ...manifest().concurrency.f19,
      files: files.map((file, index) => ({ file, durationMs: 100 + index })),
    },
  });
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining(reason));
  expect(mocks.appendFileSync).toHaveBeenCalledWith("reports/m7/lanes/f19.log", "last fragment\n");
});

it.each([
  { scenario: "serial F-19 fork killed", mode: "serial", killed: true, resource: true },
  { scenario: "concurrent F-19 fork killed", mode: "concurrent", killed: true, resource: true },
  { scenario: "full-tier recovery fork killed", mode: undefined, killed: true, resource: true },
  { scenario: "worker exit without a kill", mode: "concurrent", killed: false, resource: false },
  { scenario: "kill counter rising without a worker exit", mode: "concurrent", killed: true, workerExited: false, resource: false },
  { scenario: "a killed fork and a failing assertion", mode: "concurrent", killed: true, resource: false,
    independentFailure: { status: "failed", assertionResults: [{ status: "failed", failureMessages: ["wrong result"] }] } },
  { scenario: "a killed fork and a setup failure", mode: "concurrent", killed: true, resource: false,
    independentFailure: { status: "failed", message: "Cannot find module during setup", assertionResults: [] } },
])("classifies direct Vitest failure for $scenario", async ({ mode, killed, workerExited = true, independentFailure, resource }) => {
  vi.stubEnv("GATE_LANES", mode ? "f19" : "unit");
  vi.stubEnv("GATE_F19_MODE", mode);
  vi.stubEnv("GATE_PROFILE_JSON", '{"schema":1,"overrides":{"database":2}}');
  const resources = await import("../../scripts/dev/gate-resources.mjs");
  let oomKills = 0;
  vi.spyOn(resources, "probeResources").mockImplementation(() => ({
    cpus: 6, limitBytes: 16 * 1024 ** 3, currentBytes: null, oomKills,
    kernelOomKills: null, swapBytes: null, memoryStallUs: null, cpuStallUs: null,
  }));
  const reportName = mode ? "f19-vitest.json" : "recovery-vitest.json";
  const workers: number[] = [];
  mocks.spawn.mockImplementation((_command, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    if (args[0] !== (mode ? "exec" : "test:recovery")) return child(0);
    workers.push(JSON.parse(options.env.GATE_WORKER_PLAN!).dbIsolatedWorkers);
    if (workers.length > 1) return child(0);
    if (killed) oomKills++;
    return child(1, workerExited ? "Error: Worker exited unexpectedly\n" : "Vitest failed\n");
  });
  mocks.readFile.mockImplementation(async file => JSON.stringify(file === `reports/m7/lanes/${reportName}`
    ? { testResults: workers.length > 1 ? [
      { name: budgetFile, startTime: 1000, endTime: 1123, status: "passed", assertionResults: [{ status: "passed" }] },
    ] : [
      ...(workerExited ? [{ name: budgetFile, status: "failed", message: "[vitest-pool]: Worker forks emitted error.", assertionResults: [] }] : []),
      ...(independentFailure ? [independentFailure] : []),
    ] } : unitGroups));

  await import("../../scripts/dev/verify");
  const retried = resource && mode === "concurrent";
  expect(workers).toEqual(retried ? [2, 1] : [2]);
  expect(process.exitCode).toBe(retried ? 0 : resource ? 75 : 1);
  const evidence = manifest().resources;
  const failure = evidence.attempts.find((attempt: { code: number }) => attempt.code === 1);
  expect(failure.oomKills).toBe(killed && workerExited ? 1 : 0);
  expect(failure.resource).toBe(resource ? "cgroup OOM kill" : undefined);
  expect(evidence).toMatchObject({
    retries: retried ? 1 : 0, testFailure: !resource, retryWhole: resource && !retried,
  });
  expect(evidence.resource).toBe(resource && !retried ? "cgroup OOM kill" : undefined);
});

it("requires a fresh container when F-19 reports a worker exit during a browser OOM kill", async () => {
  vi.stubEnv("GATE_LANES", "unit,e2e,f19");
  vi.stubEnv("GATE_PROFILE_JSON", '{"schema":1,"overrides":{"browser":3,"database":2}}');
  const resources = await import("../../scripts/dev/gate-resources.mjs");
  let oomKills = 0;
  vi.spyOn(resources, "probeResources").mockImplementation(() => ({
    cpus: 10, limitBytes: 16 * 1024 ** 3, currentBytes: null, oomKills,
    kernelOomKills: null, swapBytes: null, memoryStallUs: null, cpuStallUs: null,
  }));
  const browser = new EventEmitter();
  let markBrowserStarted!: () => void;
  const browserStarted = new Promise<void>(resolve => { markBrowserStarted = resolve; });
  mocks.spawn.mockImplementation((_command, args: string[]) => {
    if (args[0] === "test:e2e:gate") {
      markBrowserStarted();
      return browser;
    }
    if (args[0] !== "exec") return child(0);
    if (oomKills) return child(1);
    const f19 = Object.assign(new EventEmitter(), { stderr: new PassThrough() });
    void browserStarted.then(() => {
      oomKills++;
      browser.emit("close", null, "SIGKILL");
      f19.stderr.end("Error: Worker exited unexpectedly\n");
      setImmediate(() => f19.emit("close", 1));
    });
    return f19;
  });
  mocks.readFile.mockImplementation(async name => JSON.stringify(name === "reports/m7/lanes/f19-vitest.json"
    ? { testResults: [{ name: budgetFile, status: "failed", message: "[vitest-pool]: Worker forks emitted error.", assertionResults: [] }] }
    : unitGroups));

  await import("../../scripts/dev/verify");

  const evidence = manifest().resources;
  expect(evidence.attempts.filter((attempt: { lane: string }) => attempt.lane === "f19")).toMatchObject([
    { code: 1, oomKills: 1, resource: "cgroup OOM kill", retryWhole: true },
  ]);
  expect(evidence).toMatchObject({ retries: 0, retryWhole: true, testFailure: false });
  expect(evidence.retryKinds).toBeUndefined();
  expect(process.exitCode).toBe(75);
});

it("keeps a Vitest suite setup failure red even when the runner exits 137", async () => {
  vi.stubEnv("GATE_LANES", "f19");
  mocks.availableParallelism.mockReturnValue(10);
  const report = {
    numFailedTestSuites: 1,
    numFailedTests: 0,
    testResults: [{ name: budgetFile, status: "failed", message: "Cannot find module during setup", assertionResults: [] }],
  };
  mocks.readFile.mockImplementation(async name => JSON.stringify(name === "reports/m7/lanes/f19-vitest.json" ? report : unitGroups));
  mocks.spawn.mockImplementation(command => child(command === "pnpm" ? 137 : 0));
  await import("../../scripts/dev/verify");

  expect(process.exitCode).toBe(1);
  expect(manifest().resources).toMatchObject({ testFailure: true, retries: 0 });
  expect(mocks.spawn.mock.calls.filter(([command]) => command === "pnpm")).toHaveLength(1);
});

it.each([
  [1, null, "exited with code 1"],
  [null, "SIGKILL", "terminated by SIGKILL"],
] as const)("logs a silent F-19 timing child failure (%s, %s) without failing the lane", async (code, signal, reason) => {
  vi.stubEnv("GATE_LANES", "f19");
  mocks.spawn.mockImplementation((command, args) => {
    if (command !== process.execPath || args[0] !== "scripts/dev/check-test-budget.mjs") return child(0);
    const silent = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    queueMicrotask(() => {
      silent.stdout.end();
      silent.stderr.end();
      setImmediate(() => silent.emit("close", code, signal));
    });
    return silent;
  });
  await import("../../scripts/dev/verify");

  expect(mocks.appendFileSync).toHaveBeenCalledWith("reports/m7/lanes/f19.log",
    expect.stringContaining(`check-test-budget.mjs ${reason}`));
  expect(process.exitCode).toBe(0);
});

it.each(["serial", "concurrent"])("fails a %s lane when a successful child omits file evidence", async mode => {
  vi.stubEnv("GATE_LANES", "f19");
  vi.stubEnv("GATE_F19_MODE", mode);
  mocks.readFile.mockImplementation(async name => name === "reports/m7/lanes/f19-vitest.json"
    ? JSON.stringify({ testResults: [] })
    : JSON.stringify(unitGroups));
  await import("../../scripts/dev/verify");
  expect(process.exitCode).toBe(1);
  const unit = manifest().commands.find((row: { command: string }) => row.command === "pnpm test");
  expect(unit.steps[1]).toMatchObject({ status: "FAIL", error: expect.stringContaining("F-19 file coverage") });
});

it("runs only assigned lanes and records unassigned work without claiming it passed", async () => {
  vi.stubEnv("GATE_LANES", "unit");
  vi.stubEnv("SOURCE_TREE", "tree");
  vi.stubEnv("SOURCE_DIRTY", "false");
  await import("../../scripts/dev/verify");
  expect(process.exitCode).toBe(0);
  expect(mocks.spawn.mock.calls.map(([command, args]) => [command, ...args].join(" "))).toEqual([`pnpm test --exclude ${budgetFile}`, recoveryWithReport]);
  const shard = JSON.parse(mocks.writeFile.mock.calls.find(([file]) => file === "reports/m7/shard.json")![1]);
  expect(shard).toMatchObject({ schema: "scopesigma-gate-shard/1", sourceTree: "tree", lanes: ["unit"], otherShardLanes: ["fail-fast", "e2e", "f19"], exitCode: 0 });
  expect(shard.record.commands.find((row: { command: string }) => row.command === "pnpm test")).toMatchObject({ status: "NOT_RUN", steps: [expect.objectContaining({ status: "PASS" }), expect.objectContaining({ status: "NOT_RUN" })] });
  expect(shard.record.commands.filter((row: { lane: string }) => row.lane !== "unit").every((row: { status: string }) => row.status === "NOT_RUN")).toBe(true);
});

it.each(["serial", "concurrent"])("reports the skipped assertion in the %s F-19 lane", async mode => {
  vi.stubEnv("GATE_LANES", "f19");
  vi.stubEnv("GATE_F19_MODE", mode);
  mocks.readFile.mockImplementation(async name => name === "reports/m7/lanes/f19-vitest.json"
    ? JSON.stringify({ testResults: [{ name: budgetFile, startTime: 1000, endTime: 1123, status: "passed", assertionResults: [{ status: "pending" }] }] })
    : JSON.stringify(unitGroups));
  await import("../../scripts/dev/verify");
  expect(process.exitCode).toBe(1);
  const unit = manifest().commands.find((row: { command: string }) => row.command === "pnpm test");
  expect(unit.steps[1]).toMatchObject({ status: "FAIL", error: `F-19 file ${budgetFile} has skipped assertions.` });
});

it("uses the contract's lane IDs throughout verification and shard combination", async () => {
  const rename = (lane: string) => `renamed-${lane}`;
  const renamedLanes = Object.keys(contract.lanes).map(rename) as GateLane[];
  const renameKeys = Object.fromEntries(Object.entries(contract.lanes).map(([lane, role]) => [rename(lane), role]));
  const commandLanes = Object.fromEntries(Object.entries(contract.commandLanes).map(([command, lane]) => [command, rename(lane)]));
  const testSteps = Object.fromEntries(Object.entries(contract.testSteps).map(([role, step]) => [role, { ...step, lane: rename(step.lane) }]));
  vi.doMock("./gate-evidence.json", () => ({ default: { ...contract, lanes: renameKeys, commandLanes, testSteps } }));
  try {
    vi.stubEnv("GATE_LANES", renamedLanes.join(","));
    vi.stubEnv("SOURCE_TREE", "tree");
    vi.stubEnv("SOURCE_DIRTY", "false");
    await import("../../scripts/dev/verify");
    const { combineShards } = await import("./gate-shards");
    const shard = JSON.parse(mocks.writeFile.mock.calls.find(([file]) => file === "reports/m7/shard.json")![1]);
    expect(process.exitCode).toBe(0);
    expect(shard).toMatchObject({ lanes: renamedLanes, otherShardLanes: [] });
    for (const lane of renamedLanes) {
      expect(mocks.writeFile).toHaveBeenCalledWith(`reports/m7/lanes/${lane}.log`, "");
      expect(console.log).toHaveBeenCalledWith(`[${lane}] first`);
    }
    const gateRun = { schema: "scopesigma-gate-run/1", tier: "full", head, sourceRevision: head, sourceDirty: "false", result: "PASS",
      commands: [{ command: "pnpm verify", status: "PASS", exitCode: 0, startedAt: shard.record.startedAt, finishedAt: shard.record.generatedAt }] };
    const combined = combineShards({ primary: renamedLanes }, { primary: { ...shard, gateRun } }, head, "tree", [budgetFile]);
    expect(combined.result, combined.errors.join("; ")).toBe("PASS");
    expect(combined.record.commands.find(row => row.command === contract.testCommand)?.steps).toEqual([
      expect.objectContaining(testSteps.unit), expect.objectContaining(testSteps.f19),
    ]);
  } finally {
    vi.doUnmock("./gate-evidence.json");
    vi.resetModules();
  }
});
