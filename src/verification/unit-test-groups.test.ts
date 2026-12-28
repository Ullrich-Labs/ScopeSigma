import { createHmac, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { gateConcurrency, type GateConcurrency } from "./gate-concurrency";
import { afterEach, expect, it, vi } from "vitest";
import type { Vitest, TestSpecification } from "vitest/node";
import UnitTestSequencer from "../../config/unit-test-sequencer";
import durations from "../../config/unit-test-durations.json";
import groups from "../../config/unit-test-groups.json";
import testPlatforms from "../../config/test-platforms.json";
import { platformFileSkips } from "../../config/test-platform-selection";
import performance from "../../config/gate/performance-lane.json";
import slowUnitTests from "../../config/gate/slow-unit-tests.json";
import { dbIsolatedProblems, serialGroupProblems, runBoundedGroups, serialRunPlan, fixtureFileDigest, orderUnitFiles, parallelDatabaseSupport, unitTestGroup } from "./unit-test-groups";
import type { UnitTestGroups } from "./unit-test-groups";
import { referenceClosure } from "./gate-slow-list";
import { LIVE_PROJECT_PREFIX, PRE_CUTOVER_PROJECT_PREFIX } from "./live-compose-project";
// @ts-expect-error JavaScript build tooling has no declaration file.
import { scanSnapshotTree } from "../../scripts/release/build-public-snapshot.mjs";

type Project = { test: { name: string; include: string[]; exclude?: string[]; globalSetup?: string[]; fileParallelism: boolean; pool: string; isolate: boolean; maxWorkers: number; sequence: { groupOrder: number } } };
async function loadProjects(plan?: GateConcurrency): Promise<Project[]> {
  vi.stubEnv("GATE_WORKER_PLAN", plan && JSON.stringify(plan));
  vi.stubEnv("GATE_LOWEST_WORKERS", undefined);
  vi.stubEnv("GATE_MEASURE_WORKERS", undefined);
  vi.resetModules();
  const { default: config } = await import("../../config/vitest.config");
  return config.test!.projects as Project[];
}

afterEach(() => { vi.unstubAllEnvs(); });

const repositoryFiles = () => new Set(["src", "tests", "scripts", "config", "drizzle", "docs"].flatMap(root =>
  readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => `${entry.parentPath}/${entry.name}`)));
// Quality-container Vitest durations in ms, quiet / alongside a pure-project job.
// Full guard 7005 / 5182, write-protocol supplier 1806 / 1916, parity launch
// 3242 / 1910. The former 15 s budget was 2.89× the loaded
// maximum and 2.14× the quiet maximum. Scoped URL-supplier cases use the default
// (local 13 / 19, imported 14 / 16, schema 14 / 17).
// #528: on an Apple Silicon Lima VM (8 vCPUs, slower than the 8-CPU Dell tier) a case that takes
// 1.6 s quiet exceeded 15 s while the browser and database lanes ran, so the budget is 60 s (3.7× that
// observed loaded miss, 37× quiet). The budget applies on every host; a hung case still fails.
const repositoryGuardTimeout = 60_000;
const unitFiles = () => readdirSync("src", { recursive: true }).filter((file): file is string => typeof file === "string" && file.endsWith(".test.ts")).map(file => `src/${file}`);

it("partitions every unit file once and preserves serial isolation within the independent groups", async () => {
  const projects = await loadProjects();
  expect(projects).toHaveLength(15);
  const [parallel, isolated, serial, ...independent] = projects.map(project => project.test);
  expect(parallel).toMatchObject({ name: "pure", fileParallelism: true, pool: "forks", isolate: true, maxWorkers: 3, globalSetup: [], sequence: { groupOrder: 0 } });
  expect(isolated).toMatchObject({ name: "db-isolated", fileParallelism: true, pool: "forks", isolate: true, globalSetup: ["./tests/vitest-db-global-setup.ts"], setupFiles: ["./tests/vitest-db-setup.ts"], sequence: { groupOrder: 1 } });
  expect(serial).toMatchObject({ name: "serial", fileParallelism: false, pool: "forks", isolate: true, maxWorkers: 1, globalSetup: ["./tests/vitest-global-setup.ts"], sequence: { groupOrder: 2 } });
  expect(independent.map(project => project.name)).toEqual(["serial-release-update", "serial-release-cutover", "serial-deploy-scripts", "serial-deploy-entra", "serial-deploy-cutover", "serial-restore-drill", "serial-task-cleanup", "serial-integrity-audit", "serial-write-protocol", "serial-integrity-audit-guards", "serial-gate-wrapper", "serial-gate-operations"]);
  for (const project of independent) expect(project).toMatchObject({ fileParallelism: false, pool: "forks", isolate: true, maxWorkers: 1, globalSetup: ["./tests/vitest-serial-global-setup.ts"], setupFiles: ["./tests/vitest-serial-setup.ts"] });
  expect(parallel!.include).toHaveLength(156);
  expect(new Set(parallel!.include).size).toBe(156);
  expect(unitTestGroup("src/features/scope/workspace-import-menu.test.ts", groups)).toBe("pure");
  const files = unitFiles();
  for (const project of projects) expect(project.test.exclude).toBeUndefined();
  expect(parallel!.include.every(file => files.includes(file))).toBe(true);
  const excluded = new Set(platformFileSkips().map(record => record.file));
  expect(projects.flatMap(project => project.test.include).sort()).toEqual(files.filter(file => !excluded.has(file)).sort());
  expect(unitTestGroup("src/new.integration.test.ts", groups)).toBe("serial");
  expect(unitTestGroup("src/verification/release-update.test.ts", groups)).toBe("serial-release-update");
});

it("records the Linux platform layer without hiding stale classifications or release architecture", () => {
  const files = testPlatforms.files.map(row => row.file);
  expect(new Set(files).size).toBe(files.length);
  const repository = repositoryFiles();
  const allowedRequirements = {
    portable: [undefined],
    rewrite: [undefined, "linux", "linux-x64"],
    "inherently-linux": ["linux", "linux-x64"],
  } as const;
  for (const row of testPlatforms.files) {
    expect(repository.has(row.file), row.file).toBe(true);
    expect(row.reason.trim(), row.file).not.toBe("");
    expect(allowedRequirements[row.class as keyof typeof allowedRequirements], row.file).toContain(row.requires);
  }

  const mac = platformFileSkips({ platform: "darwin", arch: "arm64" });
  expect(mac.map(row => row.file)).toEqual(testPlatforms.files.filter(row => row.class === "inherently-linux").map(row => row.file));
  expect(mac).toContainEqual({
    status: "NOT_RUN", file: "src/verification/gate-wrapper.test.ts", requires: "linux", host: "darwin/arm64",
  });
  expect(platformFileSkips({ platform: "linux", arch: "arm64" }).map(row => row.file)).toEqual([
    "src/verification/release-cutover.test.ts",
  ]);
  expect(platformFileSkips({ platform: "linux", arch: "x64" })).toEqual([]);
});

it.each([false, true])("rejects a parallel file importing database test support (indirect=%s)", indirect => {
  const sources: Record<string, string> = {
    "src/unit.test.ts": `import "${indirect ? "./wrapper" : "../tests/database-support"}";`,
    "src/wrapper.ts": 'export * from "../tests/database-support";',
    "tests/database-support.ts": "export const connect = () => {};",
  };
  expect(parallelDatabaseSupport(new Set(Object.keys(sources)), file => sources[file]!, "src/unit.test.ts")).toEqual(["tests/database-support.ts"]);
});

it("defaults unlisted and new files to serial", () => {
  const groups = { parallel: ["src/pure.test.ts"], dbIsolated: ["src/database.test.ts"] };
  expect(["src/pure.test.ts", "src/database.test.ts", "src/new.integration.test.ts"].map(file => unitTestGroup(file, groups))).toEqual(["pure", "db-isolated", "serial"]);
});

it.each([
  ...["node:fs", "fs", "fs/promises", "node:fs/promises"].flatMap(module => [
    `import { readdir as list } from "${module}"; list("fixtures")`,
    `import * as disk from "${module}"; disk.opendir("fixtures")`,
    `import disk from "${module}"; disk.opendirSync("fixtures")`,
  ]),
  ...["readdir", "readdirSync", "opendir", "opendirSync", "glob", "globSync", "Dir"].map(api => `import disk, { ${api} as directoryApi } from "node:fs";`),
  ...["fast-glob", "globby", "tinyglobby", "glob"].map(module => `import list from "${module}"; list("fixtures/**")`),
  'const list = require("fast-glob"); list("fixtures/**")',
  'const list = await import("tinyglobby")',
  'writeFile(BACKUP_DIRECTORY, data)', 'fs.Dir',
  'import * as disk from "node:fs"; const Directory = disk.promises.Dir',
  'fs.opendir("fixtures")', 'fs.readdirSync("fixtures")',
  'withDatabaseName(url, other)', 'url.pathname = `/${name}`', 'options.database = name',
  ...["DATABASE_ADMIN_URL", "E2E_DATABASE_URL", "E2E_APP_DATABASE_URL", "E2E_FRESH_DATABASE_URL", "E2E_FRESH_APP_DATABASE_URL", "CLEAN_DATABASE_URL", "PGDATABASE", "RECOVERY_SOURCE_ADMIN_URL", "RECOVERY_TARGET_ADMIN_URL", "RECOVERY_APPLICATION_URL", "FUTURE_DATABASE_URL", "BACKUP_DIRECTORY"].map(key => `process.env.${key}`),
  'process.env["DATABASE_ADMIN_URL"]', 'const { CLEAN_DATABASE_URL: url } = process.env',
  'process.env["BACKUP_DIRECTORY"]',
  'const { "BACKUP_DIRECTORY": dir } = process.env',
  'const { ["BACKUP_DIRECTORY"]: dir } = process.env',
  "select pg_terminate_backend(pid)", "select pg_cancel_backend(pid)", "ALTER SYSTEM SET work_mem = '4MB'", "CREATE TABLESPACE shared LOCATION '/disk'", "DROP TABLESPACE shared",
  'writeFile("/tmp/shared.json", data)', 'const destination = "/tmp/shared.json"; writeFile(destination, data)', 'fs.writeFileSync("/tmp/shared.json", data)',
  'import { writeFile as save } from "node:fs/promises"; save("/tmp/shared.json", data)',
  'mkdir(`/tmp/shared-${name}`)',
  "CREATE ROLE login", "ALTER USER login PASSWORD 'x'", "DROP ROLE login",
  "GRANT worker_role TO other_role", "REVOKE worker_role FROM other_role",
  "CREATE DATABASE fixed", "DROP DATABASE fixed", "recreateVerificationDatabase()",
  "provisionApplicationRole(admin, app)", "provisionPurgeRole(admin, purge)",
  'import { spawn } from "node:child_process"', 'import execa from "execa"',
  'spawn("bash", [])', 'execFile("bash", [])', 'fork("worker.js")',
  'new Pool({connectionString: "postgresql://test:secret@postgres/fixed_test"})',
  'new Pool({database: "fixed_test"})', 'url.pathname = "/fixed_test"',
  'const database = "scopesigma_fixed_test"', 'readdirSync("src")', 'readdir("src")',
  'glob("src/**")', 'readTree("src")', 'walkDirectory("src")',
])("rejects serial-only effects hidden in a local helper: %s", source => {
  const sources: Record<string, string> = { "src/candidate.test.ts": 'import "./wrapper"', "src/wrapper.ts": 'export * from "../tests/helper"', "tests/helper.ts": source };
  expect(dbIsolatedProblems({ parallel: [], dbIsolated: ["src/candidate.test.ts"] }, [], new Set(Object.keys(sources)), file => sources[file]!)).toEqual([expect.stringContaining("tests/helper.ts")]);
});

