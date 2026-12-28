import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import performance from "../../config/gate/performance-lane.json";
import reviewedGroups from "../../config/unit-test-groups.json";
import { expect, it } from "vitest";
import { planRepositoryChangeGate, resolveMappedBrowserSpecs, selectChangeGate, testTierProblems, type TestTiers, type ChangeGateInputs } from "./change-selection";
import { repositoryInputClosure } from "./gate-slow-list";
import type { GateMap } from "./gate-tier";
import type { UnitTestGroups } from "./unit-test-groups";

const unit = "src/tool.test.ts";
const map: GateMap = { specPattern: "tests/e2e/*.spec.ts", smokeSpecs: [], rules: [] };
const base = "a".repeat(40);
const head = "b".repeat(40);
const tiers: ChangeGateInputs = { base, head, performance, unit: { [unit]: { tier: "select", triggers: ["src/shared.ts", "config/tool.json"] } }, browser: {} };
const groups: UnitTestGroups = { parallel: [], dbIsolated: [] };
const sources = new Map([
  [unit, 'import "./tool"; readFileSync("config/tool.json");'],
  ["src/tool.ts", 'export * from "./shared"; import "./application/service";'],
  ["src/application/service.ts", ""],
  ["src/shared.ts", ""],
  ["config/tool.json", "{}"],
]);
const closureOf = (file: string) => repositoryInputClosure(file, new Set(sources.keys()), path => sources.get(path) ?? "");

it.each([
  ["under a nested dot-directory", "src/tools/.hidden/nested/tool.test.ts", false],
  ["beside an unrelated dangling symlink", unit, true],
] as const)("keeps a changed test selected %s", (_scenario, file, danglingLink) => {
  const startingDirectory = process.cwd();
  const directory = mkdtempSync(join(tmpdir(), "scopesigma-change-selection-"));
  try {
    process.chdir(directory);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "");
    if (danglingLink) symlinkSync("missing.ts", "src/unrelated.ts");

    const { plan } = planRepositoryChangeGate([file], map, tiers, groups);
    expect(plan.unit.files).toEqual([file]);
  } finally {
    process.chdir(startingDirectory);
    rmSync(directory, { recursive: true, force: true });
  }
});

it("honours explicit triggers and binds the plan to its base and head", () => {
  const plan = selectChangeGate(["src/shared.ts"], map, tiers, groups, closureOf);
  expect(plan).toMatchObject({ base, head, unit: { files: [unit] } });
  expect(plan.reasons).toContainEqual({ suite: unit, decision: "RUNS", reason: "src/shared.ts matches src/shared.ts" });
});

it.each([
  ["src/application/service.ts", "a transitive product import"],
  ["config/tool.json", "a literal repository input"],
])("selects a test for %s through %s without matching triggers", (changed) => {
  const noTrigger = { ...tiers, unit: { [unit]: { tier: "select" as const, triggers: ["src/shared.ts"] } } };
  const plan = selectChangeGate([changed], map, noTrigger, groups, closureOf);
  expect(plan.unit.files).toEqual([unit]);
});

it.each([
  ["src/db/schema.ts", "src/db/schema.ts matches src/db/**"],
  ["src/domain/fixture/calculate-rollups.ts", null],
  ["src/shared/fixture-uuid.ts", null],
  ["src/unrelated.ts", null],
])("selects recovery for %s only through its fixed paths", (path, reason) => {
  const file = "tests/recovery/fixture.test.ts";
  const inputs: ChangeGateInputs = { ...tiers, unit: { [file]: { tier: "select", triggers: ["src/domain/fixture/calculate-rollups.ts"] } } };
  const plan = selectChangeGate([path], { ...map, recoveryTriggers: ["src/db/**"] }, inputs, groups,
    () => new Set(["src/shared/fixture-uuid.ts"]));
  expect(plan.unit.recovery).toBe(reason !== null);
  expect(plan.reasons).toContainEqual({
    suite: "recovery", decision: reason ? "RUNS" : "SKIPPED", reason: reason ?? "no changed path selects it",
  });
});

it("keeps nightly tests deferred when only a dependency changes", () => {
  const nightly: ChangeGateInputs = { ...tiers, unit: { [unit]: { tier: "nightly" } } };
  const plan = selectChangeGate(["src/shared.ts"], map, nightly, groups, closureOf);
  expect(plan.unit.files).toEqual([]);
  expect(plan.reasons).toContainEqual({ suite: unit, decision: "SKIPPED", reason: "nightly tier" });
});

