#!/usr/bin/env node
// Run with pnpm exec tsx from a clean linked task worktree. --run requires an
// isolated Compose project and the host's heavy-run slot. See tests/gate-parity/README.md.
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import ts from "typescript";
import { browserReportCases } from "../../src/verification/browser-cases.mjs";

const exec = promisify(execFile);
const repo = fileURLToPath(new URL("../../", import.meta.url));
const manifestPath = "config/gate/parity.json";
const planted = "tests/gate-parity/planted";
const historyMappingsPath = "tests/gate-parity/history-mappings.json";
const selectionKinds = new Set(["closure", "trigger", "scan", "mapped @core", "isolated project"]);
const requiredAreas = new Set(["data-writes", "access", "migrations"]);
const historicalClasses = new Set(["REAL-PRODUCT", "REAL-TOOLING", "TEST-UNDER-CHANGE"]);
const retirementTest = /^(?:src\/verification\/|tests\/(?:gate-parity|release|recovery|operations|deploy)\/|scripts\/(?:dev\/(?:gate[-.]|wave\/)|ops\/|release\/)).*\.test\.[cm]?[jt]s$/;
const readJson = file => JSON.parse(readFileSync(file, "utf8"));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const dirty = cwd => git(cwd, "status", "--porcelain", "--untracked-files=all").length > 0;
const splitPaths = output => output.split("\0").filter(Boolean);
const escapeRegex = text => text.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
const isBrowser = file => file.startsWith("tests/e2e/");
const isRecovery = file => file.startsWith("tests/recovery/");
const caseParts = name => name.split(/\s+[›>]\s+/);
const caseName = name => caseParts(name).join(" > ");
const identity = row => JSON.stringify([row.file, caseName(row.case), row.project ?? null]);
const historicalIdentity = (file, name) => JSON.stringify([file, caseName(name)]);

function matchingCases(rows, expected) {
  const name = caseName(expected.case);
  return rows.filter(row => (row.file === undefined || row.file === expected.file)
    && (!expected.project || row.project === expected.project)
    && (caseName(row.case) === name || (caseParts(name).length === 1 && (
      row.title === name || (expected.variants && row.title?.startsWith(name + " "))
    ))));
}


export function selectionFor(test, plan, { groups, performance, tags }) {
  const reason = suite => plan.reasons.find(row => row.suite === suite)?.reason;
  const result = (kind, why, mechanism) => ({ kind, reason: why, ...(mechanism && { mechanism }) });
  const selectedUnit = why => result("selected", why, why?.endsWith("(repository scan)") ? "scan"
    : why?.endsWith("is a static repository input") ? "closure" : why?.includes(" matches ") ? "trigger" : undefined);
  if (isBrowser(test.file)) {
    if (tags.includes("@smoke")) return result("always-on", "case is tagged @smoke");
    const isolated = test.project && plan.browser.isolated?.includes(test.project.replace(/^chromium-/, ""));
    if (plan.browser.wholeSpecs.includes(test.file)) return result("selected", reason(test.file) ?? "selected spec runs whole",
      isolated ? "isolated project" : undefined);
    if (plan.browser.specs.includes(test.file) && tags.includes("@core")) {
      return result("selected", reason(test.file), isolated ? "isolated project" : "mapped @core");
    }
    return result("not selected", plan.browser.specs.includes(test.file)
      ? "mapped spec case needs @core or @smoke"
      : "case needs @smoke, or @core and a gate-map rule matching the touched path");
  }
  if (isRecovery(test.file)) return result(plan.unit.recovery ? "selected" : "not selected", reason("recovery"));
  if (performance.files.includes(test.file)) return result(plan.unit.performance ? "selected" : "not selected", reason("performance"));
  const group = Object.entries(groups.serialGroups ?? {}).find(([, entry]) => entry.files.includes(test.file))?.[0];
  if (group && plan.unit.groups.includes(group)) return group === "write-protocol" ? result("always-on", reason(group)) : selectedUnit(reason(group));
  if (plan.unit.files.includes(test.file)) return selectedUnit(reason(test.file));
  if (reason(test.file) === "always-on unit test") return result("always-on", reason(test.file));
  return result("not selected", reason(group ?? test.file) ?? "test was not in the change plan");
}

