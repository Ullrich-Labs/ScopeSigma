// Tiered gate runner (D-148 / ADR-082). Run through scripts/gate.sh, which computes the
// changed paths and release tag on the host.
import { childEnvironment } from "../ops/child-environment";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { selectGate, selectUnitSuites, type GateCommand, type GateMap } from "@/verification/gate-tier";
import { loadPerformanceLaneConfig, performanceCoverage, selectPerformanceLane } from "@/verification/performance-lane";
import { planRepositoryChangeGate, resolveMappedBrowserSpecs, type ChangeGatePlan, type TestTiers } from "@/verification/change-selection";
import type { UnitTestGroups } from "@/verification/unit-test-groups";
import { assertRecoveryEnvironment } from "@/verification/recovery-environment";
import { validateGateDatabases } from "@/verification/gate-databases";
import { changeBrowserCommand, changeBrowserDiscoveryCommand } from "@/verification/browser-isolation";
import { browserReportCases, browserSmokeInventory } from "@/verification/browser-cases.mjs";
import { AdaptiveGate, browserTestFailure, resourceLog } from "@/verification/adaptive-gate";
import { probeResources, resourceExitCode } from "./gate-resources.mjs";
import { parseGateWorkerOverrides } from "@/verification/gate-concurrency";
import { e2eGateEnvironment, fullGateEnvironment, gateTestEnvironment } from "@/verification/gate-environment";
import { laneIds } from "@/verification/gate-evidence";
import { createChangeLaneRun, f19VitestConfigs, runGateLanes, type ChangeLane, type ChangeLaneRow } from "@/verification/gate-lanes";
import { evaluateLaneBudgets, laneBudgetAction, laneSelections, parseLaneBudgets, type LaneWorkers } from "@/verification/lane-budgets";
import { checkPowershellDeployTests, formatPowershellSkipLine, powershellHostOnlySkipRecords } from "@/verification/powershell-test-support";
import { backupDownloadDirectory } from "../ops/backup-space-policy";
import { assertGateBackupSpace } from "./gate-backup-space";

const verificationStarted = performance.now();
const GATE_CONFIG = "config/gate";
assertRecoveryEnvironment(process.env);
for (const [name, value] of Object.entries({
  GATE_BASE: process.env.GATE_BASE, GATE_HEAD: process.env.GATE_HEAD, GATE_CHANGED_PATHS: process.env.GATE_CHANGED_PATHS,
})) if (value === undefined) throw new Error(`The tiered gate requires ${name}; run it through scripts/gate.sh.`);
const base = process.env.GATE_BASE!, head = process.env.GATE_HEAD!;
if (process.env.SOURCE_REVISION !== head) throw new Error("SOURCE_REVISION must equal GATE_HEAD.");
const planOnly = process.env.GATE_PLAN_ONLY === "1";
const milestone = process.env.VERIFICATION_MILESTONE ?? "m7";
if (!["m3", "m4a", "m4b", "m5", "m6", "m7"].includes(milestone)) throw new Error("Unsupported verification milestone.");
const workerOverrides = parseGateWorkerOverrides({
  playwrightWorkers: process.env.SCOPESIGMA_E2E_WORKERS,
  unitCpus: process.env.SCOPESIGMA_UNIT_CPUS,
});
const hasWorkerOverrides = workerOverrides.playwrightWorkers !== undefined || workerOverrides.unitCpus !== undefined;

const map = JSON.parse(readFileSync(`${GATE_CONFIG}/gate-map.json`, "utf8")) as GateMap;
const unitTestGroups = JSON.parse(readFileSync("config/unit-test-groups.json", "utf8")) as UnitTestGroups;
const changedPaths = process.env.GATE_CHANGED_PATHS!.split("\n");
const options = { forceFull: process.env.GATE_FORCE_FULL === "1", releaseTag: process.env.GATE_RELEASE_TAG };
const selection = selectGate(changedPaths, map, options);
const unitSuites = selectUnitSuites(selection.decisions.map(row => row.path), map, unitTestGroups, options);
const unitExcludes = unitSuites.filter(suite => !suite.runs).flatMap(suite => suite.files);
const performanceConfig = loadPerformanceLaneConfig();
const performanceLane = selectPerformanceLane(selection.tier, changedPaths, performanceConfig, options);
const browserSpecs = selection.browserSpecs.filter(spec => existsSync(spec)); // a deleted spec cannot run
const isolatedSpecs = selection.isolatedSpecs.filter(({ spec }) => existsSync(spec));

