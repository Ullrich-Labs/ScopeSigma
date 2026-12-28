#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { browserReportCases } from "../../src/verification/browser-cases.mjs";

const script = fileURLToPath(import.meta.url);
const commitId = /^[0-9a-f]{40}$/;
const escapeRegex = text => text.replace(/[.*+?^$${}()|[\]\\]/g, "\\$&");
const clean = text => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
const markdown = text => String(text).replace(/[\r\n\t]/g, " ").replace(/[&<>@|]/g, character =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "@": "&#64;", "|": "&#124;" })[character])
  .replace(/[\\`*_\[\]~]/g, "\\$&");

function readText(file) {
  try {
    // An archived symlink is not run evidence.
    if (lstatSync(file).isFile()) return readFileSync(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") console.warn(error.message);
  }
  return "";
}

function jsonEvidence(file) {
  const text = readText(file);
  if (!text.trim()) return { value: null, invalid: false };
  try { return { value: JSON.parse(text), invalid: false }; }
  catch { console.warn(`Incomplete JSON evidence in ${basename(file)}`); return { value: null, invalid: true }; }
}

const readJson = file => jsonEvidence(file).value;
const list = value => Array.isArray(value) ? value : [];
const counter = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const largest = (...counts) => counts.every(count => count === null) ? null : Math.max(...counts);

const gateEvidence = readJson(new URL("../../src/verification/gate-evidence.json", import.meta.url));
const testFile = file => /^(src|tests)\/[\w./-]+\.(test|spec)\.ts$/.test(file)
  && !file.split("/").includes("..");
const repoFile = name => name.replace(/^\/app\//, "");
const identity = ({ lane, file, name, project, suite }) => JSON.stringify([lane, file, name, project ?? null, suite ?? null]);
const suiteFailureLabel = "suite failure (rerun unavailable)";
const capReachedLabel = "not relabeled: cap reached";
// The nightly host gate lock stays held during relabel, including selection replay.
const relabelMaxReruns = 5;
const relabelBudgetMs = 5 * 60_000;
const relabelCleanupMs = 5_000;
const failureLabel = row => row.label ?? (row.name === null ? suiteFailureLabel : "rerun unavailable");
const vitestCases = (report, lane) => list(report?.testResults).flatMap(suite => {
  if (typeof suite?.name !== "string") return [];
  const file = repoFile(suite.name);
  const rows = list(suite.assertionResults).filter(test => typeof test?.fullName === "string" && test.fullName)
    .map(test => ({ lane, file, name: test.fullName, status: test.status }));
  if (suite.status === "failed" && (suite.message || !rows.some(row => row.status === "failed"))) {
    rows.push({ lane, file, name: null, status: "failed" });
  }
  return rows;
});

function browserCases(report, lane, incomplete = () => {}) {
  // Preserve complete branches of a partially written report.
  const suites = rows => list(rows).flatMap(suite => {
    if (typeof suite?.title !== "string") { incomplete(); return []; }
    const specs = list(suite.specs).flatMap(spec => {
      if (typeof spec?.title !== "string" || !Array.isArray(spec.tests)) { incomplete(); return []; }
      const tests = spec.tests.filter(test => typeof test?.projectName === "string");
      if (tests.length !== spec.tests.length || (spec.tags != null && !Array.isArray(spec.tags))) incomplete();
      return [{ ...spec, tests, tags: list(spec.tags).filter(tag => typeof tag === "string") }];
    });
    if ((suite.specs != null && !Array.isArray(suite.specs)) || (suite.suites != null && !Array.isArray(suite.suites))) incomplete();
    return [{ ...suite, specs, suites: suites(suite.suites) }];
  });
  return browserReportCases({ suites: suites(report?.suites) }).map(test =>
    ({ lane, file: test.file, name: test.case, tags: test.tags, project: test.project, status: test.status, skipped: test.skipped }));
}

function browserCount(report) {
  const counts = ["expected", "unexpected", "flaky"].map(key => report?.stats?.[key]);
  return counts.every(count => Number.isSafeInteger(count) && count >= 0)
    ? counts.reduce((sum, count) => sum + count, 0) : null;
}

function browserLogCase(project, declaration, title, lane) {
  const text = title.replace(/ +─+\s*$/, "").trim();
  const tags = text.match(/(?:^| )@[\w-]+/g)?.map(tag => tag.trim()) ?? [];
  const name = text.replace(/(?: +@[\w-]+)+$/, "").replaceAll(" › ", " > ");
  let file = declaration;
  // List output reports the declaration site for cases registered by the shared axe helper.
  if (declaration === "axe-workflows.ts") {
    const group = name.match(/^axe (all|workspace|editors|reports|admin) screens and dialogs /)?.[1];
    const partition = name.startsWith("Diagnosis accessibility ") ? "diagnosis"
      : group === "all" || group === "workspace" ? "smoke" : group;
    if (!partition) return null;
    file = "axe-" + partition + ".spec.ts";
  }
  const row = { lane, file: "tests/e2e/" + file, project, name, tags };
  return testFile(row.file) ? row : null;
}

function browserListResults(log, lane) {
  const cases = new Map();
  const progressCases = new Map();
  let tests = null;
  let failed = 0;
  let announced = null;
  let accounted = 0;
  let failuresRemaining = 0;
  const progress = /^\s*([✓✘]) +\d+ \[([\w-]+)\] › (?:tests\/e2e\/)?([\w./-]+\.ts):\d+:\d+ › (.+) \([\d.]+(?:ms|s|m|h)\)(?: \(retry #\d+\))?\s*$/;
  const summary = /^\s+(\d+) (passed|failed|flaky|skipped|did not run)(?: \([^\n]+\))?\s*$/;
  const failure = /^\s+\[([\w-]+)\] › (?:tests\/e2e\/)?([\w./-]+\.ts):\d+:\d+ › (.+)$/;
  for (const line of clean(log).split("\n")) {
    const running = line.match(/^Running (\d+) tests? using \d+ workers?$/);
    if (running) announced = Number(running[1]);
    const total = line.match(summary);
    if (total) {
      const count = Number(total[1]);
      accounted += count;
      failuresRemaining = total[2] === "failed" ? count : 0;
      if (total[2] === "failed") failed = count;
      tests = (tests ?? 0) + (["passed", "failed", "flaky"].includes(total[2]) ? count : 0);
      continue;
    }
    const match = line.match(failuresRemaining ? failure : progress);
    if (!match) {
      failuresRemaining = 0;
      continue;
    }
    if (failuresRemaining) {
      const row = browserLogCase(match[1], match[2], match[3], lane);
      if (row) cases.set(identity(row), { ...row, status: "failed" });
      failuresRemaining -= 1;
    } else {
      const row = browserLogCase(match[2], match[3], match[4], lane);
      if (row) progressCases.set(identity(row), { ...row, status: match[1] === "✘" ? "failed" : "passed" });
    }
  }
  const missingFailures = failed > cases.size;
  // A complete failed list supersedes progress markers, which can include retry attempts.
  const inventory = [...progressCases.values()].map(row =>
    tests !== null && !missingFailures ? { ...row, status: undefined } : row);
  return { inventory: mergeCases(inventory, [...cases.values()]), tests, missingFailures,
    incompleteTotal: announced !== null && accounted < announced };
}

function vitestLogFailures(log, defaultLane = "unit") {
  const header = /^ *FAIL +(?:(?:\|([\w-]+)\||([\w-]+)) +)?((?:src|tests)\/[^ :]+?\.test\.ts)(?::\d+:\d+)?(?: +> +(.+?))?(?: +\[ [^\n]+ \])? *$/;
  const fileRow = /^ *❯ +(?:(?:\|([\w-]+)\||([\w-]+)) +)?((?:src|tests)\/[^ :]+?\.test\.ts) +\(\d+ tests?([^)]*)\)/;
  const failures = [];
  const setupFailures = [];
  let suiteSection = false;
  const laneFor = file => file.startsWith("tests/recovery/") || file === "src/verification/database-recovery.test.ts"
    ? "recovery" : defaultLane;
  for (const line of clean(log).split("\n")) {
    if (line.startsWith("$ ")) suiteSection = false;
    const section = line.match(/^ *⎯+ Failed (Suites|Tests) \d+ ⎯+ *$/);
    if (section) suiteSection = section[1] === "Suites";
    const row = line.match(fileRow);
    if (row && !/\b\d+ failed\b/.test(row[4])) {
      setupFailures.push({ lane: laneFor(row[3]), file: row[3], vitestProject: row[1] ?? row[2], name: null, status: "failed" });
    }
    const match = line.match(header);
    if (!match) continue;
    const [, plainProject, coloredProject, file, title] = match;
    failures.push({ lane: laneFor(file), file, vitestProject: plainProject ?? coloredProject,
      name: suiteSection ? null : title?.trim().replaceAll(" > ", " ") ?? null,
      ...(suiteSection && title ? { suite: title.trim() } : {}), status: "failed" });
  }
  return [...failures, ...setupFailures.filter(row => !failures.some(detail => detail.file === row.file && detail.name === null))];
}

function mergeCases(...sources) {
  const cases = new Map();
  for (const row of sources.flat()) {
    const key = identity(row);
    const previous = cases.get(key);
    cases.set(key, { ...previous, ...row, status: previous?.status === "failed" ? "failed" : row.status,
      tags: [...new Set([...(previous?.tags ?? []), ...(row.tags ?? [])])] });
  }
  return [...cases.values()];
}

const failedCases = rows => uniqueFailures(rows.filter(row => row.status === "failed" && testFile(row.file)));
const namedFailures = rows => rows.filter(row => row.name !== null).length;
const observedSuites = rows => new Set(rows.map(row => row.file)).size;

function missingVitestSuites(log, failures) {
  const plain = clean(log);
  const failedFiles = [...plain.matchAll(/^ *Test Files +([\d\w |]+) *\(\d+\) *$/gm)]
    .reduce((sum, [, summary]) => sum + Number(summary.match(/(\d+) failed/)?.[1] ?? 0), 0);
  const failedSuites = [...plain.matchAll(/^ *⎯+ Failed Suites (\d+) ⎯+ *$/gm)]
    .reduce((sum, [, count]) => sum + Number(count), 0);
  return failedFiles > observedSuites(failures) || failedSuites > failures.filter(row => row.name === null).length;
}

function vitestTotals(log) {
  const summaries = [...clean(log).matchAll(/^ *Tests +((?:\d+ (?:passed|failed|skipped|todo)(?: *\| *)?)+) *\(\d+\) *$/gm)];
  const totals = summaries.map(([, summary]) => {
    const passed = Number(summary.match(/(\d+) passed/)?.[1] ?? 0);
    const failed = Number(summary.match(/(\d+) failed/)?.[1] ?? 0);
    return { tests: passed + failed, failed };
  });
  return totals;
}

function groupedUnit(log) {
  const attempts = log.split(/(?=^\$ pnpm test(?: |$))/m);
  const current = attempts.at(-1);
  const total = [...current.matchAll(/^\[unit total\] files=\d+ tests=\d+ passed=(\d+) failed=(\d+) durationMs=\d+$/gm)].at(-1);
  const logTotals = vitestTotals(current);
  const attemptFailures = attempts.map(attempt => failedCases(vitestLogFailures(attempt)));
  const seen = attemptFailures.at(-1).filter(row => row.lane === "unit");
  const tests = total ? Number(total[1]) + Number(total[2]) : null;
  const observed = logTotals.reduce((sum, row) => sum + row.tests, 0);
  const expectedFailures = Math.max(Number(total?.[2] ?? 0), logTotals.reduce((sum, row) => sum + row.failed, 0));
  const incomplete = expectedFailures > namedFailures(seen) || missingVitestSuites(current, seen)
    || (tests !== null && observed > tests);
  return {
    failures: uniqueFailures(attemptFailures.flat()),
    tests: tests === null ? null : Math.max(tests, observed, namedFailures(seen)),
    knownTests: Math.max(tests ?? 0, observed, namedFailures(seen)),
    missingSources: incomplete ? ["unit.log"] : [],
  };
}

function vitestResults(json, log, logCases, lane, source, logSource) {
  const report = json.value;
  const jsonCases = vitestCases(report, lane);
  const jsonFailures = failedCases(jsonCases);
  const suites = new Set(logCases.filter(row => row.name === null).map(row => row.file));
  const failures = mergeCases(logCases, jsonFailures.filter(row => row.name !== null || !suites.has(row.file)));
  const total = counter(report?.numTotalTests);
  const skipped = (counter(report?.numPendingTests) ?? 0) + (counter(report?.numTodoTests) ?? 0);
  const jsonTests = total !== null && total >= skipped ? total - skipped : null;
  const terminal = vitestTotals(log).at(-1);
  const jsonFailed = counter(report?.numFailedTests) ?? 0;
  const logFailed = terminal?.failed ?? 0;
  const expectedFailures = Math.max(jsonFailed, logFailed);
  const jsonSuites = counter(report?.numFailedTestSuites) ?? 0;
  const missingSources = [];
  const incompleteCases = list(report?.testResults).some(suite => typeof suite?.name !== "string"
    || !testFile(repoFile(suite.name)) || !Array.isArray(suite.assertionResults)
    || suite.assertionResults.some(test => typeof test?.fullName !== "string" || !test.fullName));
  if (json.invalid || (report !== null && (jsonTests === null || !Array.isArray(report.testResults) || incompleteCases
      || namedFailures(jsonFailures) < jsonFailed || observedSuites(jsonFailures) < jsonSuites
      || jsonTests < (terminal?.tests ?? 0)))) {
    missingSources.push(source);
  }
  if (namedFailures(failures) < expectedFailures || observedSuites(failures) < jsonSuites || missingVitestSuites(log, failures)
      || (terminal && jsonTests !== null && terminal.tests < jsonTests)) missingSources.push(logSource);
  const count = largest(jsonTests, terminal?.tests ?? null);
  return {
    failures, tests: count === null ? null : Math.max(count, namedFailures(failures)),
    knownTests: Math.max(count ?? 0, namedFailures(failures)), missingSources,
  };
}

const browserResultSources = { json: "browser-result.json", log: "e2e.log" };
const axeResultSources = { json: "axe/playwright.json", log: "audit.log" };
const verificationFile = "verification-run.json";
const wrapperFile = "gate-run.json";

function browserResults(json, fallback, lane, sources, earlier = []) {
  const report = json.value;
  let incomplete = false;
  const structured = browserCases(report, lane, () => { incomplete = true; });
  const current = mergeCases(fallback.inventory, structured);
  const inventory = mergeCases(current, ...earlier.map(attempt => attempt.inventory.filter(row => row.status === "failed")));
  const structuredCount = browserCount(report);
  const expectedFailures = counter(report?.stats?.unexpected) ?? 0;
  const missingSources = [];
  if (json.invalid || (report !== null && (incomplete || structuredCount === null || !Array.isArray(report.suites)
      || namedFailures(failedCases(structured)) < expectedFailures || structuredCount < (fallback.tests ?? 0)))) {
    missingSources.push(sources.json);
  }
  if (fallback.missingFailures && report === null && !missingSources.includes(sources.json)) missingSources.push(sources.json);
  if (fallback.missingFailures || fallback.incompleteTotal || earlier.some(attempt => attempt.missingFailures)
      || namedFailures(failedCases(current)) < expectedFailures
      || (fallback.tests !== null && fallback.tests < structuredCount)) missingSources.push(sources.log);
  const count = largest(structuredCount, fallback.incompleteTotal ? null : fallback.tests);
  const observed = current.filter(row => row.status === "passed" || row.status === "failed").length;
  return { inventory, tests: count === null ? null : Math.max(count, observed),
    knownTests: count === null ? Math.max(fallback.tests ?? 0, observed, failedCases(inventory).length) : Math.max(count, observed), missingSources };
}

function commandEvidence(archive) {
  const valid = row => typeof row?.command === "string" && Object.values(gateEvidence.status).includes(row.status);
  const records = [verificationFile, wrapperFile].map(file => {
    const record = archive ? readJson(join(archive, file)) : null;
    const commands = list(record?.commands).filter(valid);
    const incomplete = !commands.length || commands.length !== record.commands.length || commands.some(row =>
      row.steps != null && (!Array.isArray(row.steps) || row.steps.some(step =>
        typeof step?.name !== "string" || !Object.values(gateEvidence.status).includes(step.status))));
    return { file, record, commands, incomplete };
  });
  const [verification, wrapper] = records;
  const commands = [...verification.commands, ...wrapper.commands].map(row =>
    ({ ...row, ...(row.steps != null ? { steps: list(row.steps).filter(step => typeof step?.name === "string"
      && Object.values(gateEvidence.status).includes(step.status)) } : {}) }));
  return { commands, missingRecords: records.filter(row => row.incomplete).map(row => row.file),
    gateError: wrapper.record?.result === "FAIL" && typeof wrapper.record.error === "string" ? wrapper.record.error : null };
}

function evidence(run, archive) {
  const json = file => archive ? jsonEvidence(join(archive, "lanes", file)) : { value: null, invalid: false };
  const log = file => archive ? readText(join(archive, "lanes", file)) : "";
  const unitLog = log("unit.log");
  const recoveryStart = unitLog.search(/^\$ pnpm test:recovery(?: |$)/m);
  const groupedLog = recoveryStart < 0 ? unitLog : unitLog.slice(0, recoveryStart);
  const recoveryLog = recoveryStart < 0 ? "" : unitLog.slice(recoveryStart);
  const f19Log = log("f19.log");
  const unit = groupedUnit(groupedLog);
  const recoveryFailures = failedCases(vitestLogFailures(recoveryLog, "recovery"));
  const recovery = vitestResults(json("recovery-vitest.json"), recoveryLog,
    mergeCases(unit.failures.filter(row => row.lane === "recovery"), recoveryFailures),
    "recovery", "recovery-vitest.json", "unit.log");
  const f19 = vitestResults(json("f19-vitest.json"), f19Log, failedCases(vitestLogFailures(f19Log, "f19")),
    "f19", "f19-vitest.json", "f19.log");
  const browserAttempts = log(browserResultSources.log)
    .split(new RegExp(`^\\$ ${escapeRegex(gateEvidence.browser.test)}\n`, "m"))
    .map(attempt => browserListResults(attempt, "e2e"));
  const browser = browserResults(json(browserResultSources.json), browserAttempts.at(-1), "e2e", browserResultSources,
    browserAttempts.slice(0, -1));
  const axeLog = readText(join(run, axeResultSources.log));
  const axe = browserResults(jsonEvidence(join(run, axeResultSources.json)), browserListResults(axeLog, "axe"), "axe", axeResultSources);
  return { unit, axeLog, recovery, recoveryStarted: recoveryStart >= 0 || recovery.failures.length > 0,
    f19, browser, axe, ...commandEvidence(archive),
    unitTiming: json("unit-timings.json").value?.unit,
    f19Timing: json("f19-timings.json").value?.unit,
    failures: failedCases([
      ...unit.failures.filter(row => row.lane === "unit"), ...recovery.failures, ...f19.failures, ...browser.inventory, ...axe.inventory,
    ]),
  };
}

function suspectCommits(root, lastGreen, head, remainingMs) {
  if (!commitId.test(head) || !commitId.test(lastGreen) || head === lastGreen) return [];
  const git = (...args) => {
    const timeout = remainingMs?.();
    if (timeout === 0) throw new Error("Relabel time budget reached.");
    return execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout, killSignal: "SIGKILL",
    });
  };
  try {
    git("merge-base", "--is-ancestor", lastGreen, head);
    return git("log", "--first-parent", "--format=%H %P", `${lastGreen}..${head}`).trim().split("\n").filter(Boolean).map(line => {
      const [sha, parent] = line.split(" ");
      const paths = git("diff", "--name-only", "--no-renames", "-z", parent, sha).split("\0").filter(Boolean);
      return { sha, parent, paths };
    });
  } catch {
    console.warn("Unable to read the commit range since the last green night.");
    return null;
  }
}

function composeRunner(worktree, remainingMs) {
  const project = readText(join(worktree, ".env")).match(/^COMPOSE_PROJECT_NAME=(scopesigma-dev-[a-z0-9-]+)$/m)?.[1];
  if (!project) throw new Error("Nightly relabel requires a named isolated Compose project.");
  execFileSync("bash", ["scripts/isolated-dev-env.sh", "check"], {
    cwd: worktree, stdio: "inherit", timeout: Math.max(1, remainingMs()), killSignal: "SIGKILL",
  });
  const compose = ["compose", "--project-directory", worktree, "--env-file", join(worktree, ".env"), "--project-name", project,
    "-f", join(worktree, "compose.yaml"), "-f", join(worktree, "compose.isolated.yaml"), "--profile", "tools"];
  return function run(options, command, input) {
    const timeout = remainingMs() - relabelCleanupMs;
    if (timeout <= 0) return null;
    const name = `${project}-relabel-${randomUUID()}`;
    const result = spawnSync("docker", [...compose, "run", "--rm", "-T", "--name", name, ...options, "quality", ...command],
      { cwd: worktree, input, encoding: "utf8", timeout, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024 });
    if (result.error || result.signal) {
      const cleanup = spawnSync("docker", ["rm", "-f", name], {
        stdio: "ignore", timeout: Math.max(1, Math.min(remainingMs(), relabelCleanupMs)), killSignal: "SIGKILL",
      });
      if (cleanup.status !== 0) console.warn(`Could not remove relabel container ${name}; see nightly environment cleanup.`);
    }
    if (result.stderr) process.stderr.write(result.stderr);
    return result;
  };
}

function rerun(run, docker, failure) {
  const { lane, file, name, project, vitestProject } = failure;
  if (name === null) return suiteFailureLabel;
  const browser = lane === "e2e" || lane === "axe";
  const directory = mkdtempSync(join(run, "relabel-"));
  try {
    chmodSync(directory, 0o777); // The private run directory contains this writable mount.
    const save = "/nightly-output/result.json";
    const options = ["-v", `${directory}:/nightly-output`, "-e", "SCOPESIGMA_FORBID_FOCUSED_TESTS=1",
      "-e", "SCOPESIGMA_REQUIRE_DATABASE_TESTS=1"];
    let command;
    if (browser) {
      const grep = `^${escapeRegex(project + " " + file.replace(/^tests\/e2e\//, "") + " " + name.replaceAll(" > ", " "))}(?: @[^ ]+)*$`;
      options.push("-e", `PLAYWRIGHT_JSON_OUTPUT_FILE=${save}`);
      if (lane === "axe") options.push("-e", "A2_AUDIT=nightly");
      if (project === "chromium-long-workflows") options.push("-e", "SCOPESIGMA_E2E_WORKERS=7");
      // Keep the original long-workflow project enabled, with just one worker executing the case.
      const config = lane === "axe" ? "config/playwright.config.ts" : "config/playwright.gate.config.ts";
      const filter = escapeRegex(file) + "$";
      command = ["sh", "-c", 'pnpm build >&2 && exec "$@"', "nightly-browser", "pnpm", "exec", "playwright", "test",
        "--config", config, "--project", project, "--workers", "1", "--retries", "0", "--reporter=json",
        filter, "--grep", grep];
    } else {
      const config = lane === "recovery" ? "config/vitest.recovery.config.ts" : "config/vitest.config.ts";
      command = ["pnpm", "exec", "vitest", "run", "--config", config, "--maxWorkers=1", "--maxConcurrency=1", "--no-file-parallelism", "--retry=0",
        "--reporter=json", `--outputFile=${save}`, file];
      if (lane === "recovery") command.push("--configLoader", "runner");
      if (lane === "f19") command.push("--project", "serial");
      else if (lane === "unit" && vitestProject) command.push("--project", vitestProject);
      command.push("-t", `^${escapeRegex(name)}$`);
    }
    const result = docker(options, command);
    if (!result) return capReachedLabel;
    const report = readJson(join(directory, "result.json"));
    const cases = browser ? browserCases(report, lane) : vitestCases(report, lane);
    const ran = cases.filter(row => row.status === "passed" || row.status === "failed");
    // A build/setup error, no tests, or an ambiguous selector is not an observed flake.
    if (ran.length !== 1 || identity(ran[0]) !== identity(failure)) return "rerun unavailable";
    if (result.status === 0 && ran[0].status === "passed") return "flaky under load";
    if (result.status === 1 && ran[0].status === "failed") return "fails alone";
    return "rerun unavailable";
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// Run the real selector using the gated tree's rules and the first-parent diff
// of each suspect. It is a replay, since the original PR's plan is not archived here.
async function select() {
  const [{ planRepositoryChangeGate, resolveMappedBrowserSpecs }, { selectGate },
    { loadPerformanceLaneConfig, selectPerformanceLane }, { selectionFor }, { changeBrowserCommand }] = await Promise.all([
    import("../../src/verification/change-selection.ts"), import("../../src/verification/gate-tier.ts"),
    import("../../src/verification/performance-lane.ts"), import("./gate-parity.mjs"),
    import("../../src/verification/browser-isolation.ts"),
  ]);
  const { suspects, failures, inventory } = JSON.parse(readFileSync(0, "utf8"));
  const map = readJson("config/gate/gate-map.json");
  const tiers = readJson("config/gate/test-tiers.json");
  const groups = readJson("config/unit-test-groups.json");
  const performance = loadPerformanceLaneConfig();
  const rows = [];
  for (const { sha, parent, paths } of suspects) {
    const { tier } = selectGate(paths, map);
    const plan = tier === "change"
      ? planRepositoryChangeGate(paths, map, { ...tiers, performance, base: parent, head: sha }, groups).plan : null;
    // The full gate can move the same shared-server specs to its long-workflow project.
    const changeProject = project => project === gateEvidence.browser.longWorkflowsProject ? "chromium" : project;
    const browserProjectEnabled = project => changeProject(project) === "chromium"
      || plan.browser.isolated.some(group => project === `chromium-${group}`);
    let browserGrep;
    if (plan) {
      resolveMappedBrowserSpecs(plan, inventory.filter(row => browserProjectEnabled(row.project))
        .map(row => ({ ...row, case: row.name })));
      browserGrep = new RegExp(changeBrowserCommand(plan.browser).argv.at(-1));
    }
    rows.push({ sha, tier, selected: failures.map(failure => {
      if (failure.lane === "axe") return false; // The full axe audit is a separate nightly invocation.
      if (tier === "none") return false;
      if (tier === "full") return null; // A computed full gate has its own optional suites and browser scope.
      if (failure.lane === "f19") return selectPerformanceLane("change", paths, performance).runs;
      if (failure.lane === "recovery") return plan.unit.recovery;
      if (failure.lane === "e2e") {
        if (!browserProjectEnabled(failure.project)) return false;
        const title = [changeProject(failure.project), failure.file.replace(/^tests\/e2e\//, ""),
          failure.name.replaceAll(" > ", " "), ...(failure.tags ?? [])].join(" ");
        return browserGrep.test(title);
      }
      return selectionFor(failure, plan, { groups, performance }).kind !== "not selected";
    }) });
  }
  console.log(JSON.stringify(rows));
}

function tierOf(failure, tiers, groups) {
  const { lane, file, tags = [] } = failure;
  if (lane === "axe") return "nightly";
  if (lane === "e2e") {
    if (tags.includes("@smoke")) return "core";
    return tiers?.browser?.[file]?.tier === "nightly" ? "nightly" : "select";
  }
  if (lane === "recovery" || lane === "f19") return "select";
  return tiers?.unit?.[file]?.tier ?? (groups?.parallel?.includes(file) || groups?.dbIsolated?.includes(file) ? "core" : "select");
}

function uniqueFailures(failures) {
  return [...new Map(failures.map(row => [identity(row), row])).values()];
}

function relabel(run, archive, worktree, head, lastGreen) {
  const deadline = performance.now() + relabelBudgetMs;
  const remainingMs = () => Math.max(0, Math.floor(deadline - performance.now()));
  const data = evidence(run, archive);
  const failures = uniqueFailures(data.failures);
  if (!failures.length) return;
  const tiers = readJson(join(worktree, "config/gate/test-tiers.json"));
  const groups = readJson(join(worktree, "config/unit-test-groups.json"));
  for (const failure of failures) {
    failure.tier = tierOf(failure, tiers, groups);
    if (failure.name === null) failure.label = suiteFailureLabel;
  }
  const cases = failures.filter(row => row.name !== null);
  for (const failure of cases.slice(relabelMaxReruns)) failure.label = capReachedLabel;
  let selection = [];
  try {
    const suspects = suspectCommits(resolve(dirname(script), "../.."), lastGreen, head, remainingMs);
    if ((!cases.length && !suspects?.length) || remainingMs() <= relabelCleanupMs) return;
    const docker = composeRunner(worktree, remainingMs);
    for (const failure of cases.slice(0, relabelMaxReruns)) {
      if (remainingMs() <= relabelCleanupMs) break;
      failure.label = "rerun unavailable";
      try { failure.label = rerun(run, docker, failure); }
      catch (error) { console.warn(error.message); }
      console.log(`${failure.file} ${failure.name}: ${failureLabel(failure)}`);
    }
    if (suspects?.length && remainingMs() > relabelCleanupMs) {
      const input = JSON.stringify({ suspects, failures, inventory: data.browser.inventory });
      const result = docker(["--no-deps", "-v", script + ":/app/scripts/dev/nightly-report.mjs:ro"],
        ["pnpm", "exec", "tsx", "scripts/dev/nightly-report.mjs", "select"], input);
      try {
        const rows = result?.status === 0 ? JSON.parse(result.stdout) : null;
        if (!Array.isArray(rows)) throw new Error("Missing selection rows.");
        selection = rows;
      } catch {
        console.warn("Change-gate selection replay was unavailable.");
      }
    }
  } finally {
    if (remainingMs() <= relabelCleanupMs) {
      for (const failure of cases) failure.label ??= capReachedLabel;
    }
    writeFileSync(join(run, "relabel.json"), JSON.stringify({ failures, selection }, null, 2) + "\n");
  }
}

function lanesFor(data, failed, gateAttempted) {
  const { commandLanes, browser, testCommand, recoveryCommand, testSteps, status } = gateEvidence;
  const rows = data.commands.flatMap(row => row.steps?.length ? row.steps : [{ ...row, lane: commandLanes[row.command] ?? row.lane }])
    .filter(row => row.status !== status.NOT_RUN);
  const sourcesByLane = {
    "fail-fast": [],
    unit: [
      { result: data.unit, files: ["unit.log"], expected: rows.some(row => row.name === testSteps.unit.name || row.command === testCommand) },
      { result: data.recovery, files: ["recovery-vitest.json"], expected: data.recoveryStarted || rows.some(row => row.command === recoveryCommand) },
    ],
    e2e: [{ result: data.browser, files: Object.values(browserResultSources), expected: rows.some(row => row.command === browser.test) }],
    f19: [{ result: data.f19, files: ["f19-vitest.json"], expected: rows.some(row => row.name === testSteps.f19.name) }],
  };
  const budgets = { unit: data.unitTiming?.warningAtMs ?? null, f19: data.f19Timing?.warningAtMs ?? null };
  const lanes = Object.entries(sourcesByLane).map(([lane, sources]) => {
    const executed = rows.filter(row => row.lane === lane);
    const starts = executed.map(row => Date.parse(row.startedAt)).filter(Number.isFinite);
    const ends = executed.map(row => Date.parse(row.finishedAt)).filter(Number.isFinite);
    const hasFailure = executed.some(row => row.status === status.FAIL) || data.failures.some(row =>
      (row.lane === "recovery" ? "unit" : row.lane) === lane);
    return { lane, status: hasFailure ? "FAIL" : executed.length ? "PASS" : "NOT_RUN",
      durationMs: starts.length && ends.length ? Math.max(...ends) - Math.min(...starts) : null,
      budgetMs: budgets[lane] ?? null, ...laneResults(sources, lane === "fail-fast") };
  });
  const axeTiming = data.axeLog.match(/Full axe audit wall time: (\d+) s; exit: (\d+)/);
  // Nightly attempts the audit after a full gate run, even if the gate fails.
  const axeStatus = failed.includes("audit") || (axeTiming && axeTiming[2] !== "0") || data.failures.some(row => row.lane === "axe") ? "FAIL"
    : axeTiming || gateAttempted ? "PASS" : "NOT_RUN";
  lanes.push({ lane: "axe", status: axeStatus,
    durationMs: axeTiming ? Number(axeTiming[1]) * 1000 : null, budgetMs: 20 * 60_000,
    ...laneResults([{ result: data.axe, files: Object.values(axeResultSources), expected: axeStatus !== "NOT_RUN" }]) });
  return lanes;
}

function laneResults(sources, noTests = false) {
  const missingResultSources = [...new Set(sources.flatMap(({ result, files, expected }) =>
    [...result.missingSources, ...(expected && result.tests === null ? files : [])]))];
  const knownTests = sources.reduce((sum, { result }) => sum + result.knownTests, 0);
  const tests = noTests ? 0 : sources.some(({ result, expected }) => expected && result.tests === null)
    || sources.every(({ result }) => result.tests === null) ? null : knownTests;
  return { tests, ...(tests === null && knownTests > 0 ? { knownTests } : {}),
    ...(missingResultSources.length ? { resultsMissing: true, missingResultSources } : {}) };
}

function needsTicket(run, today, failures) {
  const day = name => /^\d{8}T/.test(name) ? name.slice(0, 8) : "";
  const earliest = new Date(`${today.slice(0, 4)}-${today.slice(4, 6)}-${today.slice(6, 8)}T00:00:00Z`);
  earliest.setUTCDate(earliest.getUTCDate() - 6);
  const since = earliest.toISOString().slice(0, 10).replaceAll("-", "");
  const seen = new Map();
  function remember(date, cases) {
    for (const row of cases) {
      if (row.label !== "flaky under load") continue;
      const key = identity(row);
      if (!seen.has(key)) seen.set(key, { row, nights: new Set() });
      seen.get(key).nights.add(date);
    }
  }
  for (const entry of readdirSync(dirname(run), { withFileTypes: true })) {
    const date = day(entry.name);
    if (entry.isDirectory() && entry.name !== basename(run) && date >= since && date <= today) {
      remember(date, list(readJson(join(dirname(run), entry.name, "nightly-report.json"))?.failures).filter(row => row && typeof row.file === "string"));
    }
  }
  remember(today, failures);
  return [...seen.values()].filter(({ nights }) => nights.size >= 3)
    .map(({ row: { lane, file, name, project }, nights }) => ({ lane, file, name, project, nights: [...nights].sort() }));
}

function report(run, archive, head, lastGreen, result, ...failed) {
  const data = evidence(run, archive);
  const relabelFile = "relabel.json";
  const relabelEvidence = jsonEvidence(join(run, relabelFile));
  const relabeled = relabelEvidence.value;
  const relabelRows = list(relabeled?.failures);
  const isFailure = row => typeof row?.file === "string" && testFile(row.file) &&
    (typeof row.name === "string" || row.name === null) && ["unit", "recovery", "f19", "e2e", "axe"].includes(row.lane);
  const reruns = new Map(relabelRows.filter(isFailure).map(row => [identity(row), row]));
  const indices = new Map(relabelRows.flatMap((row, index) => isFailure(row) ? [[identity(row), index]] : []));
  const suspects = suspectCommits(resolve(dirname(script), "../.."), lastGreen, head);
  const selection = new Map(list(relabeled?.selection).filter(row => typeof row?.sha === "string").map(row => [row.sha, row]));
  const root = resolve(dirname(script), "../..");
  const tiers = readJson(join(root, "config/gate/test-tiers.json"));
  const groups = readJson(join(root, "config/unit-test-groups.json"));
  const failures = uniqueFailures([...reruns.values(), ...data.failures]).map(raw => {
    const key = identity(raw);
    const failure = { ...raw, ...reruns.get(key) };
    return { ...failure, tier: failure.tier ?? tierOf(failure, tiers, groups), label: failureLabel(failure),
      changeGateSelection: (suspects ?? []).map(({ sha }) => ({
        sha, tier: selection.get(sha)?.tier ?? null, selected: selection.get(sha)?.selected?.[indices.get(key)] ?? null,
      })),
    };
  });
  const date = basename(run).slice(0, 8);
  const gateAttempted = Boolean(archive) || result === "PASS" || failed.includes("gate") || failed.includes("audit");
  const missingRecords = gateAttempted ? data.missingRecords : [];
  const missingRelabel = relabelEvidence.invalid || (relabeled !== null &&
    (!Array.isArray(relabeled.failures) || !Array.isArray(relabeled.selection)))
    || relabelRows.length !== reruns.size || data.failures.some(row => row.name !== null && !reruns.get(identity(row))?.label);
  const missingResultSources = [...missingRecords, ...(missingRelabel ? [relabelFile] : [])];
  const lanes = lanesFor(data, failed, gateAttempted);
  const failedCommands = [...new Set(data.commands.flatMap(row => {
    const steps = row.steps?.filter(step => step.status === "FAIL") ?? [];
    return steps.length ? steps.map(step => `${row.command} / ${step.name}`) : row.status === "FAIL" ? [row.command] : [];
  }))];
  if (failedCommands.some(command => command !== "pnpm verify")) {
    const wrapper = failedCommands.indexOf("pnpm verify");
    if (wrapper >= 0) failedCommands.splice(wrapper, 1);
  }
  const needs = needsTicket(run, date, failures);
  const record = { schema: 1, head: head || null, lastGreen: lastGreen || null, result, lanes, failedPhases: failed,
    ...(data.gateError ? { gateError: data.gateError } : {}),
    ...(missingResultSources.length ? { missingResultSources } : {}), failedCommands,
    suspects: suspects?.map(({ sha, parent }) => ({ sha, parent })) ?? null, failures, needsTicket: needs };
  writeFileSync(join(run, "nightly-report.json"), JSON.stringify(record, null, 2) + "\n");
  const seconds = ms => ms === null ? "—" : `${(ms / 1000).toFixed(1)} s`;
  const title = row => [row.file, row.name ?? row.suite, row.project].filter(Boolean).map(markdown).join(" · ");
  const fullReport = join(run, "nightly-report.md");
  const limited = (rows, limit, description, format) => [
    ...rows.slice(0, limit).flatMap(format),
    ...(rows.length > limit ? [`… ${rows.length - limit} more ${description}, see \`${fullReport}\`.`] : []),
  ];
  const render = ({ compact = false } = {}) => [`## Nightly report · ${result}`, "",
    ...(compact ? [`Full report (including change-gate selections): \`${fullReport}\`.`, ""] : []),
    ...(missingRecords.length ? [`Missing gate results: ${missingRecords.join(", ")}`, ""] : []),
    "| Lane | Result | Time | Tests | Advisory |", "| --- | --- | ---: | ---: | ---: |",
    ...lanes.map(row => {
      const missing = row.missingResultSources?.join(", ");
      const tests = row.tests === null ? (row.knownTests ? `at least ${row.knownTests} (results incomplete)`
        : missing ? `results missing (${missing})` : "—")
        : row.tests + (missing ? ` (failure results missing: ${missing})` : "");
      return `| ${row.lane} | ${row.status} | ${seconds(row.durationMs)} | ${tests} | ${seconds(row.budgetMs)} |`;
    }),
    "", "### Suspect commits since the last green night", "",
    ...(suspects?.length ? limited(suspects, compact ? 12 : Infinity, "suspect commits", ({ sha }) => `- \`${sha}\``)
      : [record.lastGreen && suspects ? "None." : "Commit range unavailable."]),
    "", "### Failures", "",
    ...failed.map(phase => `- Phase \`${markdown(phase)}\``),
    ...failedCommands.map(command => `- ${markdown(command)}`),
    ...(data.gateError ? [`- ${markdown(data.gateError)}`] : []),
    ...missingResultSources.map(source => `- details unavailable: ${source}`),
    ...lanes.filter(row => row.resultsMissing).map(row => `- ${row.lane} details unavailable: ${row.missingResultSources.join(", ")}`),
    ...limited(failures, compact ? 10 : Infinity, "failures", row => [
      `- ${title(row)} · ${row.tier} · ${row.label}`,
      ...(compact ? [] : row.changeGateSelection.map(({ sha, tier, selected }) =>
        `  - \`${sha.slice(0, 12)}\` · ${tier ?? "unknown tier"} · ${selected === null ? "selection unavailable" : selected ? "selected" : "not selected"}`)),
    ]),
    ...(!failures.length && !failedCommands.length && !data.gateError
      ? [failed.length ? "No failing test or command was identified." : "None."] : []),
    "", "### Needs a ticket", "",
    ...(needs.length ? limited(needs, compact ? 10 : Infinity, "ticket candidates",
      row => `- ${title(row)} · flaky on ${row.nights.length} of the last seven UTC nights`) : ["None."]),
  ].join("\n") + "\n";
  writeFileSync(fullReport, render());
  if (result === "FAIL") writeFileSync(join(run, "issue-report.md"), render({ compact: true }));
}

const [phase, run, ...args] = process.argv.slice(2);
if (phase === "select") await select();
else if (phase === "relabel") {
  const [worktree, archive, head, lastGreen] = args;
  relabel(run, archive, worktree, head, lastGreen);
} else if (phase === "report") report(run, ...args);
else throw new Error("Expected nightly-report.mjs relabel or report");