export async function measurePatch(expected, { runExpected, runSelected, withPatch, now, expectedCaseRequired = false }) {
  const start = now(), runs = {};
  function summarizeRun({ passed, lanes, ...rest }) {
    return { ...rest, passedCount: passed.length, ...(lanes && { lanes: lanes.map(summarizeRun) }) };
  }
  const outcome = (verdict, reason) => ({ verdict, reason, seconds: Math.round(now() - start) / 1000,
    runs: Object.fromEntries(Object.entries(runs).map(([label, run]) => [label, summarizeRun(run)])) });
  runs.cleanExpected = await runExpected("clean-expected");
  const cleanCases = matchingCases(runs.cleanExpected.passed, expected);
  const cleanIdentities = new Set(cleanCases.map(identity));
  if (runs.cleanExpected.status !== "pass" || !cleanCases.length || (!expected.variants && cleanCases.length !== 1)
    || cleanIdentities.size !== cleanCases.length) {
    return outcome("error", "The expected case did not pass on clean code");
  }
  const matches = row => cleanIdentities.has(identity(row));
  await withPatch(async () => {
    runs.patchedExpected = await runExpected("patched-expected");
    if (runs.patchedExpected.status !== "error") runs.patchedSelected = await runSelected("patched-selected");
  });
  const { patchedExpected, patchedSelected } = runs;
  if (patchedExpected.status === "error" || !patchedSelected || patchedSelected.status === "error") return outcome("error", "Runner failed without valid test evidence");
  const patchedIdentities = new Set([...patchedExpected.failed, ...patchedExpected.passed].map(identity));
  if (!cleanCases.every(row => patchedIdentities.has(identity(row)))) {
    return outcome("error", "The expected case did not run on patched code");
  }
  const expectedFailures = new Set(patchedExpected.failed.filter(matches).map(identity));
  if (patchedSelected.failed.some(row => expectedFailures.has(identity(row)))) return outcome("change", "The expected case failed in the selected tests");
  if (patchedSelected.setupErrors?.length) return outcome("error", "Runner failed without valid test evidence");
  if (expectedCaseRequired && patchedSelected.status === "fail") {
    return outcome("error", "Other selected tests failed before the intended case demonstrated coverage");
  }
  if (patchedSelected.status === "fail") {
    // A different failing case counts only if that same selection passes on clean code.
    runs.cleanSelected = await runSelected("clean-selected");
    if (runs.cleanSelected.status !== "pass") return outcome("error", "The same selection failed on clean code");
    const confirmed = patchedSelected.failed.every(failed =>
      runs.cleanSelected.passed.some(clean => identity(clean) === identity(failed)));
    return confirmed
      ? outcome("change", "Other selected cases failed only with the patch")
      : outcome("error", "A failing selected case did not run on clean code");
  }
  return expectedFailures.size
    ? outcome("nightly", "The expected case failed and the selected tests passed")
    : outcome("missed", "The expected case and the selected tests both passed");
}

export function assess(patches, history) {
  const byArea = {}, bySelectionKind = {};
  const counts = { run: 0, planned: 0, planningErrors: 0, change: 0, nightly: 0, missed: 0, error: 0 };
  const blockers = [];
  for (const patch of patches) {
    const area = byArea[patch.area] ??= { "always-on": 0, selected: 0, "not selected": 0 };
    if (patch.selection) area[patch.selection.kind]++;
    const verdict = patch.measurement?.verdict;
    if (verdict) { counts.run++; counts[verdict]++; }
    else if (patch.error) counts.planningErrors++;
    else counts.planned++;
    const selectionKind = patch.selectionKind ?? patch.selection?.mechanism ?? patch.selection?.kind ?? "unknown";
    const coverage = bySelectionKind[selectionKind] ??= { measured: 0, caught: 0, planned: 0, planningErrors: 0, rate: null };
    if (verdict) {
      coverage.measured++;
      if (verdict === "change") coverage.caught++;
      coverage.rate = coverage.caught / coverage.measured;
    } else if (patch.error) coverage.planningErrors++;
    else coverage.planned++;
    const label = patch.id + " " + patch.description;
    if (patch.error) blockers.push(label + " — " + patch.error);
    else if (!verdict) blockers.push(label + " — planned only");
    else if (verdict === "error" || verdict === "missed") blockers.push(label + " — " + patch.measurement.reason);
    else if (verdict === "nightly" && (patch.selectionKind || requiredAreas.has(patch.area) || !patch.nightOnlyReason?.trim())) {
      blockers.push(label + (patch.selectionKind || requiredAreas.has(patch.area) ? " — requires per-change coverage" : " — night-only reason required"));
    }
  }
  const caught = counts.change + counts.nightly;
  const share = caught ? counts.change / caught : 0;
  if (share < 0.8) blockers.push("Per-change share is below 80% of caught patches");
  for (const row of history.filter(row => row.class === "REAL-PRODUCT"
    ? !["change", "full"].includes(row.tier) : row.retired && row.tier === "unknown")) {
    blockers.push(row.retired
      ? "Historical retirement " + row.head + " — " + row.reason
      : "Historical product failure " + row.head + " " + row.file + " " + row.case + " — " + row.tier);
  }
  const historyCounts = {};
  for (const { tier } of history) historyCounts[tier] = (historyCounts[tier] ?? 0) + 1;
  return { counts, byArea, bySelectionKind, share, historyCounts, accepted: blockers.length === 0, blockers };
}

async function createPlanner(root, head, casesFor) {
  const [{ selectChangeGate, resolveMappedBrowserSpecs }, { selectGate }, { repositoryInputClosure }, { loadPerformanceLaneConfig }] =
    await Promise.all([
      import("../../src/verification/change-selection.ts"),
      import("../../src/verification/gate-tier.ts"),
      import("../../src/verification/gate-slow-list.ts"),
      import("../../src/verification/performance-lane.ts"),
    ]);
  const map = readJson(join(root, "config/gate/gate-map.json"));
  const tiers = readJson(join(root, "config/gate/test-tiers.json"));
  const groups = readJson(join(root, "config/unit-test-groups.json"));
  const performance = loadPerformanceLaneConfig(undefined, pathToFileURL(join(root, "config") + sep));

  function planFor(cwd, paths, base = head, revision = head) {
    const inventory = new Set(splitPaths(git(cwd, "ls-files", "--cached", "--others", "--exclude-standard", "-z")));
    const files = new Set([...inventory, ...paths]);
    const source = new Map();
    const read = file => {
      if (!source.has(file)) source.set(file, inventory.has(file) && existsSync(join(cwd, file)) ? readFileSync(join(cwd, file), "utf8") : "");
      return source.get(file);
    };
    const plan = selectChangeGate(paths, map, {
      ...tiers, performance, base, head: revision,
      unitInventory: [...inventory].filter(file => /^src\/.*\.test\.ts$/.test(file)),
    }, groups, file => {
      const unresolved = new Set();
      const closure = repositoryInputClosure(file, files, read, missing => unresolved.add(missing));
      for (const dependency of closure) if (dependency !== file && !inventory.has(dependency)) unresolved.add(dependency);
      return { files: closure, unresolved: [...unresolved].sort() };
    });
    resolveMappedBrowserSpecs(plan, plan.browser.specs.flatMap(casesFor));
    const gate = selectGate(paths, map);
    return { plan, tier: gate.tier, gateReason: gate.reason, classify: (test, tags = []) => {
      if (isBrowser(test.file)) {
        const cases = matchingCases(casesFor(test.file), test);
        if (cases.length === 1) tags = cases[0].tags;
      }
      return selectionFor(test, plan, { groups, performance, tags });
    } };
  }
  return planFor;
}