const selectedLanes = process.env.GATE_LANES?.split(",");
const runsUnitLane = selection.tier !== "none"
  && (selection.tier !== "full" || !selectedLanes || selectedLanes.includes(laneIds.unit));
const powershellTests = runsUnitLane ? checkPowershellDeployTests() : null;
const hostOnlySkips = powershellTests ? powershellHostOnlySkipRecords(powershellTests) : [];
const powershellSkipLine = powershellTests ? formatPowershellSkipLine(powershellTests) : null;

const logTier = () => console.log(`Gate tier: ${selection.tier.toUpperCase()} (${selection.reason})`);
if (selection.tier !== "change") logTier();
if (selection.tier !== "change") console.log(`Performance lane: ${performanceLane.runs ? "RUNS" : "SKIPPED"} (${performanceLane.reason})`);
if (powershellSkipLine) console.log(powershellSkipLine);
if (hasWorkerOverrides) console.log(`Gate worker overrides: ${JSON.stringify(workerOverrides)}`);
if (selection.tier !== "change") for (const suite of unitSuites) console.log(`Unit suite ${suite.name}: ${suite.runs ? "RUNS" : "SKIPPED"} (${suite.reason})`);
console.log(`Base ${base}, head ${head}, dirty ${process.env.SOURCE_DIRTY ?? "UNKNOWN"}`);
for (const row of selection.decisions) console.log(`  ${row.class.padEnd(4)}  ${row.path}  [${row.reason}]`);
if (selection.tier !== "change" && browserSpecs.length) console.log(`Browser specs (${browserSpecs.length}): ${browserSpecs.join(" ")}`);

if (selection.tier !== "change" && isolatedSpecs.length) console.log(`Isolated specs (${isolatedSpecs.length}): ${isolatedSpecs.map(({ project, spec }) => `${project}: ${spec}`).join("; ")}`);

let changePlan: ChangeGatePlan | undefined;
let changeInventory: ReadonlySet<string> | undefined;
const unitFile = /^src\/.*\.test\.ts$/;
if (selection.tier === "change") {
  const tiers = JSON.parse(readFileSync(`${GATE_CONFIG}/test-tiers.json`, "utf8")) as TestTiers;
  const paths = selection.decisions.map(row => row.path);
  const { plan, inventory } = planRepositoryChangeGate(paths, map,
    { ...tiers, performance: performanceConfig, base, head }, unitTestGroups);
  logTier();
  for (const { suite, decision, reason } of plan.reasons) {
    if (paths.includes(suite) && !inventory.has(suite)) console.log(`${suite}: SKIPPED (file was deleted)`);
    else console.log(`${suite}: ${decision} (${decision === "SKIPPED" ? "nightly: " : ""}${reason})`);
  }
  changePlan = plan;
  changeInventory = inventory;
}

interface ChangeCommand {
  argv: string[];
  env?: Partial<NodeJS.ProcessEnv>;
  report?: { path: string; type: "vitest" | "performance" } | { path: string; type: "browser"; plan: ChangeGatePlan };
  testRules?: boolean;
}

const reports = `reports/${milestone}`;
const changedTests = selection.decisions.map(({ path }) => path).filter(file => unitFile.test(file) && existsSync(file));
const smokeInventory = () => JSON.parse(readFileSync(`${GATE_CONFIG}/browser-smoke.json`, "utf8")) as { tests: string[] };
function budgetSelection(plan: ChangeGatePlan, inventory: ReadonlySet<string>, smoke = smokeInventory().tests) {
  const smokeSpecs = smoke.map(id => id.split(" › ")[1]!);
  return laneSelections(plan, inventory, unitTestGroups, performanceConfig.files, smokeSpecs, changedTests);
}
if (planOnly && changePlan && changeInventory) {
  console.log(`Planned lane selection: ${JSON.stringify(budgetSelection(changePlan, changeInventory))}`);
}