it("rejects duplicate groups, performance budgets, missing files and unresolved helpers", () => {
  const sources: Record<string, string> = { "src/test.test.ts": 'import "./missing"' };
  expect(dbIsolatedProblems({ parallel: ["src/test.test.ts"], dbIsolated: ["src/test.test.ts", "src/test.test.ts", "src/absent.test.ts"] }, ["src/test.test.ts"], new Set(Object.keys(sources)), file => sources[file]!)).toEqual(expect.arrayContaining([
    expect.stringContaining("pure"), expect.stringContaining("performance"), expect.stringContaining("more than once"), expect.stringContaining("does not exist"), expect.stringContaining("cannot resolve"),
  ]));
});

it("accepts isolated SQL and distinguishes object traversal/regex matches from filesystem/subprocess effects", () => {
  const source = 'const walk = (value) => Object.values(value).forEach(walk); /test/.exec("value"); process.env.SCOPESIGMA_TEST; const text = "Dir BACKUP_DIRECTORY DATABASE_ADMIN_URL"; const unrelated = { database: value }; unrelated.database === value; readFile("/tmp/input.json"); new Pool({connectionString: process.env.TEST_DATABASE_URL});';
  expect(dbIsolatedProblems({ parallel: [], dbIsolated: ["src/safe.test.ts"] }, [], new Set(["src/safe.test.ts"]), () => source)).toEqual([]);
});

it("starts clone files by measured duration, with deterministic file shuffling taking precedence when requested", () => {
  const files = ["short", "long", "medium", "unmeasured"];
  const durations = { short: 1, long: 100, medium: 10 };
  expect(orderUnitFiles(files, durations)).toEqual(["long", "medium", "short", "unmeasured"]);
  expect(orderUnitFiles(files, durations, 27401)).toEqual(orderUnitFiles(files, {}, 27401));
  expect(orderUnitFiles(files, durations, 27401)).not.toEqual(orderUnitFiles(files, durations, 27402));
  expect(orderUnitFiles(files, durations, 27401).sort()).toEqual([...files].sort());
  expect(files).toEqual(["short", "long", "medium", "unmeasured"]);
});


// Parser modes are independent of project names. Keep both default-order
// projects and both measured-order paths represented in the wiring tests.
it.each([
  ["boolean", "pure", true, undefined, true, true, false],
  ["files only", "serial", { files: true, tests: false }, undefined, false, true, false],
  ["tests only", "pure", { tests: true }, undefined, true, false, false],
  ["disabled", "serial", false, undefined, false, false, false],
  ["config files", "serial-release-update", undefined, { files: true, tests: false }, false, true, false],
  ["merged config", "serial-integrity-audit", { tests: true }, { files: true, tests: false }, true, true, false],
  ["CLI override", "db-isolated", { files: false }, { files: true, tests: true }, true, false, true],
  ["CLI override", "serial-integrity-audit-guards", { files: false }, { files: true, tests: true }, true, false, true],
] as const)("honors original %s shuffle intent in %s and logs the effective project order once", async (
  _intent, project, cli, configured, normalized, shuffle, measured,
) => {
  const seed = 274401;
  const paths = ["src/verification/restore-drill.test.ts", "src/verification/release-update.test.ts", "src/verification/deploy-scripts.test.ts"];
  const specs = paths.map(moduleId => ({ moduleId: `/app/${moduleId}`, project: { name: project, config: { isolate: true, sequence: { groupOrder: 1 } } } })) as TestSpecification[];
  const log = vi.fn();
  const ctx = {
    config: { root: "/app", sequence: { shuffle: normalized, seed } },
    // Vitest retains CLI input here before converting object shuffle to tests.
    _cliOptions: { sequence: { shuffle: cli } },
    vite: { config: { test: { sequence: { shuffle: configured } } } },
    cache: { getFileTestResults: () => undefined, getFileStats: () => undefined },
    logger: { log },
  } as unknown as Vitest;
  const result = (await new UnitTestSequencer(ctx).sort(specs)).map(spec => spec.moduleId.slice(5));
  const expected = shuffle || measured ? orderUnitFiles(paths, durations.durationMs, shuffle ? seed : undefined) : paths;
  expect(result).toEqual(expected);
  expect(log.mock.calls).toEqual(shuffle ? [[`[${project} shuffle] seed=${seed} order=${expected.join(",")}`]] : []);
});

it("refuses a database consumer hidden behind a helper in a subprocess-only serial group", () => {
  const sources: Record<string, string> = {
    "src/candidate.test.ts": 'import "./wrapper"',
    "src/wrapper.ts": 'export * from "../tests/helper"',
    "tests/helper.ts": 'import { Pool } from "pg"; new Pool({ connectionString: process.env.TEST_DATABASE_URL })',
  };
  expect(serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { scripts: { resource: "process", files: ["src/candidate.test.ts"] } } }, [], new Set(Object.keys(sources)), file => sources[file]!)).toEqual(expect.arrayContaining([expect.stringContaining("database") ]));
});


it.each([
  'process.env.TEST_DATABASE_URL', 'process.env["DATABASE_ADMIN_URL"]', 'process.env.UNIT_SERIAL_WRITE_PROTOCOL_ADMIN_URL',
  'const { CLEAN_DATABASE_URL } = process.env',
  'client.query("ALTER SYSTEM SET work_mem = \'4MB\'")',
  'client.query("select pg_terminate_backend(42)")',
  'writeFile("/tmp/shared.json", data)',
  'import { writeFile as save } from "node:fs/promises"; save("/tmp/shared.json", data)',
])("refuses shared resources hidden behind a subprocess helper: %s", source => {
  const sources: Record<string, string> = { "src/candidate.test.ts": 'import "./wrapper"', "src/wrapper.ts": 'export * from "../tests/helper"', "tests/helper.ts": source };
  expect(serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { scripts: { resource: "process", files: ["src/candidate.test.ts"] } } }, [], new Set(Object.keys(sources)), file => sources[file]!)).toEqual(expect.arrayContaining([expect.stringContaining("tests/helper.ts")]));
});


it("uses the detected CPU budget for the standalone database-isolated Vitest pool", async () => {
  const projects = await loadProjects();
  expect(projects.find(project => project.test.name === "db-isolated")?.test.maxWorkers)
    .toBe(gateConcurrency(availableParallelism()).dbIsolatedWorkers);
});

it.each([
  [2, 1, 2],
  [1, 2, 1],
  [4, 3, 3],
])("applies %i serial groups and %i DB workers from the gate plan with a pure cap of %i", async (serialUnitGroups, dbIsolatedWorkers, pureWorkers) => {
  const projects = await loadProjects({ ...gateConcurrency(12), serialUnitGroups, dbIsolatedWorkers });
  expect(projects.find(project => project.test.name === "pure")?.test.maxWorkers).toBe(pureWorkers);
  expect(projects.find(project => project.test.name === "db-isolated")?.test.maxWorkers).toBe(dbIsolatedWorkers);
});

it("runs at most the allowed number of groups and waits for failed groups too", async () => {
  let active = 0, peak = 0;
  const finished: string[] = [];
  const result = await runBoundedGroups(["a", "b", "c", "d"], 2, async name => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 5));
    finished.push(name); --active;
    return name === "b" ? 1 : 0;
  });
  expect(peak).toBe(2);
  expect(active).toBe(0);
  expect(finished.sort()).toEqual(["a", "b", "c", "d"]);
  expect(result).toEqual([0, 1, 0, 0]);
});


it("keeps independent serial groups within their reviewed resource capabilities", () => {
  const files = repositoryFiles();
  expect(serialGroupProblems(groups, performance.files, files, file => readFileSync(file, "utf8"))).toEqual([]);
  // The runner must stay outside every file binding (see "keeps unrelated script edits...").
  const bound = Object.values(groups.serialGroups ?? {}).flatMap(group => Object.keys((group as { fixtureRoots?: Record<string, string> }).fixtureRoots ?? {}));
  expect(bound).not.toContain("scripts/dev/run-unit-tests.ts");
}, repositoryGuardTimeout);

it("allows snapshot-omitted private fixtures to be absent in public exports while keeping private enforcement strict", () => {
  const files = repositoryFiles();
  const omittedPolicy = "config/gate/former-names.json";
  const publicFiles = new Set([...files].filter(file => file !== omittedPolicy));
  const read = (file: string) => readFileSync(file, "utf8");
  // Scoped to the omitted policy: the whole-repository check is the serial-group isolation test above.
  const omissionProblems = serialGroupProblems(groups, performance.files, publicFiles, read).filter(problem => problem.includes(omittedPolicy));
  expect(omissionProblems).toEqual([]);
  const missingRetained = new Set([...publicFiles].filter(file => file !== "config/gate/shards.json"));
  expect(serialGroupProblems(groups, performance.files, missingRetained, read)).toEqual(
    expect.arrayContaining([expect.stringContaining("missing fixture config/gate/shards.json")]),
  );
}, repositoryGuardTimeout);

// Private checkouts only: the public export omits the policy, so there is no drift to detect there.
it.skipIf(!existsSync("config/gate/former-names.json"))("keeps the private former-names policy fixture pinned", () => {
  const files = repositoryFiles();
  const omittedPolicy = "config/gate/former-names.json";
  const read = (file: string) => file === omittedPolicy ? "{}" : readFileSync(file, "utf8");
  expect(serialGroupProblems(groups, performance.files, files, read)).toEqual(
    [expect.stringContaining(`fixture isolation review required for ${omittedPolicy}`)],
  );
}, repositoryGuardTimeout);

// #725: the public-snapshot builder replaces the live Compose project prefix (both cutover forms, any case)
// with `scopesigma-site` in every retained text file and re-pins rewritten fixtures. Tests read the prefix
// from the deploy library, so the export leaves them (and the guard's review digests) unchanged.
const publicSiteName = "scopesigma-site";
const exportRewrite = (text: string) => [LIVE_PROJECT_PREFIX, PRE_CUTOVER_PROJECT_PREFIX].reduce((value, literal) =>
  value.replace(new RegExp(literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), publicSiteName), text);
const helperFile = "src/verification/live-compose-project.ts";

// A public export has already replaced the prefix with the public name, which tests may name themselves.
it.skipIf(LIVE_PROJECT_PREFIX === publicSiteName)("keeps test sources free of the live Compose project prefix the public export rewrites", () => {
  const rewritten = [...repositoryFiles()].filter(file => /^(src|tests)\//.test(file)).filter(file => {
    const bytes = readFileSync(file);
    if (bytes.includes(0)) return false;
    const text = bytes.toString("utf8");
    return exportRewrite(text) !== text;
  });
  expect(rewritten).toEqual([]);
});

// Build the export of the code and configuration with the production builder and a stand-in private input
// whose substituted prefix is the real one, then run both guard cases on the exported files only.
// Records under docs/ are left out (their keyed source-value redactions need the private salt), except
// the fixture inputs the serial groups pin. Inside a public export the prefix is already public: skip.
function buildPublicExport() {
  const root = mkdtempSync(path.join(tmpdir(), "export-guards-")), tree = path.join(root, "tree"), out = path.join(root, "out");
  mkdirSync(out);
  const pinnedRecords = new Set(Object.values(groups.serialGroups as Record<string, { fixtureRoots?: Record<string, string> }>)
    .flatMap(group => Object.keys(group.fixtureRoots ?? {})).filter(file => file.startsWith("docs/")));
  for (const file of repositoryFiles()) {
    if (file.startsWith("docs/") && !pinnedRecords.has(file)) continue;
    mkdirSync(path.dirname(path.join(tree, file)), { recursive: true });
    copyFileSync(file, path.join(tree, file));
  }
  // Random stand-ins: the builder refuses them wherever they appear, including in this file's own text.
  const salt = `salt-${randomUUID()}`, nonce = randomUUID().slice(0, 8);
  const values: Record<string, string> = { "host-prefix": PRE_CUTOVER_PROJECT_PREFIX, "device-label": `device-${nonce}`, "old-repository": `owner-${nonce}/repo-${nonce}`, "former-handle": `handle-${nonce}` };
  const actions: Record<string, string> = { "host-prefix": "substitute", "device-label": "refuse-device", "old-repository": "private-repository", "former-handle": "refuse" };
  writeFileSync(path.join(tree, "config/public-snapshot/private-identifiers.json"), JSON.stringify(Object.entries(values).map(([id, value]) =>
    ({ id, category: id, hmacSha256: createHmac("sha256", salt).update(value.toLowerCase()).digest("hex"), action: actions[id] }))));
  // Keyed redactions and refused tokens need the private salt and target omitted records; keep the plain
  // allowances for the records this tree retains.
  const sourceValues = path.join(tree, "config/public-snapshot/source-values.json");
  if (existsSync(sourceValues)) {
    const policy = JSON.parse(readFileSync(sourceValues, "utf8")) as { allowed?: { file: string }[] };
    writeFileSync(sourceValues, JSON.stringify({ allowed: (policy.allowed ?? []).filter(entry => existsSync(path.join(tree, entry.file))) }));
  }
  const privateInput = path.join(root, "private.json");
  writeFileSync(privateInput, JSON.stringify({ salt, ...values }), { mode: 0o600 });
  scanSnapshotTree(tree, { source: tree, out, publicRepo: "example/public", privateInput });
  return { root, tree };
}