// Read literal test declarations from committed source without loading old suites.
function hasNamedCase(file, source, name) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const expected = caseParts(name);
  const declaresCase = (node, suites) => {
    if (ts.isCallExpression(node)) {
      const [title] = node.arguments;
      if (title && ts.isStringLiteralLike(title)) {
        let callee = node.expression;
        while (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee)) callee = callee.expression;
        if (ts.isIdentifier(callee)) {
          if (callee.text === "describe" || callee.text === "suite") suites = [...suites, title.text];
          if (callee.text === "it" || callee.text === "test") {
            const actual = expected.length === 1 ? [title.text] : [...suites, title.text];
            if (actual.length === expected.length && actual.every((part, index) => part === expected[index])) return true;
          }
        }
      }
    }
    return ts.forEachChild(node, child => declaresCase(child, suites) || undefined);
  };
  return declaresCase(tree, []);
}

export function createRetirementCheck(runGit, head) {
  // The gate workflow uses origin/main for its integration base.
  const main = runGit("rev-parse", "--verify", "--quiet", "origin/main^{commit}").trim();
  const base = runGit("merge-base", head, main).trim();
  const isAncestor = (ancestor, revision) => {
    try {
      runGit("merge-base", "--is-ancestor", ancestor, revision);
      return true;
    } catch (error) {
      if (error.status === 1 || error.status === 128) return false;
      throw error;
    }
  };
  const hasCase = (revision, { file, case: name }) =>
    Boolean(runGit("ls-tree", "--full-tree", revision, "--", file))
    && hasNamedCase(file, runGit("show", `${revision}:${file}`), name);

  return mapping => {
    const { file, case: name, retired } = mapping;
    const label = `${file} > ${name}`;
    if (retired.commit) {
      if (!isAncestor(retired.commit + "^{commit}", base)) {
        return `${label}: removal revision ${retired.commit} is not an ancestor of the main merge base`;
      }
    } else if (isAncestor(head, main)) {
      return `${label}: HEAD is already contained in origin/main. Replace removedBy with a removal commit on main.`;
    } else if (hasCase(head, mapping)) {
      return `${label}: the case is still present at HEAD`;
    } else if (!hasCase(base, mapping)) {
      return `${label}: the case is absent at the merge base with origin/main`;
    }
  };
}

export function replayHistory(rows, { planFor, diffFor, casesFor, retirementProblem, mappings = [] }) {
  const byCase = new Map(mappings.map(entry => [historicalIdentity(entry.file, entry.case), entry]));
  if (byCase.size !== mappings.length || mappings.some(({ current, retired }) => current
    ? retired || !current.file || !current.case
    : !retired?.reason?.trim() || (retired.removedBy === undefined
      ? !/^[0-9a-f]{7,40}$/.test(retired.commit)
      : retired.removedBy !== "this-change" || retired.commit !== undefined))) {
    throw new Error("History mappings must name one current case or an evidenced retirement per identifier");
  }
  const decisions = new Map();
  return rows.filter(row => historicalClasses.has(row.class)).flatMap(row => {
    const diff = row.changedPaths?.length ? { paths: row.changedPaths, source: "recorded" } : diffFor(row);
    return (row.cases?.length ? row.cases : [""]).map(name => {
      const entry = { head: row.head, file: row.file, case: name, class: row.class, pathsSource: diff?.source };
      const mapping = row.check ? undefined : byCase.get(historicalIdentity(row.file, name));
      if (mapping?.retired) {
        const retired = mapping.retired;
        const eligible = row.class !== "REAL-PRODUCT" && retirementTest.test(row.file);
        const problem = eligible ? retirementProblem(mapping)
          : `${row.file} > ${name}: A product case requires a named current test`;
        return { ...entry, tier: problem ? "unknown" : "retired", reason: problem ?? retired.reason, retired };
      }
      let tier = "unknown", reason = "No changed paths in the record or local Git history";
      if (row.check) {
        tier = ({ "PER-CHANGE": "change", NIGHTLY: "nightly" })[row.checkTier] ?? "unknown";
        reason = "Historical command classification";
      } else {
        const key = JSON.stringify(diff?.paths);
        if (diff?.paths.length && !decisions.has(key)) decisions.set(key, planFor(diff.paths));
        const decision = decisions.get(key);
        const target = mapping?.current ?? { file: row.file, case: name, project: row.project };
        const cases = matchingCases(casesFor(target.file), target);
        if (cases.length !== 1) {
          reason = cases.length ? "Historical case is ambiguous at the parity head" : "Historical case was not discovered at the parity head";
        } else if (decision?.tier === "full" || decision?.tier === "none") {
          tier = decision.tier;
          reason = "Gate tier for the historical paths";
        } else if (decision) {
          const selection = decision.classify({ file: target.file, ...cases[0] });
          tier = selection.kind === "not selected" ? "nightly" : "change";
          reason = selection.reason;
        }
      }
      return { ...entry, tier, reason, ...(mapping?.current && { current: mapping.current }) };
    });
  });
}