it("selects a test when a referenced literal path has been removed", () => {
  const noTrigger: ChangeGateInputs = { ...tiers, unit: { [unit]: { tier: "select", triggers: ["src/shared.ts"] } } };
  const unresolved = (file: string) => ({ files: closureOf(file), unresolved: ["config/tool.json"] });
  const plan = selectChangeGate(["src/unrelated.ts"], map, noTrigger, groups, unresolved);
  expect(plan.unit.files).toEqual([unit]);
  expect(plan.reasons).toContainEqual({ suite: unit, decision: "RUNS", reason: "unresolved repository reference: config/tool.json" });
});

it("selects the entire serial group through a hash-bound fixture input", () => {
  const fixture = "scripts/ops/deploy/probe.sh";
  const grouped = { ...groups, serialGroups: { deploy: { resource: "none", files: [unit], fixtureRoots: { [fixture]: "hash" } } } };
  const plan = selectChangeGate([fixture], map, tiers, grouped, closureOf);
  expect(plan.unit.groups).toEqual(["deploy"]);
  expect(plan.unit.files).toEqual([]);
  expect(plan.reasons).toContainEqual({ suite: "deploy", decision: "RUNS", reason: `${fixture} is a reviewed fixture input` });
});

it("selects a directory scanner through a declared glob when a new file is added", () => {
  const scanner = { ...tiers, unit: { [unit]: { tier: "select" as const, triggers: ["src/tool.ts"], scans: ["scripts/tools/**"] } } };
  const plan = selectChangeGate(["scripts/tools/new.sh"], map, scanner, groups, closureOf);
  expect(plan.unit.files).toEqual([unit]);
  expect(plan.reasons).toContainEqual({ suite: unit, decision: "RUNS", reason: "scripts/tools/new.sh matches scripts/tools/** (repository scan)" });
});

it("runs a changed test even when its tier is nightly and its closure is unavailable", () => {
  const nightly = { ...tiers, unit: { [unit]: { tier: "nightly" as const } } };
  const plan = selectChangeGate([unit], map, nightly, groups, () => new Set());
  expect(plan.unit.files).toEqual([unit]);
  expect(plan.reasons).toContainEqual({ suite: unit, decision: "RUNS", reason: "test file changed" });
});

it("keeps core files on and excludes unselected files from always-on Vitest projects", () => {
  const partition = { parallel: ["src/default-core.test.ts", unit], dbIsolated: ["src/db-core.test.ts"] };
  const coreTiers = { ...tiers, unit: { ...tiers.unit, "src/serial-core.test.ts": { tier: "core" as const },
    "src/serial-skipped.test.ts": { tier: "select" as const, triggers: ["src/shared.ts"] },
  } };
  const skipped = selectChangeGate(["src/unrelated.ts"], map, coreTiers, partition, closureOf);
  expect(skipped.unit.coreExcludes).toEqual(["src/serial-skipped.test.ts", unit]);
  expect(skipped.reasons).toContainEqual({ suite: "src/serial-core.test.ts", decision: "RUNS", reason: "always-on unit test" });
  expect(skipped.reasons).toContainEqual({ suite: unit, decision: "SKIPPED", reason: "no changed path selects it" });
  const selected = selectChangeGate(["src/shared.ts"], map, coreTiers, partition, closureOf);
  expect(selected.unit.coreExcludes).toEqual([]);
  expect(selected.unit.files).toEqual(["src/serial-skipped.test.ts", unit]);
});

it("selects a serial group when a member trigger matches the changed code", () => {
  const grouped = { ...groups, serialGroups: { deploy: { resource: "none", files: [unit] } } };
  expect(selectChangeGate(["src/shared.ts"], map, tiers, grouped, closureOf).unit.groups).toEqual(["deploy"]);
});

it("keeps write-protocol on and selects recovery, performance and integrity on their triggers", () => {
  const configured = { ...map, recoveryTriggers: ["src/db/**"], integrityTriggers: ["src/db/**"] };
  const grouped = { ...groups, serialGroups: {
    "write-protocol": { resource: "none", files: ["src/write.test.ts"] },
    "integrity-audit": { resource: "none", files: ["src/audit.test.ts"] },
  } };
  const unrelated = selectChangeGate(["public/a.svg"], configured, tiers, grouped, closureOf);
  expect(unrelated.unit).toMatchObject({ groups: ["write-protocol"], recovery: false, performance: false });
  const server = selectChangeGate(["src/db/connection.ts"], configured, tiers, grouped, closureOf);
  expect(server.unit).toMatchObject({ groups: ["integrity-audit", "write-protocol"], recovery: true, performance: true });
});