it.skipIf(LIVE_PROJECT_PREFIX === publicSiteName)("keeps both serial-group guard cases passing inside a built public export", () => {
  const { root, tree } = buildPublicExport();
  try {
    const exported = (file: string) => path.join(tree, file);
    const read = (file: string) => readFileSync(exported(file), "utf8");
    const files = new Set(["src", "tests", "scripts", "config", "drizzle", "docs"].filter(dir => existsSync(exported(dir))).flatMap(dir =>
      readdirSync(exported(dir), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
        .map(entry => path.relative(tree, path.join(entry.parentPath, entry.name)))));
    // The export carries the helper, rewrites the prefix in its one source and leaves every test source unchanged.
    expect(files.has(helperFile)).toBe(true);
    expect(read("scripts/ops/deploy/lib.sh")).toMatch(new RegExp(`^DEPLOY_PRODUCTION_IMAGE_PREFIX=${publicSiteName}$`, "m"));
    expect([...files].filter(file => /^(src|tests)\//.test(file) && !readFileSync(exported(file)).equals(readFileSync(file)))).toEqual([]);
    const exportedGroups = JSON.parse(read("config/unit-test-groups.json")) as UnitTestGroups;
    const exportedPerformance = JSON.parse(read("config/gate/performance-lane.json")) as { files: string[] };
    expect(serialGroupProblems(exportedGroups, exportedPerformance.files, files, read)).toEqual([]);
    const file = "src/verification/task-cleanup.test.ts";
    const group = { ...exportedGroups.serialGroups!["task-cleanup"]!, files: [file] };
    // Scoped like the private case: the test file, its helper and its fixture bindings, all from the export.
    const scope = new Set([file, helperFile, ...Object.keys(group.fixtureRoots ?? {})].filter(name => files.has(name)));
    const check = (candidate: string) => serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { "task-cleanup": group } }, [], scope,
      name => name === file ? candidate : read(name));
    expect(check(read(file))).toEqual([]);
    expect(check(read(file) + '\ngit(["status"], "/tmp/unreviewed-checkout");\n'))
      .toContainEqual(expect.stringContaining("expected a finite immutable argument list"));
  } finally { rmSync(root, { recursive: true, force: true }); }
}, repositoryGuardTimeout * 2);

it("refuses unreviewed and changed opaque subprocess fixtures", () => {
  const sources: Record<string, string> = { "src/candidate.test.ts": 'spawn("bash", ["tests/script.sh"])', "tests/script.sh": "mktemp -d" };
  const files = new Set(Object.keys(sources)), read = (file: string) => sources[file]!;
  const group = { resource: "process", files: ["src/candidate.test.ts"] };
  expect(serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { scripts: group } }, [], files, read)).toEqual([expect.stringContaining("unreviewed")]);
  const reviewed = { ...group, fixtureRoots: { "tests/script.sh": fixtureFileDigest(read("tests/script.sh")) } };
  expect(serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { scripts: reviewed } }, [], files, read)).toEqual([]);
  sources["tests/script.sh"] = "psql shared_database";
  expect(serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { scripts: reviewed } }, [], files, read)).toEqual([expect.stringContaining("isolation review required")]);
});

it("refuses overlaps, performance files, unknown resources and missing helpers in serial groups", () => {
  const sources = { "src/test.test.ts": 'export * from "./missing"' };
  expect(serialGroupProblems({ parallel: ["src/test.test.ts"], dbIsolated: [], serialGroups: { scripts: { resource: "unknown", files: ["src/test.test.ts", "src/absent.test.ts"] } } }, ["src/test.test.ts"], new Set(Object.keys(sources)), () => sources["src/test.test.ts"])).toEqual(expect.arrayContaining([
    expect.stringContaining("unknown resource"), expect.stringContaining("another group"), expect.stringContaining("performance"), expect.stringContaining("does not exist"), expect.stringContaining("cannot resolve"),
  ]));
});

it("isolates database URLs, roles, temporary and backup paths before cluster test imports", async () => {
  const { serialGroupEnvironment } = await import("../../tests/serial-group-resources");
  const original = {
    TEST_DATABASE_URL: "postgresql://owner:fixture@postgres:5432/scopesigma_test",
    APP_TEST_DATABASE_URL: "postgresql://app:fixture@postgres:5432/scopesigma_test",
    DATABASE_ADMIN_URL: "postgresql://owner:fixture@postgres:5432/postgres",
    E2E_DATABASE_URL: "postgresql://owner:fixture@postgres:5432/scopesigma_e2e",
    UNIT_SERIAL_INTEGRITY_AUDIT_ADMIN_URL: "postgresql://owner:fixture@unit-integrity-audit-postgres:5432/postgres",
    PURGE_DB_USER: "purge", PURGE_DB_PASSWORD: "fixture-purge",
  };
  const { environment, removed } = serialGroupEnvironment("integrity-audit", "cluster", original, "/tmp/group-unique");
  for (const key of ["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL", "DATABASE_URL", "APPLICATION_DATABASE_URL", "PURGE_DATABASE_URL"]) {
    const url = new URL(environment[key]!);
    expect(url.hostname).toBe("unit-integrity-audit-postgres");
    expect(url.pathname).toBe("/scopesigma_test_integrity_audit");
  }
  expect(new URL(environment.APP_TEST_DATABASE_URL!).username).toBe("app_integrity_audit");
  expect(new URL(environment.PURGE_DATABASE_URL!).username).toBe("purge_integrity_audit");
  expect(environment.BACKUP_DIRECTORY).toBe("/tmp/group-unique/backups");
  expect(environment.TMPDIR).toBe("/tmp/group-unique");
  expect(environment.PYTHONDONTWRITEBYTECODE).toBe("1");
  expect(removed).toEqual(expect.arrayContaining(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL", "DATABASE_ADMIN_URL", "E2E_DATABASE_URL"]));
  expect(serialGroupEnvironment("scripts", "process", original, "/tmp/scripts-unique").environment).toEqual({ TMPDIR: "/tmp/scripts-unique", TMP: "/tmp/scripts-unique", TEMP: "/tmp/scripts-unique", BACKUP_DIRECTORY: "/tmp/scripts-unique/backups", PYTHONDONTWRITEBYTECODE: "1" });
  expect(() => serialGroupEnvironment("write-protocol", "cluster", original, "/tmp/write-unique")).toThrow("UNIT_SERIAL_WRITE_PROTOCOL_ADMIN_URL");
  expect(() => serialGroupEnvironment("integrity-audit", "cluster", { ...original, UNIT_SERIAL_INTEGRITY_AUDIT_ADMIN_URL: original.DATABASE_ADMIN_URL }, "/tmp/audit-unique")).toThrow("UNIT_SERIAL_INTEGRITY_AUDIT_ADMIN_URL");
  expect(() => serialGroupEnvironment("integrity-audit", "cluster", { ...original, TEST_DATABASE_URL: original.TEST_DATABASE_URL.replace(":5432", "") }, "/tmp/audit-unique")).toThrow("TEST_DATABASE_URL");
  expect(() => serialGroupEnvironment("integrity-audit", "cluster", { ...original, PGHOSTADDR: "127.0.0.1" }, "/tmp/audit-unique")).toThrow("PGHOSTADDR");
  expect(original.TEST_DATABASE_URL).toBe("postgresql://owner:fixture@postgres:5432/scopesigma_test");
});

it("strips shared database role credentials from process groups", async () => {
  const { serialGroupEnvironment } = await import("../../tests/serial-group-resources");
  const credentials = {
    APP_DB_USER: "app", APP_DB_PASSWORD: "fixture-app",
    ADMIN_DB_USER: "admin", ADMIN_DB_PASSWORD: "fixture-admin",
    POSTGRES_USER: "owner", POSTGRES_PASSWORD: "fixture-owner",
    PURGE_DB_USER: "purge", PURGE_DB_PASSWORD: "fixture-purge",
  };
  const { environment, removed } = serialGroupEnvironment("scripts", "process", credentials, "/tmp/scripts-unique");
  expect(removed).toEqual(Object.keys(credentials));
  for (const key of Object.keys(credentials)) expect(environment).not.toHaveProperty(key);
});

it.each([
  'import { Pool } from "pg"; new Pool({ connectionString: "postgresql://owner:fixture@postgres/shared" })',
  'import { Pool } from "pg"; const connection = "postgresql://owner:fixture@postgres/shared"; new Pool({ connectionString: connection })',
  'import { Pool } from "pg"; const options = { host: "postgres", database: "shared" }; new Pool(options)',
  'import { Pool as Connection } from "pg"; new Connection({ host: "postgres", database: "shared" })',
  'process.env.E2E_DATABASE_URL',
  'process.env.UNIT_SERIAL_WRITE_PROTOCOL_ADMIN_URL',
  'writeFile("/backups/shared.json", data)',
])("refuses escaping the dedicated cluster through a helper: %s", source => {
  const sources: Record<string, string> = { "src/candidate.test.ts": 'export * from "../tests/helper"', "tests/helper.ts": source };
  expect(serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { audit: { resource: "cluster", files: ["src/candidate.test.ts"] } } }, [], new Set(Object.keys(sources)), file => sources[file]!)).toEqual(expect.arrayContaining([expect.stringContaining("tests/helper.ts")]));
});


function candidateSerialProblems(resource: "process" | "cluster", source: string, file = "src/candidate.test.ts", name = "audit") {
  const test = file.endsWith(".test.ts") ? file : "src/candidate.test.ts";
  const sources: Record<string, string> = { [test]: `export * from "../${file.replace(/\.ts$/, "")}"`, [file]: source };
  return fixtureSerialProblems(resource, sources, test, name);
}

function fixtureSerialProblems(resource: "process" | "cluster", sources: Record<string, string>, test = "src/candidate.test.ts", name = "audit") {
  return serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { [name]: { resource, files: [test] } } }, [], new Set(Object.keys(sources)), dependency => sources[dependency]!);
}

// Process groups reject the pg import regardless of options. Only cluster
// groups need to inspect the options passed to pg constructors.
it.each([
  'new Pool(process.env.TEST_DATABASE_URL)',
  'new Client(process.env.TEST_DATABASE_URL)',
  'new Pool("postgresql://unit-audit-postgres:5432/fixture")',
  'new Client("postgresql://unit-audit-postgres:5432/fixture")',
])("refuses non-object pg options in a cluster group: %s", source => {
  expect(candidateSerialProblems("cluster", 'import { Client, Pool } from "pg"; ' + source))
    .toContain("audit: src/candidate.test.ts: fixed database connection at line 1 in src/candidate.test.ts");
});

const namedPgReexport = [
  ['import { Connection } from "./wrapper"; new Connection({ host: "postgres" })',
    'export { Client as Connection } from "pg"'],
  ['import { driver } from "./wrapper"; new driver.Pool({ host: "postgres" })',
    'export * as driver from "pg"'],
] as const;