export function reportCases(report, browser) {
  if (!browser) return report.testResults.flatMap(file => file.assertionResults.map(test => ({
    file: relative("/app", resolve("/app", file.name)), case: [...test.ancestorTitles, test.title].join(" > "), title: test.title,
    status: test.status,
  })));
  return browserReportCases(report);
}

function readDiscovery(label, result, reportPath, parse) {
  if (result.status === 0) {
    try { return parse(readJson(reportPath)); }
    catch { /* Report the command diagnostics rather than a JSON parser error. */ }
  }
  const problem = result.status === 0 ? "did not produce a valid JSON report"
    : "failed" + (result.status === null ? "" : " (exit " + result.status + ")");
  const diagnostics = [result.error?.message, result.stderr?.trim(), result.stdout?.trim()].filter(Boolean);
  throw new Error([label + " discovery " + problem + ".", ...diagnostics].join("\n"));
}

export function discoverBrowserCases(files, run) {
  const scratch = mkdtempSync(join(tmpdir(), "gate-parity-browser-"));
  try {
    const directory = lstatSync(scratch);
    if (!directory.isDirectory() || directory.uid !== process.getuid()) {
      throw new Error("The private discovery directory must be owned by the current user");
    }
    chmodSync(scratch, 0o700);
    const mount = join(scratch, "report");
    mkdirSync(mount, { mode: 0o700 });
    const reportPath = join(mount, "browser.json");
    const argv = ["pnpm", "test:e2e:gate", "--list", "--pass-with-no-tests", "--reporter=json",
      ...files.map(file => escapeRegex(file) + "$")];
    return readDiscovery("Playwright", run(argv, reportPath), reportPath, report => {
      if (!Array.isArray(report?.suites)) throw new Error("Missing Playwright suites");
      return browserReportCases(report);
    });
  } finally { rmSync(scratch, { force: true, recursive: true }); }
}

function browserDiscoveryRunner(root, backend, timeout) {
  const options = { cwd: root, encoding: "utf8", timeout, maxBuffer: 16 * 1024 * 1024 };
  if (backend) return (argv, reportPath) => {
    const directory = dirname(reportPath);
    // Only the mounted child is writable across UIDs. Its host parent stays private.
    chmodSync(directory, 0o777);
    return spawnSync("docker", [...backend.compose, "run", "--rm", "-T", "--no-deps",
      "-v", directory + ":/parity-discovery", "-e", "PLAYWRIGHT_JSON_OUTPUT_FILE=/parity-discovery/browser.json",
      "quality", ...argv], { ...options, env: backend.env });
  };
  const env = { ...process.env };
  delete env.E2E_GROUPS;
  delete env.SCOPESIGMA_ADMIN_PASSWORD_HASH;
  delete env.PURGE_DATABASE_URL;
  return ([command, ...argv], reportPath) => spawnSync(command, argv, {
    ...options, env: { ...env, PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath },
  });
}

// Collect declarations only. Playwright --list skips global setup and evaluates
// generated titles and conditional tags. Use a setup-free Vitest configuration
// for the same read of unit titles, with unreachable synthetic database URLs
// for files that require opt-in even during declaration.
function collectCases(root, files, runBrowser, timeout) {
  const inventory = new Map();
  const remember = row => {
    if (!inventory.has(row.file)) inventory.set(row.file, []);
    inventory.get(row.file).push(row);
  };
  const names = [...new Set(files)].filter(file => /^(?:src|tests)\/.+\.(?:spec|test)\.ts$/.test(file)
    && existsSync(join(root, file)));
  const browser = names.filter(isBrowser);
  if (browser.length) discoverBrowserCases(browser, runBrowser).filter(row => !row.skipped).forEach(remember);
  const unit = names.filter(file => !isBrowser(file));
  if (unit.length) {
    const scratch = mkdtempSync(join(tmpdir(), "gate-parity-collection-"));
    try {
      const config = join(scratch, "vitest.config.mjs");
      writeFileSync(config, "export default " + JSON.stringify({
        root, resolve: { alias: { "@": join(root, "src") } },
        test: { include: unit, maxWorkers: 2, env: {
          SCOPESIGMA_SIGN_IN: "unprotected-local",
          PURGE_DB_USER: "synthetic_purge", PURGE_DB_PASSWORD: "synthetic",
          TEST_DATABASE_URL: "postgresql://synthetic:synthetic@127.0.0.1:1/unit",
          APP_TEST_DATABASE_URL: "postgresql://synthetic:synthetic@127.0.0.1:1/unit",
          DATABASE_ADMIN_URL: "postgresql://synthetic:synthetic@127.0.0.1:1/postgres",
        } },
      }));
      const report = join(scratch, "vitest.json");
      const result = spawnSync(process.execPath, [join(root, "node_modules/vitest/vitest.mjs"),
        "list", "--config", config, "--json", report], {
        cwd: root, env: { PATH: process.env.PATH, HOME: process.env.HOME },
        encoding: "utf8", timeout, maxBuffer: 16 * 1024 * 1024,
      });
      const rows = readDiscovery("Vitest", result, report, data => data.map(({ file, name }) => ({
        file: relative(root, file), case: name, title: caseParts(name).at(-1),
      })));
      rows.forEach(remember);
    } finally { rmSync(scratch, { force: true, recursive: true }); }
  }
  return file => inventory.get(file) ?? [];
}