it("selects mapped tags, changed whole specs and the isolated projects they need", () => {
  const smoke = "tests/e2e/import.spec.ts";
  const mapped = "tests/e2e/scope.spec.ts";
  const changed = "tests/e2e/tour.spec.ts";
  const deferred = "tests/e2e/backup.spec.ts";
  const untagged = "tests/e2e/report.spec.ts";
  const browserTiers: ChangeGateInputs = { ...tiers, browser: {
    [smoke]: { tier: "smoke", project: "chromium-project-import" },
    [mapped]: { tier: "select" },
    [untagged]: { tier: "select" },
    [changed]: { tier: "nightly", project: "chromium-guided-tour" },
    [deferred]: { tier: "nightly", project: "chromium-backup" },
  } };
  const browserMap: GateMap = { ...map, rules: [
    { pattern: "src/**", class: "change", reason: "application", specs: [mapped, changed, deferred, untagged] },
  ] };
  const plan = selectChangeGate(["src/scope.ts", changed], browserMap, browserTiers, groups, closureOf);
  resolveMappedBrowserSpecs(plan, [
    { file: mapped, title: "core flow", case: "core flow", tags: ["@core"], project: "chromium", skipped: false },
    { file: untagged, title: "report", case: "report", tags: [], project: "chromium", skipped: false },
    { file: untagged, title: "skipped flow", case: "skipped flow", tags: ["@smoke"], project: "chromium", skipped: true },
  ]);
  expect(plan.browser).toEqual({
    smokeTag: "@smoke", specs: [mapped], wholeSpecs: [untagged, changed], isolated: ["guided-tour", "project-import"],
  });
  expect(plan.reasons).toEqual(expect.arrayContaining([
    { suite: smoke, decision: "RUNS", reason: "always-on @smoke tests" },
    { suite: mapped, decision: "RUNS", reason: "src/scope.ts maps to this spec (tagged cases only)" },
    { suite: changed, decision: "RUNS", reason: "changed spec runs whole" },
    { suite: untagged, decision: "RUNS", reason: "src/scope.ts maps to this spec (runs whole)" },
    { suite: deferred, decision: "SKIPPED", reason: "nightly tier" },
  ]));
  expect(JSON.parse(JSON.stringify(plan))).toEqual(plan);
});

it("reports unknown files and tiers, misplaced core files, and undeclared repository scans", () => {
  const scanner = "src/scan.test.ts";
  const fixtures = {
    unit: {
      "src/unknown.test.ts": { tier: "select" },
      [unit]: { tier: "invalid" },
      "src/grouped.test.ts": { tier: "core" },
    },
    browser: { "tests/e2e/unknown.spec.ts": { tier: "invalid" } },
  } as unknown as TestTiers;
  const installed = new Set([unit, scanner, "src/grouped.test.ts"]);
  const grouped = { ...groups, serialGroups: { deploy: { resource: "none", files: ["src/grouped.test.ts"] } } };
  expect(testTierProblems(fixtures, grouped, installed, () => "readdirSync(root)")).toEqual(expect.arrayContaining([
    "src/unknown.test.ts: unknown unit test file",
    "src/tool.test.ts: unknown unit tier invalid",
    "src/grouped.test.ts: core test belongs to serial-deploy",
    "src/scan.test.ts: directory scan in src/scan.test.ts needs scans globs",
    "tests/e2e/unknown.spec.ts: unknown browser spec",
    "tests/e2e/unknown.spec.ts: unknown browser tier invalid",
  ]));
});

it("guards literal references and directory reads reached through a helper", () => {
  const helper = "src/tool.ts";
  const fixture = "scripts/tools/seed.json";
  const source = new Map([[unit, 'import "./tool"'], [helper, 'readdirSync(root); readFileSync("scripts/tools/seed.json")'], [fixture, "{}"]]);
  const onlyHelper = { ...tiers, unit: { [unit]: { tier: "select" as const, triggers: [helper] } } };
  expect(testTierProblems(onlyHelper, groups, new Set(source.keys()), file => source.get(file) ?? "")).toEqual([
    `${unit}: triggers do not cover ${fixture}`,
    `${unit}: directory scan in ${helper} needs scans globs`,
  ]);
});