it.each(namedPgReexport)("refuses pg constructors from re-exported wrappers in a process group: %s (%s)", (source, wrapper) => {
  expect(fixtureSerialProblems("process", {
    "src/candidate.test.ts": source,
    "src/wrapper.ts": wrapper,
  })).toContain("audit: src/candidate.test.ts: database consumer in src/wrapper.ts");
});

it.each([
  ...namedPgReexport,
  ['import { Connection } from "./wrapper"; new Connection({ host: "postgres" })',
    'export * from "./leaf"'],
  ['import Connection from "./wrapper"; new Connection({ host: "postgres" })',
    'import { Client } from "pg"; export default Client'],
  ['const { Connection } = require("./wrapper.cjs"); new Connection({ host: "postgres" })',
    'const { Client } = require("pg"); module.exports = { Connection: Client }'],
  ['const Connection = require("./wrapper.cjs"); new Connection({ host: "postgres" })',
    'module.exports = require("pg").Client'],
] as const)("refuses pg constructors from re-exported wrappers in a cluster group: %s (%s)", (source, wrapper) => {
  const sources = {
    "src/candidate.test.ts": source, [source.includes("wrapper.cjs") ? "src/wrapper.cjs" : "src/wrapper.ts"]: wrapper,
    "src/leaf.ts": 'import { Pool } from "pg"; export const Connection = Pool',
  };
  expect(fixtureSerialProblems("cluster", sources).join("\n"))
    .toContain("unverified database connection at line 1 in src/candidate.test.ts");
});

it.each([
  ['spawnSync(getExecutable(), ["./entry.mjs"], { cwd: "scripts" })', "executable"],
  ['spawnSync("/opt/runtime/bin/node", ["./entry.mjs"], { cwd: "scripts" })', "executable"],
  ['spawnSync(process.execPath, argv, { cwd: "scripts" })', "argument list", 'const argv = ["./entry.mjs"]; argv[0] = getEntry();'],
  ['spawnSync(process.execPath, argv, { cwd: "scripts" })', "argument list", 'const argv = ["./entry.mjs"]; argv.splice(0, 1, getEntry());'],
  ['spawnSync(process.execPath, ["./entry.mjs", ...unknownArgs], { cwd: "scripts" })', "argument list"],
  ['cp["spawn" + "Sync"](process.execPath, ["./entry.mjs"])', "subprocess binding"],
  ['fork("scripts/entry.mjs", [], { execArgv: getFlags() })', "execArgv"],
  ['fork("scripts/entry.mjs", [], { execArgv: ["-r", "./scripts/missing.cjs"] })', "missing repository file scripts/missing.cjs"],
  ['spawnSync(process.execPath, ["scripts/entry.mjs"], { env: { NODE_OPTIONS: getFlags() } })', "NODE_OPTIONS"],
])("refuses unresolved launch input in a cluster group: %s", (call, reason, setup = "") => {
  const source = `import * as cp from "node:child_process"; import { fork, spawnSync } from "node:child_process"; ${setup}
${call};`;
  const sources = { "src/candidate.test.ts": source, "scripts/entry.mjs": "" };
  expect(fixtureSerialProblems("cluster", sources).join("\n"))
    .toMatch(new RegExp(`line ${setup ? 1 : 2} in src/candidate.test.ts: .*${reason}`));
});

it.each([
  ['import { spawnSync as launch } from "node:child_process";', 'process["execPath"]'],
  ['import { spawnSync as launch } from "node:child_process"; const { execPath: node } = process;', 'node'],
  ['import { launch } from "./launch";', 'process.execPath'],
])("checks the cwd-relative entry in a cluster group: %s (%s)", (setup, executable) => {
  const sources = {
    "src/candidate.test.ts": `${setup} launch(${executable}, ["./entry.mjs"], { cwd: "scripts" });`,
    "src/launch.ts": 'export * from "./subprocess";',
    "src/subprocess.ts": 'export { spawnSync as launch } from "node:child_process";',
    "scripts/entry.mjs": 'const target = "postgresql://postgres:5432/fixture";',
  };
  expect(fixtureSerialProblems("cluster", sources).join("\n")).toContain("fixed database connection literal at line 1 in scripts/entry.mjs");
});

it.each([
  'fork("scripts/entry.mjs", [], { execArgv: ["--require", "./scripts/preload.cjs"] })',
  'spawnSync(process.execPath, ["scripts/entry.mjs"], { env: { NODE_OPTIONS: "--import=./scripts/preload.cjs" } })',
  'spawnSync(process.execPath, ["--require=./scripts/preload.cjs", "scripts/entry.mjs"])',
  'spawnSync(process.execPath, ["-r", "./scripts/preload.cjs", "scripts/entry.mjs"])',
])("checks preload contents in a cluster group: %s", call => {
  const sources = {
    "src/candidate.test.ts": `import { fork, spawnSync } from "node:child_process"; ${call};`,
    "scripts/entry.mjs": "",
    "scripts/preload.cjs": 'const target = "postgresql://postgres:5432/fixture";',
  };
  expect(fixtureSerialProblems("cluster", sources).join("\n")).toContain("fixed database connection literal at line 1 in scripts/preload.cjs");
});

it("refuses an unresolved tmpdir form as a private root in a cluster group", () => {
  expect(candidateSerialProblems("cluster", 'import * as os from "node:os"; import { resolve } from "node:path"; import { writeFileSync } from "node:fs"; writeFileSync(resolve("/tmp", os.default.tmpdir(), "fixture"), "x");').join("\n"))
    .toContain("shared filesystem path");
});

it.each(["missing", "computed"] as const)("refuses a %s spawned repository script in a cluster group", kind => {
  const argument = kind === "missing" ? '"scripts/missing.mts"' : 'scriptPath()';
  const source = `import { spawnSync as launch } from "node:child_process"; launch(process.execPath, ["--import", "tsx", ${argument}]);`;
  expect(candidateSerialProblems("cluster", source).join("\n")).toContain("cannot resolve spawned script");
});

it.each(["scripts/entry.mts", "scripts/dependency.ts"])("checks a spawned entry point and its value imports in a cluster group: %s", unsafeFile => {
  const entry = "scripts/entry.mts";
  const dependency = "scripts/dependency.ts";
  const sources: Record<string, string> = {
    "src/candidate.test.ts": 'import { spawnSync } from "node:child_process"; const entry = "scripts/entry.mts"; spawnSync(process.execPath, ["--import", "tsx", entry]);',
  [entry]: 'import /* executed by the child */ "./dependency";',
    [dependency]: "",
  };
  sources[unsafeFile] += '\nconst target = "postgresql://postgres:5432/fixture";';
  expect(fixtureSerialProblems("cluster", sources).join("\n"))
    .toContain(`fixed database connection literal at line 2 in ${unsafeFile}`);
});

it("checks a repository script executed by a literal shell command in a cluster group", () => {
  const sources = {
    "src/candidate.test.ts": 'import { execSync } from "node:child_process"; execSync("node scripts/entry.cjs")',
    "scripts/entry.cjs": 'const target = "postgresql://postgres:5432/fixture";',
  };
  expect(fixtureSerialProblems("cluster", sources).join("\n"))
    .toContain("fixed database connection literal at line 1 in scripts/entry.cjs");
});

it.each([
  'const { writeFileSync: w } = require("node:fs"); w("/tmp/shared", data)',
  'import fs from "node:fs"; const w = fs.writeFileSync; w("/tmp/shared", data)',
  'import { join } from "node:path"; let root = process.env.TMPDIR; root = process.cwd(); writeFile(join(root, "x"), data)',
  'import { join } from "node:path"; let root = process.env.BACKUP_DIRECTORY; root = process.cwd(); writeFile(join(root, "x"), data)',
  'import { tmpdir } from "node:os"; import { join } from "node:path"; let root = tmpdir(); root = process.cwd(); writeFile(join(root, "x"), data)',
  'link("/tmp/shared", "private")',
  'symlink("/tmp/shared", "private")',
  'writeFile("/tmp/" + "shared", data)',
  'const root = "/tmp"; writeFile(`${root}/shared`, data)',
  'import { join } from "node:path"; writeFile(join(__dirname, "shared"), data)',
  'writeFile(`${import.meta.dirname}/shared`, data)',
  'import * as p from "node:path"; writeFile(p.default.join("/tmp", "shared"), data)',
  'import path from "node:path"; writeFile(path.win32.join("/tmp", "shared"), data)',
  'import { join } from "node:path"; writeFile(join(unknownRoot(), "shared"), data)',
  'import { join } from "node:path"; writeFile(join(process.env.TMPDIR, unknownRoot(), "..", "shared"), data)',
  'writeFile(getDestination(), data)',
  'import { mkdir } from "node:fs/promises"; mkdir(`/dev/shm/${process.env.TMPDIR}/fixture`, { recursive: true })',
  'import { writeFile as save } from "node:fs"; import { join } from "node:path"; const wrapper = { writeFile: save }; wrapper.writeFile(join("shared", suffix), data)',
  'import { mkdtemp, mkdir } from "node:fs/promises"; import { join } from "node:path"; const root = mkdtemp(join(process.env.TMPDIR, "fixture-")); mkdir(`${root}/nested`, { recursive: true })',
  'import { resolve } from "node:path"; writeFile(resolve("/tmp", `${process.env.TMPDIR}/x`), data)',
  'import { resolve } from "node:path"; writeFile(resolve(`/${process.env.TMPDIR}/x`), data)',
])("refuses a shared or unresolved composed write in a cluster group: %s", source => {
  expect(candidateSerialProblems("cluster", source)).toContainEqual(expect.stringContaining("shared filesystem path"));
});

it.each([
  'const url = `postgresql://unit-audit-postgres:5432/db${suffix}?host=postgres`;',
  'const name = "scopedelta_fixed";',
])("refuses a fixed connection literal in a cluster group: %s", source => {
  expect(candidateSerialProblems("cluster", source)).toContainEqual(expect.stringContaining("fixed database connection literal"));
});

it.each([
  '{ NODE_OPTIONS: "--require=./scripts/preload.cjs", node_options: "" }',
  '{ [key]: "" }',
  '{ get NODE_OPTIONS() { return ""; }, NODE_OPTIONS: "" }',
])("refuses an uninspected NODE_OPTIONS preload in a cluster group: %s", env => {
  const sources = {
    "src/candidate.test.ts": `import { spawnSync } from "node:child_process";
      spawnSync(process.execPath, ["./scripts/entry.mjs"], { env: ${env} });`,
    "scripts/entry.mjs": "",
    "scripts/preload.cjs": 'const target = "postgresql://postgres:5432/fixture";',
  };
  const problems = fixtureSerialProblems("cluster", sources).join("\n");
  expect(problems).toMatch(/fixed database connection literal.*scripts\/preload\.cjs|cannot determine NODE_OPTIONS/);
});