// Measure the gate's own test lanes, including the build needed by Playwright.
export function runSelectedTests(run, plan, changedPaths) {
  return run("selected", ["pnpm", "verify:tiered", "--parity-test-lanes"], {
    GATE_BASE: plan.base,
    GATE_HEAD: plan.head,
    GATE_CHANGED_PATHS: changedPaths.join("\n"),
    SOURCE_REVISION: plan.head,
    SOURCE_DIRTY: "true",
    GATE_EXPORT_DIRECTORY: "/parity-output",
    SCOPESIGMA_UNIT_LOG_DIR: "/parity-output/unit-groups",
  });
}

export function selectedCases(directory, exit) {
  const record = readJson(join(directory, "gate-run.json"));
  if (record.tier !== "change" || record.sourceDirty !== "true" || !Array.isArray(record.lanes)) {
    throw new Error("Invalid selected change-tier evidence");
  }
  const cases = [], setupErrors = [];
  function collect(report, name, browser = false) {
    for (const error of report.errors ?? []) {
      setupErrors.push("Selected " + name + ": " + (error.message || "suite or setup failed"));
    }
    if (!browser) for (const result of report.testResults) {
      if (result.status === "failed" && !result.assertionResults.some(test => test.status === "failed")) {
        setupErrors.push("Selected " + name + " " + relative("/app", result.name) + ": " + (result.message || "suite or setup failed"));
      }
    }
    cases.push(...reportCases(report, browser));
  }
  for (const lane of record.lanes) {
    if (lane.status === "NOT_RUN") {
      // A browser failure can cancel the unit runner before it merges JSON.
      // Completed Vitest groups still provide evidence of assertions that ran.
      if (lane.lane === "unit") {
        const groups = join(directory, "unit-groups");
        for (const file of readdirSync(groups).filter(name => name.endsWith(".json") && name !== "groups.json")) {
          try { collect(readJson(join(groups, file)), file); }
          catch { /* The process can be killed during a report write. */ }
        }
      }
      continue;
    }
    if (!["unit", "browser"].includes(lane.lane)) continue;
    for (const name of lane.lane === "browser" ? ["browser"] : ["unit", "recovery", "performance"]) {
      const file = join(directory, name + ".json");
      if (!existsSync(file) && ["recovery", "performance"].includes(name)) continue;
      collect(readJson(file), name, name === "browser");
    }
  }
  const failed = cases.filter(test => test.status === "failed");
  const passed = cases.filter(test => test.status === "passed");
  const status = exit === 1 && record.result === "FAIL" && failed.length ? "fail"
    : exit === 0 && record.result === "PASS" && passed.length && !failed.length && !setupErrors.length ? "pass" : "error";
  return { status, failed, passed, gateLanes: record.lanes, ...(setupErrors.length && { setupErrors }) };
}

export function composeFor(root) {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  const checked = execFileSync("bash", ["scripts/isolated-dev-env.sh", "check"], { cwd: root, env, encoding: "utf8" });
  const project = /^Project: (scopesigma-dev-[a-z0-9-]+)$/m.exec(checked)?.[1];
  if (!project) throw new Error("Cannot identify the isolated Compose project");
  const compose = ["compose", "--env-file", ".env", "--project-name", project,
    "-f", "compose.yaml", "-f", "compose.isolated.yaml", "--profile", "tools"];
  return { env, compose };
}