it.each([
  ["sh", "git grep -n TODO -- src/features"],
  ["sh", "git -C . --no-pager grep -n TODO -- src/features"],
  ["sh", "git ls-files -- src/features"],
  ["sh", "git ls-tree -r HEAD -- src/features"],
  ["sh", "git diff --name-only HEAD -- src/features"],
  ["sh", "git diff --name-status HEAD -- src/features"],
  ["sh", "git log --name-only -- src/features"],
  ["sh", "git show --name-only HEAD -- src/features"],
  ["sh", "git status -z -- src/features"],
  ["sh", "git status -s -- src/features"],
  ["sh", "git status -sz -- src/features"],
  ["sh", "git status --short -- src/features"],
  ["sh", "git status --porcelain -- src/features"],
  ["sh", "git status --porcelain=v1 -- src/features"],
  ["sh", "git for-each-ref refs/heads", false],
  ["sh", "git diff HEAD -- src/features", false],
  ["py", 'subprocess.run(["git", "grep", "-n", "TODO", "--", "src/features"])'],
  ["sh", "find src/features -type f"],
  ["sh", "if find src/features -name '*.legacy' | grep -q .; then exit 1; fi"],
  ["sh", "while find src/features -type f; do break; done"],
  ["sh", "if false; then :; elif find src/features -type f; then :; fi"],
  ["sh", "! find src/features -type f"],
  ["sh", "printf '%s' input | find src/features -type f"],
  ["sh", "files=$(find src/features -type f)"],
  ["sh", "files=$(rg --files src/features)"],
  ["sh", 'rg "--files" src/features'],
  ["sh", `rg --'fi'"les" src/features`],
  ["sh", 'rg --hidden \\\n--files src/features'],
  ["sh", '"fd" "--type" f src/features'],
  ["sh", '"find" src/features -type f'],
  ["sh", '"tree" "-fi" src/features'],
  ["sh", 'git "ls"-files -- src/features'],
  ["sh", `for file in src/features/*.ts; do printf '%s' "$file"; done`],
  ["sh", `while read -r file; do cat "$file"; done < <(printf '%s\\n' src/features/*)`],
  ["sh", `case "$mode" in scan) cat src/features/*.ts ;; esac`],
  ["sh", `case "$file" in src/features/*.ts) printf "%s" "$file" ;; esac`],
  ["sh", `for hook in "$evidence/hooks/$phase"/*; do report "$hook"; done`],
  ["sh", `for old in "$private"/compose-run.* "$staging"/compose-run.*; do report "$old"; done`],
  ["sh", 'files=(src/features/*); printf "%s" "${files[@]}"'],
  ["sh", 'files=( * ); printf "%s" "${files[@]}"'],
  ["sh", 'files=("$root"/src/features/part?.ts); for file in "${files[@]}"; do cat "$file"; done'],
  ["sh", "ls src/features/*.ts"],
  ["sh", "cat src/features/*"],
  ["sh", `files="$(printf '%s' src/features/*.ts)"`],
  ["sh", "cat src/features/[ab].ts"],
  ["sh", 'grep -rq "pattern" src/features'],
  ["sh", 'grep --dereference-recursive "pattern" src/features'],
  ["sh", 'rg "pattern" src/features'],
  ["py", 'os.walk("src/features")'],
  ["py", 'os.fwalk("src/features")'],
  ["py", 'os.scandir("src/features")'],
  ["py", 'os.listdir("src/features")'],
  ["py", 'glob.glob("src/features/*")'],
  ["py", 'glob.iglob("src/features/*")'],
  ["py", 'from glob import glob; glob("src/features/**/*.tsx", recursive=True)'],
  ["py", 'fnmatch.filter(names, "*.tsx")'],
  ["py", 'fnmatch.filterfalse(names, "*.tsx")'],
  ["py", 'Path("src/features").iterdir()'],
  ["py", 'Path("src/features").glob("*.tsx")'],
  ["py", 'Path("src/features").rglob("*.tsx")'],
  ["py", 'shutil.copytree("src/features", target)'],
  ["py", 'shutil.rmtree("src/features")'],
  ["py", 'shutil.make_archive(target, "zip", "src/features")'],
  ["py", 'shutil.unpack_archive(archive, target)'],
  ["py", 'subprocess.run(["find", "src/features", "-type", "f"])'],
  ["py", 'subprocess.run(["fd", "pattern", "src/features"])'],
  ["py", 'subprocess.run(["tree", "src/features"])'],
  ["py", 'subprocess.run(["ls", "src/features"])'],
  ["py", 'subprocess.run(["git", "ls-files", "--", "src/features"])'],
  ["py", 'subprocess.run(["rg", "--hidden", "--files", "src/features"])'],
  ["py", `subprocess.run('rg "--files" src/features', shell=True)`],
] satisfies Array<[string, string, boolean?]>)("checks scan declarations for a nested %s helper running %s", (extension, command, expectsScan: boolean = true) => {
  const launcher = "scripts/tools/launch.sh";
  const helper = `scripts/tools/walk.${extension}`;
  const feature = "src/features/example.ts";
  const sources = new Map([
    [unit, 'spawnSync("bash", ["scripts/tools/launch.sh"]);'],
    [launcher, `${extension === "sh" ? "bash" : "python3"} ${helper}`],
    [helper, command],
    [feature, ""],
  ]);
  const files = new Set(sources.keys());
  const read = (file: string) => sources.get(file) ?? "";
  const entry = { tier: "select" as const, triggers: [launcher] };
  const missing = { ...tiers, unit: { [unit]: entry } };
  expect(testTierProblems(missing, groups, files, read)).toEqual(
    expectsScan ? [`${unit}: directory scan in ${helper} needs scans globs`] : [],
  );
  const closure = (file: string) => repositoryInputClosure(file, files, read);
  expect(selectChangeGate([feature], map, missing, groups, closure).unit.files).toEqual([]);
  const declared = { ...tiers, unit: { [unit]: { ...entry, scans: expectsScan ? ["src/features/**"] : [] } } };
  expect(testTierProblems(declared, groups, files, read)).toEqual([]);
  expect(selectChangeGate([feature], map, declared, groups, closure).unit.files).toEqual(expectsScan ? [unit] : []);
});