it.each([
  'writeFile(`reports/private/${name}`, data)',
  'writeFile(`./reports/private/${name}`, data)',
  'import path from "node:path"; writeFile(path.join(process.cwd(), "reports/private/x"), data)',
  'import * as paths from "path"; writeFile(paths.resolve("reports/private/x"), data)',
  'import path from "node:path"; writeFile(path.resolve("reports/private", resultName), data)',
  'import { join as combine } from "node:path"; const root = process.cwd(); writeFile(combine(root, "other", "x"), data)',
  'import path from "node:path"; writeFile(path.resolve("/example/checkout", "src/result"), data)',
  'writeFile("/example/checkout/src/result", data)',
  'let target = "/example/checkout/src/result"; writeFile(target, data)',
  'import path from "node:path"; writeFile(path.join("/tmp", "shared-result"), data)',
  'import path from "node:path"; writeFile(path.resolve("/backups", "shared-result"), data)',
  'import path from "node:path"; rename(path.join(process.env.TMPDIR!, "private"), path.resolve("results", "other"))',
  'import path from "node:path"; writeFile(path.resolve(process.env.TMPDIR!, "/tmp/shared-result"), data)',
  'import path from "node:path"; writeFile(path.join(process.env.TMPDIR!, "../shared-result"), data)',
  'import path from "node:path"; writeFile(path.posix.join(process.cwd(), "reports/private/x"), data)',
  'import { posix as paths } from "node:path"; writeFile(paths.resolve("results/x"), data)',
  'const path = require("node:path"); writeFile(path["posix"].join(process.cwd(), "results/x"), data)',
  'let path = require("node:path"); writeFile(path.posix.join(process.cwd(), "results/x"), data)',
  'import { tmpdir } from "node:os"; import { resolve } from "node:path"; let root = tmpdir; root = process.cwd; writeFile(resolve(process.cwd(), root(), "x"), data)',
  'import { tmpdir } from "node:os"; import { join, resolve } from "node:path"; let combine = resolve; combine = join; writeFile(resolve(process.cwd(), combine(process.cwd(), tmpdir(), "x")), data)',
  'import { join } from "node:path"; let combine = join; writeFile(combine(process.env.TMPDIR!, "x"), data)',
  'const { resolve: absolute } = require("path/posix"); writeFile(absolute("results/x"), data)',
  'const { posix: { join } } = require("path"); writeFile(join(process.cwd(), "results/x"), data)',
  'import path from "node:path"; const target = process.cwd(); writeFile(path.join(target, "out"), data); { const target = process.env.TMPDIR; readFile(target); }',
  'import path from "node:path"; const target = process.env.TMPDIR; { const target = process.cwd(); writeFile(path.join(target, "out"), data); } { const target = process.env.TMPDIR; readFile(target); }',
  'import path from "node:path"; const { TMPDIR: root } = process.env; { const root = process.cwd(); writeFile(path.join(root, "out"), data); }',
])("refuses shared write destinations in a cluster group: %s", source => {
  expect(candidateSerialProblems("cluster", source)).toContain("audit: src/candidate.test.ts: shared filesystem path in src/candidate.test.ts");
});

it.each([
  'const name = "fixture"; writeFile(`${process.env.TMPDIR}/reports/private/${name}`, data)',
  'import path from "node:path"; const root = process.env.TMPDIR; writeFile(path.join(`${root}/a`, "b"), data)',
  'import path from "node:path"; writeFile(path.join(process.env.TMPDIR!, "reports/private/x"), data)',
  'import { resolve as absolute } from "path"; const { BACKUP_DIRECTORY: root } = process.env; writeFile(absolute(root!, "x"), data)',
  'import * as paths from "node:path"; writeFile(paths.join(process.env["BACKUP_DIRECTORY"]!, "x"), data)',
  'import path from "node:path"; copyFile(path.resolve("assets", "source"), path.join(process.env.TMPDIR!, "copy"))',
  'import path from "node:path"; writeFile(path.join(process.env.TMPDIR!, "x"), "/tmp/example-payload")',
  'import path from "node:path"; readFile(path.join(process.cwd(), "reports/private/x"))',
  'import { mkdtemp, mkdir } from "node:fs/promises"; import { join } from "node:path"; const root = await mkdtemp(join(process.env.TMPDIR, "fixture-")); mkdir(`${root}/nested`, { recursive: true })',
  'const { posix: paths } = require("node:path"); writeFile(paths.join(process.env.TMPDIR, "results/x"), data)',
  'import path from "node:path"; writeFile(path.posix.join(process.env.TMPDIR, "results/x"), data)',
  'import path from "node:path"; const root = process.env.TMPDIR; writeFile(path.join(root, "results/x"), data); { const root = process.cwd(); readFile(root); }',
])("accepts private writes and shared reads in a cluster group: %s", source => {
  expect(candidateSerialProblems("cluster", source)).toEqual([]);
});

it.each(["process", "cluster"] as const)("refuses an unresolved interpreter entry in a %s group", resource => {
  expect(candidateSerialProblems(resource, 'spawn("bash", [getScript()])').join("\n"))
    .toContain("line 1 in src/candidate.test.ts: expected a static interpreter script filename");
});

it.each([
  'spawn("bash", ["./script.sh"], { cwd: "tests" })',
  'import * as cp from "node:child_process"; cp["spawnSync"]("bash", ["./script.sh"], { cwd: "tests" })',
])("binds a cwd-relative fixture for review in a process group: %s", source => {
  const sources = { "src/candidate.test.ts": source, "tests/script.sh": "echo reviewed" };
  expect(fixtureSerialProblems("process", sources).join("\n")).toContain("unreviewed subprocess/filesystem fixture tests/script.sh");
});

it("refuses extra Vitest startup arguments on the reviewed self-run", () => {
  const test = "src/verification/task-cleanup.test.ts";
  const source = 'spawn(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "src/verification/task-cleanup.test.ts", "-t", "^permission check:", "--reporter=json", "--config=./scripts/other.mts"])';
  expect(fixtureSerialProblems("process", { [test]: source }, test, "task-cleanup").join("\n")).toContain("Vitest self-run");
});

it.each([
  ['import pg from "pg"; const { Client = pg.Client } = pg; new Client({ host: "unit-audit-postgres" });', ""],
  ['import pg from "pg"; const name = "Client"; const { [name]: C } = pg; new C({ host: "unit-audit-postgres" });', ""],
  ['import driver from "./wrapper"; new driver.Client({ host: "unit-audit-postgres" });', 'import { Client } from "pg"; export default { Client };'],
  ['import driver from "./wrapper.cjs"; new driver.C({ host: "unit-audit-postgres" });', 'const { Client } = require("pg"); module.exports = { C: Client };'],
])("refuses pg connections through defaulted or computed bindings and objects: %s", (source, wrapper) => {
  const sources = { "src/candidate.test.ts": source, [source.includes(".cjs") ? "src/wrapper.cjs" : "src/wrapper.ts"]: wrapper };
  expect(fixtureSerialProblems("cluster", sources).join("\n")).toContain("unverified database connection at line 1 in src/candidate.test.ts");
  expect(fixtureSerialProblems("process", sources).join("\n")).toContain("database consumer in src/");
});

it.each(["get Connection() { return Client; }", "Connection: factory()"])(
  "refuses unverifiable connection options through an unresolved wrapper member: %s", member => {
  const sources = {
    "src/candidate.test.ts": 'import driver from "./wrapper"; function connect(options) { return new driver.Connection(options); }',
    "src/wrapper.ts": `import { Client } from "pg"; const factory = () => Client; export default { ${member} };`,
  };
  expect(fixtureSerialProblems("cluster", sources)).toContainEqual(expect.stringContaining("unverified database connection"));
});

it("refuses unverifiable connection options through a CommonJS property export", () => {
  const sources = {
    "src/candidate.test.ts": 'import { Connection } from "./wrapper.cjs"; function connect(options) { return new Connection(options); }',
    "src/wrapper.cjs": 'const { Client } = require("pg"); const factory = () => Client; exports.Connection = factory();',
  };
  expect(fixtureSerialProblems("cluster", sources)).toContainEqual(expect.stringContaining("unverified database connection at line 1"));
});

it.each([
  ["write-protocol", "src/application/write-protocol.integration.test.ts", "scripts/ops/database-recovery.ts",
    'import { createBackup as capture } from "../../scripts/ops/database-recovery"; capture({ directory: "/tmp/shared-capture" });'],
  ["integrity-audit", "src/application/integrity-audit.integration.test.ts", "scripts/ops/recalculation-parity.ts",
    'import { spawnSync as launch } from "node:child_process"; launch(process.execPath, ["--import", "tsx", "scripts/ops/recalculation-parity.ts", "--json", "/tmp/shared-report"]);'],
] as const)("refuses a new destination supplier in the %s group", (name, test, writer, addition) => {
  const repository = repositoryFiles();
  const group = groups.serialGroups[name];
  const check = (extra: string) => {
    const read = (file: string) => readFileSync(file, "utf8") + (file === test ? extra : "");
    const files = new Set(group.files.flatMap(file => [...referenceClosure(file, repository, read)]));
    return serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { [name]: group } }, [], files, read);
  };
  expect(check("")).toEqual([]);
  expect(check("\n" + addition)).toContainEqual(expect.stringMatching(new RegExp(`unreviewed destination supplier at line \\d+ in ${test.replaceAll(".", "\\.")} for ${writer}`)));
}, repositoryGuardTimeout);

it("refuses a new task-cleanup git caller with different arguments and cwd", () => {
  const file = "src/verification/task-cleanup.test.ts";
  const source = readFileSync(file, "utf8");
  const group = { ...groups.serialGroups["task-cleanup"], files: [file] };
  // The live-project helper (#725) is a source input of the test file, not a fixture binding.
  const files = new Set([file, "src/verification/live-compose-project.ts", ...Object.keys(group.fixtureRoots)]);
  const check = (candidate: string) => serialGroupProblems(
    { parallel: [], dbIsolated: [], serialGroups: { "task-cleanup": group } }, [], files,
    name => name === file ? candidate : readFileSync(name, "utf8"),
  );
  expect(check(source)).toEqual([]);
  expect(check(source + '\ngit(["status"], "/tmp/unreviewed-checkout");\n'))
    .toContainEqual(expect.stringContaining("expected a finite immutable argument list"));
});

it("keeps process SQL and connection checks independent of file digests", () => {
  const test = "src/candidate.test.ts";
  const script = "scripts/entry.mjs";
  const source = 'const sql = "ALTER SYSTEM"; const target = "postgresql://postgres:5432/fixture";';
  const sources: Record<string, string> = { [test]: 'spawn("node", ["scripts/entry.mjs"])', [script]: source };
  const group = { resource: "process", files: [test], fixtureRoots: { [script]: fixtureFileDigest(source) } };
  const problems = serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { audit: group } }, [], new Set(Object.keys(sources)), file => sources[file]!);
  expect(problems).toEqual(expect.arrayContaining([
    expect.stringContaining("fixed database connection literal"),
    expect.stringContaining("cluster-wide SQL"),
  ]));
});

it.each([
  ["local replacement", "src/application/diagnostics/store.ts", (source: string) => source.replace(
    'import { readDatabaseEnvironment } from "@/config/environment";',
    'function readDatabaseEnvironment() { return { DATABASE_URL: "postgresql://postgres:5432/fixture" }; }',
  )],
  ["imported declaration edit", "src/config/environment.ts", (source: string) => source.replace(
    "export function readDatabaseEnvironment(", "export function readDatabaseEnvironment(/* changed supplier */",
  )],
  ["schema transform", "src/config/environment.ts", (source: string) => source.replace(
    "DATABASE_URL: optionalPostgresUrl.unwrap(),",
    'DATABASE_URL: optionalPostgresUrl.unwrap().transform(() => "postgresql://postgres:5432/fixture"),',
  )],
] as const)("refuses a %s of the declaration supplying the reviewed URL", (_case, supplier, change) => {
  const test = "src/candidate.test.ts";
  const repository = repositoryFiles();
  repository.add(test);
  const read = (name: string) => name === test ? 'import "./application/diagnostics/store";' : readFileSync(name, "utf8");
  const files = referenceClosure(test, repository, read);
  const group = { resource: "cluster", files: [test] };
  const check = (readFile: (name: string) => string) =>
    serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { "integrity-audit": group } }, [], files, readFile);
  expect(check(read)).toEqual([]);
  expect(check(name => name === supplier ? change(read(name)) : read(name)).join("\n"))
    .toMatch(/fixed database connection at line \d+ in src\/application\/diagnostics\/store.ts/);
});