function changeCommands(plan: ChangeGatePlan, scratch: string): Record<ChangeLane, ChangeCommand[][]> {
  const vitest = (argv: string[], name: string, type: "vitest" | "performance" = "vitest"): ChangeCommand => {
    const path = join(scratch, `${name}.json`);
    return { argv: [...argv, "--reporter=default", "--reporter=json", `--outputFile=${path}`], report: { path, type } };
  };
  const browser = changeBrowserDiscoveryCommand(plan.browser);
  return {
    static: [
      [{ argv: ["pnpm", "lint"] }],
      [{ argv: ["pnpm", "db:check"] }],
      [{ argv: ["pnpm", "db:migrate:clean"] }],
      [{ argv: ["pnpm", "audit", "--prod"] }],
      ...(changedTests.length ? [[{ argv: ["pnpm", "test:budget", "--changed-files", ...changedTests], testRules: true }]] : []),
    ],
    unit: [
      [vitest(["pnpm", "test"], "unit")],
      ...(plan.unit.recovery ? [[vitest(["pnpm", "test:recovery"], "recovery")]] : []),
      ...(plan.unit.performance ? [[vitest([
        "pnpm", "exec", "vitest", "run", "--config", f19VitestConfigs.serial, "--project", "serial", ...performanceConfig.files,
      ], "performance", "performance")]] : []),
    ],
    // Next.js writes generated types during the build. Check those types
    // only after it finishes, while the unit lane runs independently.
    build: [[{ argv: ["pnpm", "build"] }], [{ argv: ["pnpm", "typecheck"] }]],
    browser: [[{ ...browser, report: { path: join(scratch, "browser.json"), type: "browser", plan } }]],
  };
}

function logChangeLane(lane: ChangeLane, line: string) {
  appendFileSync(`${reports}/lanes/${lane}.log`, line + "\n");
  console.log(`[${lane}] ${line}`);
}