it("selects release preflight when the builder invoked by its shell fixture changes", () => {
  const path = "scripts/build-release-bundle.sh";
  const releasePreflight = "src/verification/release-preflight.test.ts";
  const gateMap = JSON.parse(readFileSync("config/gate/gate-map.json", "utf8")) as GateMap;
  const testTiers = JSON.parse(readFileSync("config/gate/test-tiers.json", "utf8")) as TestTiers;
  const { plan } = planRepositoryChangeGate([path], gateMap, { ...tiers, ...testTiers }, reviewedGroups);
  expect(plan.unit.files).toContain(releasePreflight);
  expect(plan.reasons).toContainEqual({
    suite: releasePreflight, decision: "RUNS", reason: `${path} is a static repository input`,
  });
});

it("rejects demotion of an invariant detector pinned to core", () => {
  const demoted = { ...tiers, unit: { [unit]: { tier: "select" as const, pinnedCore: true, reason: "detects write bypass", triggers: ["src/**"] } } };
  expect(testTierProblems(demoted, groups, new Set([unit]), () => "")).toEqual([
    `${unit}: pinned invariant test must stay core with a reason`,
  ]);
});

it("leaves the separate unit group test off changes to other test files", () => {
  const guard = "src/verification/unit-test-groups.test.ts";
  const reviewed = { ...tiers, unit: { [guard]: { tier: "select" as const, triggers: ["src/verification/**"] } } };
  const plan = selectChangeGate(["src/verification/other.test.ts"], map, reviewed, groups, closureOf);
  expect(plan.unit.files).toEqual(["src/verification/other.test.ts"]);
});

it("keeps the measured core unit set and seven nightly browser specs valid", () => {
  const files = new Set([
    ...globSync(["**/*", ".*"], { exclude: ["**/node_modules", ".git", ".env", ".next", ".tmp", ".recovery-worker", ".recovery-worker.build.lock", "reports/private", "test-results"] }).filter(path => statSync(path).isFile()),
  ]);
  const manifest = JSON.parse(readFileSync("config/gate/test-tiers.json", "utf8")) as TestTiers;
  expect(Object.values(manifest.unit).filter(entry => entry.tier === "core")).toHaveLength(252);
  for (const file of [
    "src/application/write-protocol-bypass.test.ts",
    "src/application/auth/request-actor-boundary.test.ts",
    "src/application/diagnostics/boundary.test.ts",
    "src/verification/database-connection-guards.test.ts",
    "src/verification/database-test-optin-guards.test.ts",
    "src/verification/gate-slow-list.test.ts",
    "src/verification/gate-tier.test.ts",
  ]) {
    expect(manifest.unit[file], file).toMatchObject({ tier: "core", pinnedCore: true });
  }
  expect(Object.values(manifest.browser).filter(entry => entry.tier === "nightly")).toHaveLength(7);
  expect(testTierProblems(manifest, reviewedGroups, files, file => readFileSync(file, "utf8"), new Set(performance.files))).toEqual([]);
});

it("rejects a partial revision before planning", () => {
  expect(() => selectChangeGate([], map, { ...tiers, base: "abc" }, groups, closureOf)).toThrow();
});