export function createTestRunner({ root, scratch, out, signal, timeout, env, compose }) {
  return async (paths, id, label, lane, argv, extraEnv = {}) => {
    signal.throwIfAborted();
    const started = performance.now(), browser = lane === "browser";
    const prefix = id + "-" + label + "-" + lane;
    const container = "gate-parity-" + randomUUID();
    const temp = mkdtempSync(join(out, ".report-"));
    try {
      chmodSync(temp, 0o777); // Container and host can use different UIDs.
      if (lane === "selected") {
        // Precreate directories so the host can remove container-owned reports.
        for (const name of ["lanes", "unit-groups"]) {
          const path = join(temp, name);
          mkdirSync(path);
          chmodSync(path, 0o777);
        }
      }
      const reportName = "/parity-output/tests.json";
      const mounts = paths.flatMap(file => ["-v", join(scratch, file) + ":/app/" + file + ":ro"]);
      const runnerEnv = { ...extraEnv, TZ: "UTC", SCOPESIGMA_FORBID_FOCUSED_TESTS: "1", SCOPESIGMA_REQUIRE_DATABASE_TESTS: "1",
        ...(browser ? { PLAYWRIGHT_JSON_OUTPUT_FILE: reportName } : {}) };
      const args = [...compose, "run", "--rm", "-T", "--name", container, "-v", temp + ":/parity-output",
        ...mounts, ...Object.entries(runnerEnv).flatMap(([name, value]) => ["-e", name + "=" + value]), "quality"];
      const testArgs = lane === "selected" ? argv : browser ? [...argv, "--reporter=json", "--retries=0"]
        : [...argv, "--reporter=json", "--outputFile=" + reportName];
      let stdout, stderr, exit = 0;
      try {
        ({ stdout, stderr } = await exec("docker", [...args, ...testArgs], { cwd: root, env, signal, timeout, maxBuffer: 64 * 1024 * 1024 }));
      } catch (failure) {
        ({ stdout, stderr } = failure);
        exit = failure.code;
        if (exit !== 1) {
          // A cancelled Compose client may leave its named one-off container.
          try { execFileSync("docker", ["rm", "-f", container], { cwd: root, env, stdio: "ignore" }); } catch { /* Already removed. */ }
        }
      }
      const log = prefix + ".log";
      writeFileSync(join(out, log), (stdout ?? "") + "\n" + (stderr ?? ""));
      const seconds = Math.round(performance.now() - started) / 1000;
      if (lane === "selected") {
        try { return { ...selectedCases(temp, exit), seconds, log }; }
        catch (error) { return { status: "error", failed: [], passed: [], seconds, log, error: error.message }; }
      }
      let cases = [], reportError;
      try {
        const report = readJson(join(temp, "tests.json"));
        cases = reportCases(report, browser);
        if (report.errors?.length || (!browser && report.testResults.some(file =>
          file.status === "failed" && !file.assertionResults.some(test => test.status === "failed")))) reportError = "Suite or setup failed";
      } catch (error) { reportError = error.message; }
      const failed = cases.filter(test => test.status === "failed");
      const passed = cases.filter(test => test.status === "passed");
      const status = reportError ? "error" : exit === 1 && failed.length ? "fail"
        : exit === 0 && passed.length && !failed.length ? "pass" : "error";
      return { status, failed, passed, seconds,
        ...(reportError ? { error: reportError } : {}), log };
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  };
}

export function expectedRunner(run, expected) {
  const file = expected.file, grep = "(?:^| )" + escapeRegex(expected.case) + (expected.variants ? " .+$" : isBrowser(file) ? "(?: @[^ ]+)*$" : "$");
  if (isBrowser(file)) return run("browser", ["pnpm", "exec", "playwright", "test", "--config", "config/playwright.config.ts", escapeRegex(file) + "$", "--grep", grep]);
  if (isRecovery(file)) return run("recovery", ["pnpm", "test:recovery", file, "-t", grep]);
  return run("unit", ["pnpm", "exec", "tsx", "scripts/dev/run-unit-tests.ts", file, "-t", grep]);
}

function markdown(report) {
  const lines = ["| Area | Always-on | Selected | Not selected |", "|---|---:|---:|---:|",
    ...Object.entries(report.summary.byArea).map(([area, totals]) =>
      "| " + [area, totals["always-on"], totals.selected, totals["not selected"]].join(" | ") + " |"),
    "", "| Selection kind | Caught per change | Measured | Planned | Planning errors | Catch rate |",
    "|---|---:|---:|---:|---:|---:|",
    ...Object.entries(report.summary.bySelectionKind).map(([kind, coverage]) =>
      "| " + [kind, coverage.caught, coverage.measured, coverage.planned, coverage.planningErrors,
        coverage.rate === null ? "—" : (100 * coverage.rate).toFixed(1) + "%"].join(" | ") + " |"),
    "", "| Patch | Expected case selection | Measured verdict | Seconds |", "|---|---|---|---:|"];
  for (const row of report.patches) lines.push("| " + [row.id, row.selection?.mechanism ?? row.selection?.kind ?? "error",
    row.measurement?.verdict ?? (row.error ? "planning error" : "planned"), row.measurement?.seconds ?? "—"].join(" | ") + " |");
  const counts = report.summary.counts;
  lines.push("", "Run: " + counts.run + ". Planned only: " + counts.planned + ". Planning errors: " + counts.planningErrors + ". Measured per-change share: "
    + (counts.run ? (100 * report.summary.share).toFixed(1) + "%" : "—") + ".");
  const historical = Object.entries(report.summary.historyCounts).map(([tier, count]) => count + " " + tier);
  if (historical.length) lines.push("", "Historical case replay: " + historical.join(", ") + ".");
  const retired = report.history.filter(row => row.retired);
  if (retired.length) {
    lines.push("", "Historical retirement mappings", "");
    for (const row of retired) {
      const detail = row.tier === "retired"
        ? `${row.file} · ${row.case} (${row.retired.commit ?? row.retired.removedBy}) — ${row.reason}`
        : row.reason;
      lines.push(`- ${row.head} · ${detail}`);
    }
  }
  if (report.patches.every(row => row.selection || row.error)) {
    for (const row of report.patches.filter(row => row.measurement?.verdict === "nightly")) {
      lines.push("", "- " + row.id + " " + row.description + " Night only. " + (row.nightOnlyReason ?? "Reason pending."));
    }
  }
  lines.push("");
  return lines.join("\n");
}

export async function withAppliedPatch(scratch, file, operation) {
  if (dirty(scratch)) throw new Error("Scratch worktree has uncommitted changes before apply");
  git(scratch, "apply", "--check", "--index", file);
  git(scratch, "apply", "--index", file);
  try {
    const paths = splitPaths(git(scratch, "diff", "--cached", "--name-only", "-z", "--no-renames"));
    return await operation(paths);
  } finally {
    git(scratch, "restore", "--source=HEAD", "--staged", "--worktree", "--", ".");
    if (dirty(scratch)) throw new Error("Scratch worktree was still dirty after restoration");
  }
}

async function main(mode) {
  if (!["--plan-only", "--run"].includes(mode) || process.argv.length !== 3) {
    throw new Error("Usage: pnpm exec tsx scripts/dev/gate-parity.mjs --plan-only|--run");
  }
  const root = realpathSync(process.env.PARITY_WORKTREE ?? process.cwd());
  if (root !== git(root, "rev-parse", "--show-toplevel").trim()) throw new Error("Use the task worktree root");
  const mainTree = git(root, "worktree", "list", "--porcelain").split("\n")[0].slice("worktree ".length);
  if (root === realpathSync(mainTree) || existsSync(join(root, ".scopesigma-served-checkout"))) {
    throw new Error("Use a linked task worktree outside the served checkout");
  }
  const sourceDirty = dirty(root);
  if (mode === "--run" && sourceDirty) throw new Error("The input worktree has uncommitted changes");
  if (mode === "--run" && root !== realpathSync(repo)) throw new Error("--run must use the clean worktree that contains the harness");
  const head = git(root, "rev-parse", "HEAD").trim();
  if (head !== git(repo, "rev-parse", "HEAD").trim()) throw new Error("Input and harness worktrees must be at the same revision");
  const out = resolve(process.env.PARITY_OUT ?? join(root, "reports/private/parity"));
  const historyPath = process.env.PARITY_HISTORY;
  if (!historyPath) throw new Error("Set PARITY_HISTORY to the programme's failure-history.json");
  const historyRows = readJson(historyPath).rows;
  const { mappings: historyMappings } = readJson(join(repo, historyMappingsPath));
  const manifest = readJson(join(repo, manifestPath));
  const fixtures = readdirSync(join(repo, planted)).filter(file => file.endsWith(".patch")).sort();
  const validManifest = manifest.schema === 1 && manifest.patches.length > 0
    && new Set(manifest.patches.map(patch => patch.id)).size === manifest.patches.length
    && manifest.patches.every(item => /^\d{2}$/.test(item.id) && item.patch.startsWith(item.id + "-")
      && item.expected.file && item.expected.case && item.area && item.description
      && (item.selectionKind === undefined || (selectionKinds.has(item.selectionKind) && !item.nightOnlyReason)))
    && JSON.stringify(fixtures) === JSON.stringify(manifest.patches.map(item => item.patch).sort());
  if (!validManifest) throw new Error("Parity manifest must identify every planted patch and its expected test");
  const only = (process.env.PARITY_ONLY ?? "").split(",").filter(Boolean);
  if (only.some(id => !manifest.patches.some(patch => patch.id === id))) throw new Error("Unknown PARITY_ONLY patch");
  const timeout = Number(process.env.PARITY_TIMEOUT_S ?? 3600) * 1000;
  if (!Number.isSafeInteger(timeout) || timeout <= 0) throw new Error("PARITY_TIMEOUT_S must be positive");
  mkdirSync(out, { recursive: true });
  const outputRelative = relative(root, realpathSync(out));
  if (outputRelative === "" || (!isAbsolute(outputRelative) && !outputRelative.startsWith(".." + sep)
      && outputRelative !== ".." && !outputRelative.startsWith("reports/private" + sep))) {
    throw new Error("PARITY_OUT must be outside the checkout or under reports/private");
  }
  const lock = resolve(process.env.PARITY_LOCK_DIR ?? (mode === "--run"
    ? join(root, "reports/private/gate-parity.lock")
    : join(out, "parity.lock")));
  mkdirSync(dirname(lock), { recursive: true });
  mkdirSync(lock);
  const abort = new AbortController();
  const interrupt = () => abort.abort(new Error("Parity run interrupted"));
  for (const event of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(event, interrupt);
  let scratchParent, scratch;
  try {
    const stamp = createHash("sha256").update(readFileSync(join(repo, manifestPath))).update(readFileSync(fileURLToPath(import.meta.url)));
    stamp.update(readFileSync(join(repo, historyMappingsPath)));
    for (const item of manifest.patches) stamp.update(readFileSync(join(repo, planted, item.patch)));
    if (sourceDirty) stamp.update(git(root, "diff", "--binary", "HEAD"));
    const fingerprint = stamp.digest("hex");
    const reportPath = join(out, "parity-report.json");
    const prior = existsSync(reportPath) ? readJson(reportPath) : null;
    if (prior && (prior.head !== head || prior.fingerprint !== fingerprint)) {
      throw new Error("Existing report has different inputs. Use another PARITY_OUT");
    }
    const map = readJson(join(root, "config/gate/gate-map.json"));
    const mapped = map.rules.flatMap(rule => [...rule.specs ?? [], ...rule.isolatedSpecs?.map(entry => entry.spec) ?? []]);
    const backend = mode === "--run" ? composeFor(root) : undefined;
    if (backend) {
      if (!readFileSync(join(root, "scripts/dev/unit-test-runner.ts"), "utf8").includes("process.env.GATE_UNIT_PLAN")) {
        throw new Error("--run requires the new unit runner with GATE_UNIT_PLAN support (#855)");
      }
      await exec("docker", [...backend.compose, "build", "quality"], {
        cwd: root, env: backend.env, signal: abort.signal, timeout, maxBuffer: 64 * 1024 * 1024,
      });
    }
    const casesFor = collectCases(root, [...mapped, ...manifest.patches.map(item => item.expected.file),
      ...historyMappings.flatMap(entry => entry.current ? [entry.current.file] : []),
      ...historyRows.filter(row => historicalClasses.has(row.class) && typeof row.file === "string" && !row.check).map(row => row.file)],
    browserDiscoveryRunner(root, backend, timeout), timeout);
    const planner = await createPlanner(root, head, casesFor);
    const history = replayHistory(historyRows, {
      retirementProblem: createRetirementCheck((...args) => git(root, ...args), head),
      mappings: historyMappings,
      planFor: paths => planner(root, paths),
      casesFor,
      diffFor: row => {
        if (!/^[0-9a-f]{7,40}$/.test(row.head)) return undefined;
        try {
          const recordedBase = /^[0-9a-f]{7,40}$/.test(row.base ?? "") ? row.base : undefined;
          const paths = splitPaths(git(root, "diff", "--name-only", "--no-renames", "-z", recordedBase ?? row.head + "^", row.head, "--"));
          return { paths, source: recordedBase ? "recorded base" : "first parent" };
        } catch { return undefined; }
      },
    });
    const report = { schema: 1, head, sourceDirty, fingerprint,
      patches: manifest.patches.map(item => prior?.patches.find(row => row.id === item.id) ?? item),
      history,
    };
    function save() {
      report.summary = assess(report.patches, history);
      writeFileSync(reportPath + ".tmp", JSON.stringify(report, null, 2) + "\n");
      renameSync(reportPath + ".tmp", reportPath);
      writeFileSync(join(out, "parity-report.md"), markdown(report));
    }
    scratchParent = mkdtempSync(join(tmpdir(), "gate-parity-"));
    scratch = join(scratchParent, "tree");
    git(root, "worktree", "add", "--detach", scratch, head);
    const execute = backend && createTestRunner({ root, scratch, out, signal: abort.signal, timeout, ...backend });
    for (const [index, item] of manifest.patches.entries()) {
      abort.signal.throwIfAborted();
      const row = { ...item };
      report.patches[index] = row;
      const file = join(repo, planted, item.patch);
      try {
        const { plan } = await withAppliedPatch(scratch, file, paths => {
          const selected = planner(mode === "--plan-only" ? root : scratch, paths);
          row.paths = paths;
          row.gateTier = selected.tier;
          row.gateReason = selected.gateReason;
          const cases = matchingCases(casesFor(item.expected.file), item.expected);
          if (!cases.length || (!item.expected.variants && cases.length !== 1)) {
            throw new Error("Expected case was not uniquely discovered at the parity head");
          }
          row.selection = selected.classify(item.expected);
          if (item.selectionKind && row.selection.mechanism !== item.selectionKind) {
            throw new Error(`Expected ${item.selectionKind} selection, got ${row.selection.mechanism ?? row.selection.kind}: ${row.selection.reason}`);
          }
          if (item.selectionKind && selected.tier !== "change") throw new Error("Selection fixture must compute change tier");
          return selected;
        });
        const previous = prior?.patches.find(patch => patch.id === item.id)?.measurement;
        const shouldRun = execute && (!only.length || only.includes(item.id));
        if (previous && (previous.verdict !== "error" || !shouldRun)) row.measurement = previous;
        else if (shouldRun) {
          let paths = [];
          const run = label => (...args) => execute(paths, item.id, label, ...args);
          row.measurement = await measurePatch(item.expected, {
            now: () => performance.now(),
            expectedCaseRequired: Boolean(item.selectionKind),
            withPatch: operation => withAppliedPatch(scratch, file, async touched => {
              // The inventory consists of source modifications. Bind only the
              // modified files from the scratch tree into the isolated container.
              if (touched.some(path => !existsSync(join(scratch, path)))) throw new Error("Patch deletes a file; update the runner adapter");
              paths = touched;
              try { return await operation(); } finally { paths = []; }
            }),
            runExpected: label => expectedRunner(withBrowserBuild(run(label)), item.expected),
            runSelected: label => runSelectedTests(run(label), plan, row.paths),
          });
        }
      } catch (error) {
        row.error = error.stderr?.trim() || error.message;
      }
      save();
      abort.signal.throwIfAborted();
    }
    console.log(markdown(report));
    const acceptance = only.length ? assess(report.patches.filter(row => only.includes(row.id)), []) : report.summary;
    if (mode === "--run" && !acceptance.accepted) console.error(acceptance.blockers.join("\n"));
    return report.patches.some(row => row.error) || (mode === "--run" && !acceptance.accepted) ? 1 : 0;
  } finally {
    try {
      if (scratch && existsSync(scratch)) git(root, "worktree", "remove", "--force", scratch);
      if (scratchParent) rmSync(scratchParent, { recursive: true, force: true });
    } finally {
      for (const event of ["SIGINT", "SIGTERM", "SIGHUP"]) process.off(event, interrupt);
      rmdirSync(lock);
    }
  }
}

function withBrowserBuild(run) {
  return (lane, argv, env) => lane === "browser"
    ? run(lane, ["sh", "-c", 'pnpm build >&2 && exec "$@"', "parity-browser", ...argv], env)
    : run(lane, argv, env);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv[2]).then(code => { process.exitCode = code; }).catch(error => {
    console.error(error.stderr?.trim() || error.message);
    process.exitCode = 2;
  });
}