async function runChangeCommand(
  lane: ChangeLane, command: ChangeCommand, environment: NodeJS.ProcessEnv, signal: AbortSignal,
  onSmokeDiscovered: (tests: string[]) => void,
) {
  let tests = 0, files = 0;
  const relevant = resourceLog();
  let exitSignal: NodeJS.Signals | null = null;
  const outcome = (code: number) => ({
    code, tests, files, signal: exitSignal, output: relevant.output(), cancelled: signal.aborted,
  });
  const execute = (argv: string[], env: NodeJS.ProcessEnv) => {
    if (signal.aborted) return Promise.resolve(1);
    logChangeLane(lane, `$ ${argv.join(" ")}`);
    return new Promise<number>((resolve, reject) => {
      // Each command owns a Linux process group so cancellation includes subprocesses.
      const child = spawn(argv[0]!, argv.slice(1), { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      let outputError: unknown;
      const cancel = () => {
        if (child.pid === undefined) return;
        try { process.kill(-child.pid, "SIGKILL"); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") outputError = error; }
      };
      signal.addEventListener("abort", cancel, { once: true });
      for (const stream of [child.stdout, child.stderr]) {
        if (stream) createInterface({ input: stream }).on("line", line => {
          try {
            logChangeLane(lane, line);
            relevant.add(line);
            if (command.testRules) {
              const metric = /^Test (cases|files): (\d+)\.$/.exec(line);
              if (metric?.[1] === "cases") tests = Number(metric[2]);
              else if (metric) files = Number(metric[2]);
            }
          } catch (error) { outputError = error; }
        });
      }
      child.once("error", error => {
        signal.removeEventListener("abort", cancel);
        reject(error);
      });
      child.once("close", (code, receivedSignal) => {
        exitSignal = receivedSignal;
        signal.removeEventListener("abort", cancel);
        if (outputError) reject(outputError);
        else resolve(code ?? 1);
      });
    });
  };

  const { argv, report } = command;
  if (report?.type === "browser") {
    const env = { ...environment, ...command.env, PLAYWRIGHT_JSON_OUTPUT_FILE: report.path };
    const listCode = await execute(argv, env);
    if (listCode !== 0 || signal.aborted) return outcome(listCode);
    const cases = browserReportCases(JSON.parse(await readFile(report.path, "utf8")));
    const { plan } = report;
    const runnable = new Set(cases.filter(row => !row.skipped).map(row => row.file));
    const emptySpecs = [...plan.browser.specs, ...plan.browser.wholeSpecs].filter(file => !runnable.has(file));
    if (emptySpecs.length) throw new Error(`Playwright discovered zero tests for selected specs: ${emptySpecs.join(", ")}`);
    if (!runnable.size) throw new Error("Playwright discovered zero tests for the selected change-tier browser plan.");
    const discoveredSmoke = browserSmokeInventory(cases).tests;
    onSmokeDiscovered(discoveredSmoke);
    resolveMappedBrowserSpecs(plan, cases);
    const selected = changeBrowserCommand(plan.browser);
    await rm(report.path);
    const code = await execute([...selected.argv, "--reporter=list,json"], env);
    if (signal.aborted) return outcome(code);
    if (code !== 0) {
      try { return { ...outcome(code), assertionFailed: browserTestFailure(JSON.parse(await readFile(report.path, "utf8"))) }; }
      catch { return outcome(code); } // A killed command may not finish its report.
    }
    const observed = browserReportCases(JSON.parse(await readFile(report.path, "utf8")));
    const ranSmoke = new Set(browserSmokeInventory(observed).tests);
    const missingSmoke = discoveredSmoke.filter(id => !ranSmoke.has(id));
    if (missingSmoke.length) throw new Error(`Playwright did not run discovered smoke cases:\n${missingSmoke.join("\n")}`);
    const ran = observed.filter(row => !row.skipped);
    return { ...outcome(code), tests: ran.length, files: new Set(ran.map(row => row.file)).size };
  }
  if (report && existsSync(report.path)) await rm(report.path, { force: true });
  const code = await execute(argv, environment);
  if (report && code === 0 && !signal.aborted) {
    const data = JSON.parse(await readFile(report.path, "utf8"));
    tests = data.numTotalTests;
    files = data.testResults.length;
    if (report.type === "performance") {
      const { problem } = performanceCoverage(data, performanceConfig.files, process.cwd());
      if (problem) throw new Error(problem);
    }
  }
  return outcome(code);
}

const parityOutput = process.argv[2] === "--parity-test-lanes" ? process.env.GATE_EXPORT_DIRECTORY : undefined;
if (process.argv[2] === "--parity-test-lanes" && (!parityOutput || !changePlan || planOnly || process.env.SOURCE_DIRTY !== "true")) {
  throw new Error("Parity test lanes require a change plan, private output directory and non-publishable source metadata.");
}

function reportLaneBudgets(
  lanes: ChangeLaneRow[], host: string, plan: ChangeGatePlan, selection: ReturnType<typeof budgetSelection>,
  totalSeconds: number, workers: LaneWorkers, smokeDrift: boolean,
) {
  const budgetPath = `${GATE_CONFIG}/lane-budgets.json`;
  if (!existsSync(budgetPath)) return;
  const config = parseLaneBudgets(JSON.parse(readFileSync(budgetPath, "utf8")));
  const evaluation = evaluateLaneBudgets(lanes, host, config, {
    selection, totalSeconds, workers,
    skipReference: smokeDrift ? "smoke inventory differs from the recorded inventory" : undefined,
    action: laneBudgetAction(changedPaths, plan, config),
  });
  lanes.forEach((row, index) => Object.assign(row, evaluation.lanes[index]));
  const metrics = [...evaluation.lanes, { lane: "total", ...evaluation.total }];
  for (const { lane, seconds, budgetSeconds, recordedSeconds, comparisonSkipped } of metrics) {
    const comparison = comparisonSkipped ? `comparison skipped: ${comparisonSkipped}`
      : `/ ${budgetSeconds ?? "unset"} s (recorded: ${recordedSeconds ?? "none"})`;
    console.log(`Budget ${lane}: ${seconds} s ${comparison}`);
  }
  for (const warning of evaluation.warnings) console.log(warning);
  if (evaluation.total.action === "required") console.log("Budget overrun requires action in this PR.");
  if (evaluation.total.action === "database or migration exception") console.log("Budget overrun: no action needed under the database or migration exception.");
  return evaluation.total;
}

if (!planOnly) {
  const commands: GateCommand[] = selection.tier === "full" ? [{ command: "pnpm verify", argv: ["pnpm", "verify"] }]
    : [];
  const host = process.env.GATE_HOST_ROLE || "unassigned";
  let scratch: string | undefined;
  const lanes: ChangeLaneRow[] = [];
  let resources: ReturnType<AdaptiveGate["evidence"]> | undefined;
  const record = {
    schema: changePlan ? "scopesigma-gate-run/2" : "scopesigma-gate-run/1",
    tier: selection.tier, forced: selection.forced, reason: selection.reason, base: changePlan?.base ?? base, head: changePlan?.head ?? head,
    ...(changePlan ? { host, lanes, plan: changePlan } : {}),
    ...(hasWorkerOverrides ? { workerOverrides } : {}),
    sourceRevision: process.env.SOURCE_REVISION, sourceDirty: process.env.SOURCE_DIRTY ?? "UNKNOWN", milestone,
    backend: process.env.GATE_BACKEND, hostArch: process.env.GATE_HOST_ARCH,
    startedAt: new Date().toISOString(), generatedAt: "", result: "NOT_RUN" as "PASS" | "FAIL" | "RUNNER_ERROR" | "NOT_REQUIRED" | "NOT_RUN",
    fullGateRecord: selection.tier === "full" ? `reports/${milestone}/verification-run.json` : null,
    paths: selection.decisions, browserSpecs, isolatedSpecs, slowUnitFilesExcluded: [], performanceLane, unitSuites, hostOnlySkips,
    commands: commands.map(({ command, argv }) => ({ command, argv, status: "NOT_RUN", exitCode: null as number | null, startedAt: null as string | null, finishedAt: null as string | null, error: undefined as string | undefined })),
  };
  const progressFile = process.env.GATE_EXPORT_DIRECTORY && join(process.env.GATE_EXPORT_DIRECTORY, "resource-progress.jsonl");
  const sampleProgress = () => {
    if (progressFile) appendFileSync(progressFile, JSON.stringify({ at: Date.now(), ...probeResources() }) + "\n");
  };
  sampleProgress();
  const progress = setInterval(sampleProgress, 2000);
  progress.unref();
  try {
    if (selection.tier === "full") await rm(`${reports}/verification-run.json`, { force: true });
    if (changePlan && changeInventory) {
      if (changePlan.browser.isolated.includes("backup")) await assertGateBackupSpace(backupDownloadDirectory(process.env));
      scratch = await mkdtemp(join(tmpdir(), "change-gate-"));
      const stages = changeCommands(changePlan, parityOutput ?? scratch);
      const changeRun = createChangeLaneRun<ChangeCommand>(parityOutput ? { ...stages, static: [] } : stages);
      lanes.push(...changeRun.lanes);
      await mkdir(`${reports}/lanes`, { recursive: true });
      for (const { lane } of lanes) await writeFile(`${reports}/lanes/${lane}.log`, "");
      const databases = validateGateDatabases(process.env);
      const environment = {
        ...childEnvironment(), ...databases.urls, ...gateTestEnvironment,
        ...(powershellSkipLine ? { SCOPESIGMA_PWSH_SKIP_REPORTED: "1" } : {}),
      };
      const browser = e2eGateEnvironment(environment, randomUUID().replaceAll("-", ""));
      const unit = { ...environment, GATE_UNIT_PLAN: JSON.stringify(changePlan.unit) };
      const adaptive = new AdaptiveGate("change");
      const schedule = adaptive.concurrency();
      let discoveredSmoke: string[] | undefined;
      const code = await runGateLanes(changeRun, {
        nowMs: () => performance.now(),
        sequential: schedule.laneMode === "sequential",
        run: (lane, command, signal) => {
          const grouped = command.argv[1] === "test";
          const kind = lane === "browser" ? "browser" : grouped ? "serial" : undefined;
          const vitest = command.report && command.report.type !== "browser" ? { report: command.report.path, grouped } : undefined;
          return adaptive.run(lane, command.argv.join(" "), kind, limits => runChangeCommand(lane, command, {
            ...(lane === "browser" ? browser : lane === "unit" ? unit : environment), GATE_WORKER_PLAN: JSON.stringify(limits),
          }, signal, tests => { discoveredSmoke = tests; }), vitest);
        },
      });
      resources = adaptive.evidence();
      const totalSeconds = Math.round(performance.now() - verificationStarted) / 1000;
      if (code) process.exitCode = resources.resource ? resourceExitCode : code;
      for (const { lane, reason, error } of lanes) {
        const detail = reason ?? error;
        if (detail) logChangeLane(lane, detail);
      }
      try {
        const recordedSmoke = smokeInventory().tests;
        const smokeDrift = discoveredSmoke !== undefined && JSON.stringify(discoveredSmoke) !== JSON.stringify(recordedSmoke);
        const laneSelection = budgetSelection(changePlan, changeInventory, discoveredSmoke ?? recordedSmoke);
        if (smokeDrift) console.log("Budget comparison skipped: smoke inventory drift (checked by the nightly gate).");
        const budgetTotal = reportLaneBudgets(lanes, host, changePlan, laneSelection, totalSeconds, {
          ...resources.workers, pure: resources.pureWorkers, schedule: schedule.laneMode, unitSchedule: schedule.overlapDbWithSerial ? "overlap" : "phased",
          retried: resources.retries > 0 || Boolean(process.env.GATE_WORKER_CEILINGS),
        }, smokeDrift);
        Object.assign(record, { budgetSelection: laneSelection, budgetTotal });
      } catch (error) {
        console.log(`Budget report unavailable: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    for (const row of record.commands) {
      row.startedAt = new Date().toISOString();
      try {
        row.exitCode = await new Promise<number>((resolve, reject) => {
          const child = spawn(row.argv[0]!, row.argv.slice(1), {
            env: {
              ...fullGateEnvironment(childEnvironment()), GATE_PERFORMANCE_LANE: JSON.stringify(performanceLane), GATE_UNIT_EXCLUDES: JSON.stringify(unitExcludes),
              ...(powershellSkipLine ? { SCOPESIGMA_PWSH_SKIP_REPORTED: "1" } : {}),
            },
            stdio: "inherit", windowsHide: true,
          });
          child.once("error", reject); child.once("exit", code => resolve(code ?? 1));
        });
      } catch (error) {
        row.error = error instanceof Error ? error.message : String(error); // could not spawn: no exit code
      }
      row.finishedAt = new Date().toISOString(); row.status = row.exitCode === 0 ? "PASS" : "FAIL";
      try {
        const full = JSON.parse(await readFile(`${reports}/verification-run.json`, "utf8"));
        if (full.sourceRevision === head) resources = full.resources;
      } catch { /* A killed runner can leave only the host-side journal. */ }
      if (row.exitCode !== 0) { process.exitCode = row.exitCode || 1; break; }
    }
  } finally {
    clearInterval(progress);
    sampleProgress();
    // Written on every path, including an unexpected error, so a run never lacks its record.
    const succeeded = changePlan
      ? lanes.length > 0 && lanes.every(row => row.status === "PASS")
      : record.commands.every(row => row.status === "PASS");
    record.result = selection.tier === "none" ? "NOT_REQUIRED" : succeeded ? "PASS" : resources?.resource ? "RUNNER_ERROR" : "FAIL";
    if (resources) Object.assign(record, { resources });
    if (record.result === "RUNNER_ERROR") Object.assign(record, { error: `RUNNER_ERROR: resource (${resources?.resource})` });
    record.generatedAt = new Date().toISOString();
    await mkdir(`reports/${milestone}`, { recursive: true });
    await writeFile(`${reports}/gate-run.json`, JSON.stringify(record, null, 2) + "\n");
    const destination = process.env.GATE_EXPORT_DIRECTORY;
    if (destination) {
      const files = ["gate-run.json"];
      if (selection.tier === "full") files.push("verification-run.json", "lanes", "shard.json");
      if (changePlan) files.push(...lanes.map(({ lane }) => `lanes/${lane}.log`));
      if (changePlan) await mkdir(`${destination}/lanes`, { recursive: true });
      for (const file of files) {
        try {
          if (existsSync(`${reports}/${file}`)) await cp(`${reports}/${file}`, `${destination}/${file}`, { recursive: true });
        } catch (error) {
          console.error(`Could not export gate evidence ${file}:`, error);
        }
      }
    }
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
  console.log(`Gate result: ${record.result} (${selection.tier} gate); record reports/${milestone}/gate-run.json`);
}