// #415: these write-protocol cases took 2846/2947 ms quiet and 2570/2606 ms
// alongside three Playwright workers on the gate VM. The 15 s budget is
// 5.76× the loaded maximum and gives these closure scans the same headroom
// as the cases that timed out in the loaded full gate.
it.each([
  ["scripts/ops/database-support.ts", "function secondConnection(connectionString: string) { return new Client({ connectionString }); }"],
  ["src/db/client.ts", "function secondPool(DATABASE_URL: string) { return new Pool({ connectionString: DATABASE_URL }); }"],
])("limits connection allowances to the reviewed declaration in the write-protocol group: %s", (file, unreviewed) => {
  const test = "src/application/write-protocol.integration.test.ts";
  const files = repositoryFiles();
  const read = (name: string) => {
    const source = readFileSync(name, "utf8");
    if (name === test && file === "scripts/ops/database-support.ts") return source + '\nimport "../../scripts/ops/database-support";\n';
    return source + (name === file ? `\n${unreviewed}\n` : "");
  };
  const group = { ...groups.serialGroups["write-protocol"], files: [test] };
  expect(serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { "write-protocol": group } }, [], files, read))
    .toContain(`write-protocol: ${test}: fixed database connection at line ${readFileSync(file, "utf8").split("\n").length + 1} in ${file}`);
}, repositoryGuardTimeout);

it.each(["edited declaration", "substituted module", "additional call"] as const)(
  "refuses recovery connections after an unreviewed change: %s",
  change => {
    const test = "src/application/write-protocol.integration.test.ts";
    const builder = "scripts/ops/recovery-connection.ts";
    const other = "scripts/ops/other-recovery-connection.ts";
    const caller = "scripts/ops/application-role.ts";
    const files = repositoryFiles();
    if (change === "substituted module") files.add(other);
    const group = { ...groups.serialGroups["write-protocol"], files: [test] };
    const read = (name: string) => {
      const source = readFileSync(name === other ? builder : name, "utf8");
      // Model a suite importing the recovery entry points without making the
      // real write-protocol worker depend on backup and restore operations.
      if (name === test) return source + '\nimport "../../scripts/ops/application-role";\nimport "../../scripts/ops/database-support";\n';
      if (name === builder && change === "edited declaration") {
        return source.replace("export function recoveryClientConfig(", "export function recoveryClientConfig(/* changed */");
      }
      if (name === caller && change === "substituted module") {
        return source.replace('"./recovery-connection"', '"./other-recovery-connection"');
      }
      if (name === caller && change === "additional call") {
        return source + "\nfunction secondClient(url: string) { return new Client(recoveryClientConfig(url)); }\n";
      }
      return source;
    };
    const findings = serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { "write-protocol": group } }, [], files, read);
    expect(findings.filter(message => message.includes("fixed database connection"))).toEqual(
      expect.arrayContaining([expect.stringContaining(`in ${caller}`)]),
    );
    if (change === "edited declaration") {
      expect(findings).toContainEqual(expect.stringMatching(/fixed database connection at line \d+ in scripts\/ops\/database-support\.ts/));
    }
  },
  repositoryGuardTimeout,
);

// #415: 2641 ms quiet, 2269 ms alongside three Playwright workers on the
// gate VM, and two loaded full-gate failures at the 5 s default. The 15 s
// budget is 6.61× the measured loaded time and 3× the observed cutoff.
it("guards the real recalculation-parity CLI through the integrity-audit group's spawn boundary", () => {
  const file = "scripts/ops/recalculation-parity.ts";
  const test = "src/application/recalculation-parity.integration.test.ts";
  const files = repositoryFiles();
  const source = readFileSync(file, "utf8");
  const read = (name: string) => name === file ? source + 'const target = "postgresql://postgres:5432/fixture";\n' : readFileSync(name, "utf8");
  const group = { ...groups.serialGroups["integrity-audit"], files: [test] };
  expect(serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { "integrity-audit": group } }, [], files, read))
    .toContain(`integrity-audit: ${test}: fixed database connection literal at line ${source.split("\n").length} in ${file}`);
}, repositoryGuardTimeout);

it.each([
  'import { Client } from "pg"; var C = Client; var C = Client; new C({ host: "unit-audit-postgres" })',
  'import { Pool } from "pg"; let make; make = Pool; new make({ host: "unit-audit-postgres" })',
])("refuses pg aliases with repeated declarations or later assignments in a cluster group: %s", source => {
  expect(candidateSerialProblems("cluster", source))
    .toContain("audit: src/candidate.test.ts: unverified database connection at line 1 in src/candidate.test.ts");
});

it.each(["", ":5433"])("refuses a group-host URL without explicit port 5432 in a cluster group (port %s)", port => {
  const source = `import { Client } from "pg"; new Client({ connectionString: "postgresql://unit-audit-postgres${port}/fixture" });`;
  expect(candidateSerialProblems("cluster", source)).toEqual([
    "audit: src/candidate.test.ts: fixed database connection at line 1 in src/candidate.test.ts",
    expect.stringContaining("fixed database connection literal"),
  ]);
});

it.each(["PGHOST", "APP_DB_PASSWORD", "UNIT_SERIAL_AUDIT_ADMIN_URL", "RECOVERY_FUTURE_URL"])("uses the shared credential classification in db-isolated for %s", key => {
  const file = "src/candidate.test.ts";
  expect(dbIsolatedProblems({ parallel: [], dbIsolated: [file] }, [], new Set([file]), () => `process.env.${key}`))
    .toEqual([`${file}: shared database environment in ${file}`]);
});

it("allows unrelated constructors named Pool and Client without a pg origin", () => {
  const source = 'class Pool {} class Client {} new Pool(); { const Client = Pool; new Client(); } new Client();';
  expect(candidateSerialProblems("cluster", source)).toEqual([]);
});

it.each([
  'import pg from "pg"; new pg.Pool({ host: "postgres" })',
  'import * as postgres from "pg"; new postgres.Client()',
  'import * as postgres from "pg"; new postgres.Client({ host: "unit-other-postgres" })',
  'import pg from "pg"; const options = { host: process.env.HOST }; new pg.Pool(options)',
  'import pg from "pg"; const options = { connectionString: url }; new pg.Client(options)',
  'import { Client } from "pg"; const options = { host: "postgres" }; new Client(options); { const options = { host: "unit-audit-postgres" }; read(options); }',
  'import { Client } from "pg"; const options = { host: "unit-audit-postgres" }; function connect(options: unknown) { return new Client(options); }',
  'import { Client } from "pg"; const host = "unit-audit-postgres"; function connect(host: string) { return new Client({ host }); }',
  'import { Client } from "pg"; const { TEST_DATABASE_URL: connectionString } = process.env; function connect(connectionString: string) { return new Client({ connectionString }); }',
  'import { Client } from "pg"; let options = { host: "unit-audit-postgres" }; options = readOptions(); new Client(options);',
])("refuses pg construction without a verified group target: %s", source => {
  expect(candidateSerialProblems("cluster", source)).toContain("audit: src/candidate.test.ts: fixed database connection at line 1 in src/candidate.test.ts");
});

it("refuses Pool options from another function in src/db/client.ts", () => {
  const source = 'import { Pool } from "pg"; function createDatabasePool(options) { return new Pool(options); } function other(options) { return new Pool(options); }';
  expect(candidateSerialProblems("cluster", source, "src/db/client.ts"))
    .toEqual(["audit: src/candidate.test.ts: fixed database connection at line 1 in src/db/client.ts"]);
});

it.each([
  'import pg from "pg"; let Connection = pg.Client; new Connection(readOptions());',
  'import { Pool } from "pg"; let make = Pool; make = otherFactory; make({ host: "unit-audit-postgres", database: "scopesigma_shared" });',
  'import pg from "pg"; let Connection = pg.Client; new Connection({ host: "unit-audit-postgres" });',
  'import { Client } from "pg"; var Connection = Client; new Connection({ host: "unit-audit-postgres" });',
])("refuses pg construction through a reassignable alias: %s", source => {
  expect(candidateSerialProblems("cluster", source))
    .toContain("audit: src/candidate.test.ts: unverified database connection at line 1 in src/candidate.test.ts");
});

it("refuses the database pool factory through a reassignable alias", () => {
  const sources = {
    "src/candidate.test.ts": 'import { createDatabasePool } from "./db/client"; let make = createDatabasePool; make(readOptions());',
    "src/db/client.ts": 'export function createDatabasePool(options: unknown) { return options; }',
  };
  expect(fixtureSerialProblems("cluster", sources))
    .toContain("audit: src/candidate.test.ts: unverified database connection at line 1 in src/candidate.test.ts");
});

it("refuses a prototype key in pg options", () => {
  const source = 'import { Client } from "pg"; new Client({ host: "unit-audit-postgres", __proto__: readOptions() });';
  expect(candidateSerialProblems("cluster", source))
    .toEqual(["audit: src/candidate.test.ts: unverified database connection at line 1 in src/candidate.test.ts"]);
});

it.each([
  'const options = { host: "unit-audit-postgres" }; options.host = readHost(); new Client(options);',
  'const options = { host: "unit-audit-postgres" }; const alias = options; Object.assign(alias, readOptions()); new Client(options);',
])("refuses pg options exposed to mutation: %s", source => {
  expect(candidateSerialProblems("cluster", 'import { Client } from "pg"; ' + source))
    .toContain("audit: src/candidate.test.ts: unverified database connection at line 1 in src/candidate.test.ts");
});

it.each([
  'import pg from "pg"; new pg.Pool({ host: "unit-audit-postgres" })',
  'import * as postgres from "pg"; new postgres.Client({ connectionString: "postgresql://unit-audit-postgres:5432/scopesigma_audit" })',
  'const { Pool } = await import("pg"); new Pool({ connectionString: process.env.TEST_DATABASE_URL })',
  'import { Client as Connection } from "pg"; new Connection({ connectionString: process.env.TEST_DATABASE_URL })',
  'import pg from "pg"; new pg.Pool({ host: "unit-audit-postgres", database: "scopesigma_audit" })',
  'import { Client } from "pg"; const host = "unit-audit-postgres"; const options = { host }; { const host = "postgres"; new Client(options); read(host); }',
  'import { Client } from "pg"; const host = "unit-audit-postgres"; new Client({ host }); { const host = "postgres"; read(host); }',
  'import { Client } from "pg"; const { TEST_DATABASE_URL: connectionString } = process.env; new Client({ connectionString });',
  'import { Client } from "pg"; const options = { host: "unit-audit-postgres" }; const alias = options; new Client(alias); new Client(options);',
])("accepts pg construction targeting the group: %s", source => {
  expect(candidateSerialProblems("cluster", source)).toEqual([]);
});

it.each(["src/candidate.test.ts", "tests/helper.ts", "scripts/helper.ts"])("checks literal connection targets in %s", file => {
  for (const source of [
    'const url = "postgres://postgres:5432/other"',
    'const url = `postgresql://user:${password}@postgres/other`',
    'const name = "scopesigma_shared"',
    'const url = "postgresql://unit-audit-postgres/other?host=postgres"',
    'const url = "postgresql://unit-audit-postgres,postgres/other"',
  ]) {
    for (const resource of ["process", "cluster"] as const) {
      expect(candidateSerialProblems(resource, source, file)).toEqual([expect.stringContaining(`in ${file}`)]);
    }
  }
  const ownUrl = 'const url = "postgresql://unit-audit-postgres:5432/scopesigma_audit"';
  expect(candidateSerialProblems("cluster", ownUrl, file)).toEqual([]);
  expect(candidateSerialProblems("process", ownUrl, file)).toEqual([expect.stringContaining(`in ${file}`)]);
});

// #415: quiet / three-Playwright-worker timings on the gate VM (ms), in
// case order: 1919/1988, 2176/2244, 2105/2330. The 15 s budget is 6.44×
// the measured loaded maximum and 3× the cutoff hit in the full gate.
it.each([
  ["restore-drill", "src/verification/restore-drill.test.ts", /const environment = \{ DATABASE_ADMIN_URL: [^\n]+APPLICATION_DATABASE_URL: [^\n]+/],
  ["integrity-audit-guards", "src/application/integrity-audit-guards.integration.test.ts", /it\("selects application database with admin credentials.*?\n  \}\);/s],
  ["integrity-audit", "src/application/recalculation-parity.integration.test.ts", /it\.each\(\["connection", "missing configuration", "startup import"\].*?\n  \}\);/s],
] as const)("limits the %s fixture allowance to reviewed positions", (name, file, statementPattern) => {
  const fixture = readFileSync(file, "utf8");
  const statement = fixture.match(statementPattern)?.[0];
  if (!statement) throw new Error(`Missing reviewed statement in ${file}`);
  const original = fixture.replace(statement, "");
  const source = original + `\nfunction relocatedFixture() {\n  ${statement}\n}\n`;
  const firstUrlLine = original.split("\n").length + 2 + statement.split("\n").findIndex(line => line.includes("postgresql://"));
  const files = repositoryFiles();
  const group = { ...groups.serialGroups[name], files: [file] };
  expect(serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { [name]: group } }, [], files, dependency => dependency === file ? source : readFileSync(dependency, "utf8")))
    .toContain(`${name}: ${file}: fixed database connection literal at line ${firstUrlLine} in ${file}`);
}, repositoryGuardTimeout);

it.each([
  ["an extra write", (fixture: string) => fixture + '\nmkdtempSync("/dev/shm/scopesigma-d081-fixture-");'],
  ["a shadowed callee", (fixture: string) => fixture.replace("function fixture(offDevice = false) {", "function fixture(offDevice = false) {\n  const mkdtempSync = (prefix: string) => prefix;")],
] as const)("refuses the off-device restore fixture path for %s", (_case, changeFixture) => {
  const file = "src/verification/restore-drill.test.ts";
  const fixture = readFileSync(file, "utf8");
  const source = changeFixture(fixture);
  expect(source).not.toBe(fixture);
  const group = groups.serialGroups["restore-drill"];
  const files = new Set([file, ...Object.keys(group.fixtureRoots)]);
  expect(serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { "restore-drill": group } }, [], files, dependency => dependency === file ? source : readFileSync(dependency, "utf8")))
    .toContain(`restore-drill: ${file}: shared filesystem path in ${file}`);
});

it.each(["pure", "db-isolated", "serial"])("reserves /dev/shm from filesystem writes in the %s project", group => {
  const file = "src/candidate.test.ts";
  const sources: Record<string, string> = {
    [file]: 'import "../tests/helper";',
    "tests/helper.ts": `import { mkdtemp as makeTemp } from "node:fs/promises";
      import { join } from "node:path";
      const root = join("/dev", "shm");
      makeTemp(join(root, "third-writer-"));`,
  };
  const groups = { parallel: group === "pure" ? [file] : [], dbIsolated: group === "db-isolated" ? [file] : [] };
  expect(serialGroupProblems(groups, [], new Set(Object.keys(sources)), dependency => sources[dependency]!))
    .toEqual(["shared tmpfs /dev/shm write at line 4 in tests/helper.ts"]);
});

type FilesystemProject = "pure" | "db-isolated" | "process" | "cluster";
function filesystemProjectProblems(project: FilesystemProject, sources: Record<string, string>) {
  const file = "src/candidate.test.ts";
  const groups: UnitTestGroups = {
    parallel: project === "pure" ? [file] : [],
    dbIsolated: project === "db-isolated" ? [file] : [],
    serialGroups: project === "process" || project === "cluster" ? { audit: { resource: project, files: [file] } } : {},
  };
  const check = project === "db-isolated" ? dbIsolatedProblems : serialGroupProblems;
  return check(groups, [], new Set(Object.keys(sources)), name => sources[name]!);
}

const projectSharedPath = {
  pure: /^shared tmpfs \/dev\/shm write/,
  "db-isolated": /^src\/candidate\.test\.ts: shared tmpfs \/dev\/shm write/,
  process: /^audit: src\/candidate\.test\.ts: shared tmpfs \/dev\/shm write/,
  cluster: /^audit: src\/candidate\.test\.ts: shared tmpfs \/dev\/shm write/,
};

for (const project of ["pure", "db-isolated", "cluster"] as const) {
  it.each([
    ["path-root.ts", 'export const fixtureRoot = "/dev/shm";'],
    ["path-root.js", 'export const fixtureRoot = "/dev/" + "shm";'],
    ["path-root.mjs", 'export const fixtureRoot = "/dev/shm";'],
  ])(`reserves imported /dev/shm roots in the ${project} project (%s)`, (helper, code) => {
    expect(filesystemProjectProblems(project, {
      "src/candidate.test.ts": `import { fixtureRoot } from "./${helper}";
        import { mkdtemp } from "node:fs/promises";
        import { join } from "node:path";
        mkdtemp(join(fixtureRoot, "x-"));`,
      [`src/${helper}`]: code,
    })).toContainEqual(expect.stringMatching(projectSharedPath[project]));
  });
}

it.each([
  'writeFile(new URL("file:///dev/shm/ballast"), data);',
  'const dir = "/dev/" + "shm"; mkdtemp(dir + "/x-");',
  'const SHM = "/dev/shm"; writeFile(`${SHM}/x`, data);',
])("reserves composed and file-URL /dev/shm write destinations: %s", source => {
  expect(filesystemProjectProblems("pure", { "src/candidate.test.ts": source }))
    .toContainEqual(expect.stringMatching(projectSharedPath.pure));
});

for (const project of ["pure", "db-isolated", "process", "cluster"] as const) {
  it.each([
    ['new URL("ballast", "file:///dev/shm/")', projectSharedPath[project]],
    ['new URL(relative, base)', /unresolved filesystem URL destination at line 1/],
    ['`/dev/shm/${process.env.TMPDIR}/ballast`', projectSharedPath[project]],
  ])(`checks /dev/shm destinations in a ${project} project: %s`, (path, reason) => {
    expect(filesystemProjectProblems(project, {
      "src/candidate.test.ts": `import { writeFile } from "node:fs"; writeFile(${path}, data);`,
    })).toContainEqual(expect.stringMatching(reason));
  });

  it.each([
    ['save("/dev/shm/ballast", data)', projectSharedPath[project]],
    ['files[operation](destination, data)', /unresolved filesystem operation at line 1/],
    ['files.missing(destination, data)', /unresolved filesystem operation at line 1/],
  ])(`checks fs re-exports in a ${project} project: %s`, (call, reason) => {
    expect(filesystemProjectProblems(project, {
      "src/candidate.test.ts": `import { save, files } from "./wrapper"; ${call};`,
      "src/wrapper.ts": 'export * from "./file-writes";',
      "src/file-writes.ts": 'export { writeFile as save } from "node:fs/promises"; export * as files from "node:fs/promises";',
    })).toContainEqual(expect.stringMatching(reason));
  });
}

it("allows a literal read-only open on /dev/shm", () => {
  const file = "src/candidate.test.ts";
  expect(serialGroupProblems({ parallel: [], dbIsolated: [] }, [], new Set([file]),
    () => 'import { openSync } from "node:fs"; openSync("/dev/shm/ballast", "r");')).toEqual([]);
});

it.each([
  'import { chmodSync } from "node:fs"; chmodSync("././reports/private/x", 0o600);',
  'import { writeFile } from "node:fs/promises"; writeFile(".//reports//./private/../private/x", data);',
  'import { copyFileSync } from "node:fs"; copyFileSync("fixture", "tmp/../reports/private/x");',
  'import { rename } from "node:fs/promises"; rename("fixture", "././reports/private/x");',
  'import { chmodSync } from "node:fs"; chmodSync("../repo/reports/private/x", 0o600);',
  'import { truncateSync } from "node:fs"; truncateSync("tmp/../../x", 0);',
])("refuses a normalized shared destination in a process group: %s", source => {
  expect(candidateSerialProblems("process", source))
    .toContain("audit: src/candidate.test.ts: shared filesystem path in src/candidate.test.ts");
});

it.each([
  ["fs/promises import", 'import { open as acquire } from "node:fs/promises";', ""],
  ["fs.promises member", 'import fs from "node:fs"; const acquire = fs.promises.open;', ""],
  ["re-export and aliases", 'import { fileApi } from "./wrapper"; const { open: acquire } = fileApi;',
    'import { promises as fsPromises } from "node:fs"; export { fsPromises as fileApi };'],
  ["competing callback and promise bindings",
    'import { open } from "node:fs"; import { open as openHandle } from "node:fs/promises"; const acquire = condition ? openHandle : open;', ""],
])("refuses a read-only FileHandle open in a process group (%s)", (_name, binding, wrapper) => {
  expect(filesystemProjectProblems("process", {
    "src/candidate.test.ts": `${binding} const handle = await acquire("/dev/shm/x", "r"); await handle.chmod(0o600);`,
    "src/wrapper.ts": wrapper,
  })).toContainEqual(expect.stringMatching(projectSharedPath.process));
});

it.each([
  ["rmdir", "node:fs", ", done"],
  ["rmdirSync", "node:fs", ""],
  ["rmdir", "node:fs/promises", ""],
])("checks the private and shared destinations of %s from %s in a process group", (operation, module, callback) => {
  const call = `import { ${operation} as remove } from "${module}"; remove`;
  expect(candidateSerialProblems("process", call + '(`${process.env.TMPDIR}/empty`' + callback + ');')).toEqual([]);
  expect(candidateSerialProblems("process", `${call}("reports/private/empty"${callback});`))
    .toEqual(["audit: src/candidate.test.ts: shared filesystem path in src/candidate.test.ts"]);
});

it.each([
  'import { open } from "node:fs"; open("/dev/shm/x", "r", done);',
  'import { openSync } from "node:fs"; openSync("/dev/shm/x", "r");',
  'import { open } from "node:fs/promises"; open(`${process.env.TMPDIR}/x`, "r");',
])("allows a read-only descriptor open or a private FileHandle open in a process group: %s", source => {
  expect(candidateSerialProblems("process", source)).toEqual([]);
});

it.each([
  ["truncate", "node:fs/promises", "0"],
  ["truncateSync", "node:fs", "0"],
  ["chmod", "node:fs/promises", "0o600"],
  ["chmodSync", "node:fs", "0o600"],
  ["chown", "node:fs", "1000, 1000, done"],
  ["chownSync", "node:fs", "1000, 1000"],
  ["utimes", "node:fs", "1, 1, done"],
  ["utimesSync", "node:fs", "1, 1"],
  ["lchmod", "node:fs", "0o600, done"],
  ["lchmodSync", "node:fs", "0o600"],
  ["lchown", "node:fs/promises", "1000, 1000"],
  ["lchownSync", "node:fs", "1000, 1000"],
  ["lutimes", "node:fs/promises", "1, 1"],
  ["lutimesSync", "node:fs", "1, 1"],
].flatMap(([operation, module, args]) => ["/dev/shm/x", "./reports/private/x"].map(target => ({
  operation, module, args, target,
}))))("refuses path mutator $operation on $target in a process group", ({ operation, module, args, target }) => {
  const problems = filesystemProjectProblems("process", {
    "src/candidate.test.ts": `import { mutate } from "./wrapper"; const target = "${target}"; mutate(target, ${args});`,
    "src/wrapper.ts": `export { ${operation} as mutate } from "${module}";`,
  });
  expect(problems).toContain("audit: src/candidate.test.ts: shared filesystem path in src/candidate.test.ts");
  if (target === "/dev/shm/x") expect(problems).toContainEqual(expect.stringMatching(projectSharedPath.process));
});

it("checks fs.promises path mutator destinations in a process group", () => {
  const changeMode = 'import { promises as files } from "node:fs"; files.chmod';
  expect(candidateSerialProblems("process", `${changeMode}(getFixturePath(), 0o600);`))
    .toContainEqual(expect.stringContaining("unresolved shared filesystem path"));
  expect(candidateSerialProblems("process", `${changeMode}(\`\${process.env.TMPDIR}/x\`, 0o600);`)).toEqual([]);
});

it.each([
  'process.env.SCOPESIGMA_N9_TMPFS',
  'const { SCOPESIGMA_N9_TMPFS } = process.env;',
  'const { env: { SCOPESIGMA_N9_TMPFS: mount } } = process;',
  'const KEY = "SCOPESIGMA_" + "N9_TMPFS"; process["e" + "nv"][KEY];',
  'process.env[KEY];',
  'const { env: { [KEY]: mount } } = process;',
  'const { ["e" + "nv"]: { SCOPESIGMA_N9_TMPFS: mount } } = process;',
  'process[KEY].SCOPESIGMA_N9_TMPFS;',
  'const env = process["env"]; env["SCOPESIGMA_" + "N9_TMPFS"];',
  'let mount; ({ env: { SCOPESIGMA_N9_TMPFS: mount } } = process);',
  'let mount; ({ SCOPESIGMA_N9_TMPFS: mount } = process.env);',
  'let rest; ({ ...rest } = process.env);',
  'let m; ({ env: { SCOPESIGMA_N9_TMPFS: m } = {} } = process);',
  'let m; ({ env: ({ SCOPESIGMA_N9_TMPFS: m }) = {} } = process);',
])("reserves the N9 mount variable for backup-download integration: %s", source => {
  const file = "tests/helper.mjs";
  expect(serialGroupProblems({ parallel: [], dbIsolated: [] }, [], new Set([file]), () => source))
    .toContainEqual(expect.stringMatching(/reserved environment SCOPESIGMA_N9_TMPFS.*tests\/helper\.mjs/));
});

it.each([
  'let m; ({ env: { SCOPESIGMA_N9_TMPFS: m }! = {} } = process);',
  'let m; (({ env: { SCOPESIGMA_N9_TMPFS: m } }) satisfies object = process);',
  'let m; (({ SCOPESIGMA_N9_TMPFS: m }) as any) = process.env;',
])("reserves the N9 mount variable through erased TypeScript syntax: %s", source => {
  const file = "tests/helper.ts";
  expect(serialGroupProblems({ parallel: [], dbIsolated: [] }, [], new Set([file]), () => source))
    .toContainEqual(expect.stringMatching(/reserved environment SCOPESIGMA_N9_TMPFS.*tests\/helper\.ts/));
});

it("keeps the guard in agreement with runtime database environment stripping and replacement", async () => {
  const { serialGroupEnvironment } = await import("../../tests/serial-group-resources");
  const original = {
    DATABASE_ADMIN_URL: "postgresql://owner:fixture@postgres:5432/postgres",
    TEST_DATABASE_URL: "postgresql://owner:fixture@postgres:5432/test",
    APP_TEST_DATABASE_URL: "postgresql://app:fixture@postgres:5432/test",
    UNIT_SERIAL_AUDIT_ADMIN_URL: "postgresql://owner:fixture@unit-audit-postgres:5432/postgres",
    UNIT_CLONE_DATABASE_ADMIN_URL: "postgresql://owner:fixture@unit-db-isolated-postgres:5432/postgres",
    UNIT_CLONE_TEST_DATABASE_URL: "postgresql://owner:fixture@unit-db-isolated-postgres:5432/scopesigma_test",
    UNIT_CLONE_APP_TEST_DATABASE_URL: "postgresql://app:fixture@unit-db-isolated-postgres:5432/scopesigma_test",
    PURGE_DB_USER: "purge", PURGE_DB_PASSWORD: "fixture",
    DATABASE_URL: "", APPLICATION_DATABASE_URL: "", PURGE_DATABASE_URL: "",
    CLEAN_DATABASE_URL: "", E2E_DATABASE_ADMIN_URL: "", RECOVERY_SOURCE_ADMIN_URL: "", RECOVERY_TARGET_ADMIN_URL: "", RECOVERY_APPLICATION_URL: "",
    APP_DB_USER: "", APP_DB_PASSWORD: "", ADMIN_DB_USER: "", ADMIN_DB_PASSWORD: "", POSTGRES_USER: "", POSTGRES_PASSWORD: "",
    PGUSER: "", PGPASSWORD: "",
    TMPDIR: "", BACKUP_DIRECTORY: "", DATABASE_ADMIN_URL_LABEL: "",
  };
  for (const resource of ["process", "cluster"] as const) {
    const input = resource === "cluster" ? original : { ...original, PGHOST: "", PGHOSTADDR: "", PGPORT: "", PGSERVICE: "", PGDATABASE: "" };
    const { environment, removed } = serialGroupEnvironment("audit", resource, input, "/tmp/group-unique");
    expect(removed).toEqual(expect.arrayContaining([
      "UNIT_CLONE_DATABASE_ADMIN_URL", "UNIT_CLONE_TEST_DATABASE_URL", "UNIT_CLONE_APP_TEST_DATABASE_URL",
    ]));
    for (const key of Object.keys(input)) {
      const refused = removed.includes(key) && !Object.hasOwn(environment, key);
      for (const source of [`process.env.${key}`, `process.env["${key}"]`, `const { "${key}": value } = process.env`]) {
        expect(candidateSerialProblems(resource, source), source).toEqual(refused ? [expect.stringContaining(`shared database environment ${key}`)] : []);
      }
    }
  }
});

it("defers F-19 to a quiet serial invocation and preserves explicit performance exclusions", () => {
  const groups = { parallel: [], dbIsolated: [], serialGroups: {
    short: { resource: "process", files: ["src/short.test.ts"] },
    long: { resource: "process", files: ["src/long.test.ts"] },
  } };
  const budgets = ["src/budget-one.test.ts", "src/budget-two.test.ts"];
  const plan = serialRunPlan(groups, { "src/short.test.ts": 1, "src/long.test.ts": 100 }, budgets, []);
  expect(plan.concurrent.map(group => group.name)).toEqual(["serial", "serial-long", "serial-short"]);
  expect(plan.concurrent[0]!.arguments).toEqual(["--exclude", "src/budget-one.test.ts", "--exclude", "src/budget-two.test.ts"]);
  expect(plan.quiet).toEqual([{ name: "f19", projects: ["serial"], arguments: budgets }]);
  expect(serialRunPlan(groups, {}, budgets, ["src/budget-*.test.ts"]).quiet).toEqual([]);
  expect(serialRunPlan(groups, {}, budgets, [budgets[0]!]).quiet[0]!.arguments).toEqual([budgets[1]]);
});

it.each(["src/audit.test.ts", "src/audit*.test.ts"])("skips a single-file serial group excluded by %s", pattern => {
  const groups = { parallel: [], dbIsolated: [], serialGroups: {
    audit: { resource: "cluster", files: ["src/audit.test.ts"] },
  } };
  const plan = serialRunPlan(groups, {}, [], [pattern]);
  expect(plan.concurrent.map(group => group.name)).toEqual(["serial"]);
  expect(plan.skipped).toEqual(["serial-audit"]);
});

it("runs a serial group when only some of its files are excluded", () => {
  const groups = { parallel: [], dbIsolated: [], serialGroups: {
    scripts: { resource: "process", files: ["src/deploy.test.ts", "src/restore.test.ts"] },
  } };
  const plan = serialRunPlan(groups, {}, [], ["src/deploy.test.ts"]);
  expect(plan.concurrent.map(group => group.name)).toEqual(["serial", "serial-scripts"]);
  expect(plan.skipped).toEqual([]);
});

it("runs every configured serial group when no files are excluded", () => {
  const plan = serialRunPlan(groups, durations.durationMs, performance.files, []);
  expect(plan.concurrent.map(group => group.name).sort()).toEqual(
    ["serial", ...Object.keys(groups.serialGroups).map(name => `serial-${name}`)].sort(),
  );
  expect(plan.skipped).toEqual([]);
});

it("skips exactly both integrity-audit groups and write-protocol for the fast gate", () => {
  const excludes = slowUnitTests.entries.map(entry => entry.file);
  const plan = serialRunPlan(groups, durations.durationMs, performance.files, excludes);
  expect([...plan.skipped].sort()).toEqual(["serial-integrity-audit", "serial-integrity-audit-guards", "serial-write-protocol"]);
});

it("keeps unrelated script edits, additions and generated bytecode outside a file binding", () => {
  const sources: Record<string, string> = {
    "src/candidate.test.ts": 'spawn("python3", ["scripts/helper.py"])',
    "scripts/helper.py": "print('fixture')",
    "scripts/dev/run-unit-tests.ts": "export const runner = true;",
  };
  const group = { resource: "process", files: ["src/candidate.test.ts"], fixtureRoots: { "scripts/helper.py": fixtureFileDigest(sources["scripts/helper.py"]!) } };
  const guard = () => serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { scripts: group } }, [], new Set(Object.keys(sources)), file => sources[file]!);
  expect(guard()).toEqual([]);
  sources["scripts/__pycache__/helper.cpython-311.pyc"] = "generated bytecode";
  sources["scripts/another-helper.py"] = "print('unrelated')";
  sources["scripts/dev/run-unit-tests.ts"] += "\n// unrelated runner edit";
  expect(guard()).toEqual([]);
  sources["src/candidate.test.ts"] += '; spawn("python3", ["scripts/another-helper.py"])';
  expect(guard()).toEqual([expect.stringContaining("unreviewed")]);
});

it("names a changed bound fixture and its exact refresh command", () => {
  const sources: Record<string, string> = { "src/candidate.test.ts": 'spawn("bash", ["tests/script.sh"])', "tests/script.sh": "echo reviewed" };
  const files = new Set(Object.keys(sources)), read = (file: string) => sources[file]!;
  const reviewed = { resource: "process", files: ["src/candidate.test.ts"], fixtureRoots: { "tests/script.sh": fixtureFileDigest(read("tests/script.sh")) } };
  sources["tests/script.sh"] = "echo changed";
  const refusal = serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { scripts: reviewed } }, [], files, read).join("\n");
  expect(refusal).toContain("scripts:");
  expect(refusal).toContain("tests/script.sh");
  expect(refusal).toContain("sha256=");
  expect(refusal).toContain("pnpm test:fixtures:refresh scripts");
});

it("refuses a new unreviewed literal script reached through a test helper", () => {
  const sources: Record<string, string> = { "src/candidate.test.ts": 'export * from "../tests/helper"', "tests/helper.ts": 'spawn("bash", ["scripts/new-tool.sh"])', "scripts/new-tool.sh": "echo unreviewed" };
  const refusal = serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { scripts: { resource: "process", files: ["src/candidate.test.ts"], fixtureRoots: {} } } }, [], new Set(Object.keys(sources)), file => sources[file]!).join("\n");
  expect(refusal).toContain("unreviewed");
  expect(refusal).toContain("scripts/new-tool.sh");
  expect(refusal).toContain("pnpm test:fixtures:refresh scripts");
  sources["tests/helper.ts"] = 'runTool("scripts/new-tool.sh")';
  expect(serialGroupProblems({ parallel: [], dbIsolated: [], serialGroups: { scripts: { resource: "process", files: ["src/candidate.test.ts"], fixtureRoots: {} } } }, [], new Set(Object.keys(sources)), file => sources[file]!)).toEqual([expect.stringContaining("scripts/new-tool.sh")]);
});


it("derives finite source-copy lists, copied directory members and imported fixture helpers", async () => {
  const { processFixtureFiles } = await import("./unit-test-fixtures");
  const sources: Record<string, string> = {
    "src/candidate.test.ts": 'const tools = path.resolve("scripts/tools"); cpSync(tools, destination); for (const name of ["one.sh", "two.sh"]) copyFileSync(`scripts/${name}`, destination); writeFileSync("scripts/generated.sh", "fake"); spawn("node", ["tests/entry.mjs"]);',
    "scripts/tools/a.sh": "echo a", "scripts/tools/b.py": "print('b')",
    "scripts/one.sh": "echo one", "scripts/two.sh": "echo two", "scripts/generated.sh": "not read",
    "scripts/unrelated.sh": "echo unrelated", "tests/entry.mjs": 'export * from "./helper.mjs"', "tests/helper.mjs": "export const value = 1",
  };
  expect(processFixtureFiles(["src/candidate.test.ts"], new Set(Object.keys(sources)), file => sources[file]!)).toEqual([
    "scripts/one.sh", "scripts/tools/a.sh", "scripts/tools/b.py", "scripts/two.sh", "tests/entry.mjs", "tests/helper.mjs",
  ]);
});
