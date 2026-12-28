import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { appendFileSync, createWriteStream, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { parseCLI } from "vitest/node";
import { z } from "zod";
import durations from "../../config/unit-test-durations.json" with { type: "json" };
import { platformFileSkips, reportPlatformSkip } from "../../config/test-platform-selection";
import groups from "../../config/unit-test-groups.json" with { type: "json" };
import { loadPerformanceLaneConfig } from "../../src/verification/performance-lane";
import { fixtureFileDigest, processFixtureFiles } from "../../src/verification/unit-test-fixtures";
import type { GateUnitPlan, UnitGroupInvocation, UnitTestGroups } from "../../src/verification/unit-test-groups";
import { plannedGateConcurrency, vitestTestFailure, vitestWorkerExit } from "../../src/verification/adaptive-gate";
import { classifyResourceFailure, oomKillDelta, probeResources, runResourceAttempts, type ResourceAttempt, type WorkerKind } from "./gate-resources.mjs";
import { gateConcurrency } from "../../src/verification/gate-concurrency";
import { runBoundedGroups, selectedUnitRunPlan, serialRunPlan, unitGroupProblems } from "../../src/verification/unit-test-groups";
import { hasUnitCloneDatabases, validateUnitCloneDatabases } from "../../src/config/verification-database-url";

const performance = loadPerformanceLaneConfig();
const repositoryFiles = () => new Set(["src", "tests", "scripts", "config", "drizzle", "docs"].flatMap(root => readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => `${entry.parentPath}/${entry.name}`)));

const unitPlanSchema: z.ZodType<GateUnitPlan> = z.strictObject({
  coreExcludes: z.array(z.string()),
  files: z.array(z.string()),
  groups: z.array(z.string()),
  recovery: z.boolean(),
  performance: z.boolean(),
});

const children = new Set<ChildProcess>();
let interrupted = 0;

async function vitest(args: string[], logFile?: string): Promise<number> {
  if (interrupted) return interrupted;
  const env = { ...process.env };
  delete env.GATE_UNIT_PLAN;
  if (logFile) env.SCOPESIGMA_GROUPED_UNIT_CHILD = "1";
  return new Promise(resolveExit => {
    const log = logFile ? createWriteStream(logFile) : undefined;
    const child = spawn(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--config", "config/vitest.config.ts", ...args], {
      stdio: ["inherit", "pipe", "pipe"],
      env,
    });
    children.add(child);
    child.stdout!.on("data", data => { process.stdout.write(data); log?.write(data); });
    child.stderr!.on("data", data => { process.stderr.write(data); log?.write(data); });
    child.on("error", error => { process.stderr.write(`${error.message}\n`); });
    child.on("close", (code, signal) => {
      if (signal === "SIGKILL") process.stderr.write("Vitest terminated by SIGKILL.\n");
      const result = signal === "SIGKILL" ? 137 : code ?? 1;
      children.delete(child);
      if (log) log.end(() => resolveExit(result));
      else resolveExit(result);
    });
  });
}

function refuseUnitFlag(reason: string, jsonAlternative = false): never {
  throw new Error(`The grouped unit runner cannot ${reason}.${jsonAlternative ? " Use --outputFile=<file> for combined JSON." : ""}`);
}

export async function runUnitTests(argv: string[], runVitest = vitest): Promise<number> {
  if (argv[0] === "--refresh-fixtures") {
    const name = argv[1];
    const configuration = JSON.parse(readFileSync("config/unit-test-groups.json", "utf8")) as UnitTestGroups;
    const group = name && configuration.serialGroups?.[name];
    if (argv.length !== 2 || !group || group.resource !== "process") throw new Error("Usage: pnpm test:fixtures:refresh <process-group>");
    const files = repositoryFiles(), problems: string[] = [];
    const read = (file: string) => readFileSync(file, "utf8");
    const inputs = processFixtureFiles(group.files, files, read, message => problems.push(message));
    if (problems.length) throw new Error(problems.join("\n"));
    group.fixtureRoots = Object.fromEntries(inputs.filter(file => files.has(file)).map(file => [file, fixtureFileDigest(read(file))]));
    writeFileSync("config/unit-test-groups.json", `${JSON.stringify(configuration, null, 2)}\n`);
    console.log(`Updated ${name} fixture bindings (invoke only after isolation review):`);
    for (const [file, digest] of Object.entries(group.fixtureRoots)) console.log(`${file} sha256=${digest}`);
    return 0;
  }
  const printPlan = argv[0] === "--plan";
  if (printPlan) argv = argv.slice(1);
  const parsed = parseCLI(["vitest", "run", ...argv]);
  // Focused/project/shard invocations retain Vitest's own selection semantics.
  // Its explicit groupOrder values also keep direct Vitest/watch invocations safe.
  if (parsed.filter.length || parsed.options.project || parsed.options.shard || argv.some(arg => ["--help", "-h", "--version", "-v"].includes(arg))) {
    if (printPlan) throw new Error("--plan requires a grouped unit run.");
    return runVitest(argv);
  } else {
    // A negative toggle alone needs no forwarding. Check for positive coverage
    // and coverage sub-options even when a later negative toggle masks them.
    if (argv.some(arg => arg !== "--no-coverage" && /^--(?:no-)?coverage(?:[.=]|$)/.test(arg))) {
      refuseUnitFlag("merge coverage (--coverage)");
    }
    if (parsed.options.mergeReports !== undefined) refuseUnitFlag("replay blob reports (--merge-reports). Use direct Vitest for blob replay");
    // Each child owns its reporter output; merge JSON only after all children close.
    const forwarded: string[] = [];
    let requestedJson: string | undefined;
    let wantsJson = false;
    for (let index = 0; index < argv.length; index++) {
      const arg = argv[index]!;
      const equals = arg.indexOf("=");
      const flag = equals < 0 ? arg : arg.slice(0, equals);
      if (/^--(?:outputFile|output-file)(?:\.|$)/.test(flag)) {
        if (!/^--(?:outputFile|output-file)(?:\.json)?$/.test(flag)) refuseUnitFlag(`merge ${flag}`, true);
        const path = equals < 0 ? argv[++index] : arg.slice(equals + 1);
        if (!path || (equals < 0 && path.startsWith("-"))) refuseUnitFlag(`use ${flag} without a file`, true);
        requestedJson = path;
      } else if (flag === "--reporter") {
        const reporter = equals < 0 ? argv[++index] : arg.slice(equals + 1);
        if (reporter !== "default" && reporter !== "json") refuseUnitFlag(`merge --reporter=${reporter ?? ""}`, true);
        wantsJson ||= reporter === "json";
      } else if (flag === "--no-reporter" && arg !== flag) {
        refuseUnitFlag(`use ${arg}`, true);
      } else if (arg !== "--no-reporter" && arg !== "--no-coverage") {
        forwarded.push(arg);
      }
    }
    if (wantsJson && !requestedJson) {
      refuseUnitFlag("write --reporter=json to stdout", true);
    }
    const selection = process.env.GATE_UNIT_PLAN === undefined
      ? undefined
      : unitPlanSchema.parse(JSON.parse(process.env.GATE_UNIT_PLAN));
    const dedicatedCloneCluster = selection !== undefined || hasUnitCloneDatabases(process.env);
    if (dedicatedCloneCluster) validateUnitCloneDatabases(process.env);
    const files = repositoryFiles();
    // Gate exclusions select child tests, but the reviewed groups must be safe as a whole.
    const problems = unitGroupProblems(groups, durations, performance.files, files, file => readFileSync(file, "utf8"));
    if (problems.length) throw new Error(`Unit group guard refused:\n${problems.join("\n")}`);
    const gatePlan = plannedGateConcurrency();
    const { availableCpus: cpuCount, serialUnitGroups, overlapUnitWork, overlapDbWithSerial } =
      gatePlan ?? gateConcurrency(availableParallelism(), { unitCpus: process.env.SCOPESIGMA_UNIT_CPUS });
    const platformSkips = platformFileSkips();
    platformSkips.forEach(reportPlatformSkip);
    const excluded = [...(parsed.options.exclude ?? []), ...platformSkips.map(skip => skip.file)];
    const changePlan = selection && selectedUnitRunPlan(selection, groups, files, durations.durationMs, performance.files, excluded);
    const plan = changePlan ?? serialRunPlan(groups, durations.durationMs, performance.files, excluded);
    const parallelJob: UnitGroupInvocation | undefined = changePlan
      ? changePlan.parallel
      : { name: "parallel", projects: ["pure", "db-isolated"], arguments: [] };
    const clusterProjects = new Set(Object.entries(groups.serialGroups)
      .filter(([, group]) => group.resource === "cluster")
      .map(([name]) => `serial-${name}`));
    const earlyCluster = !gatePlan && !dedicatedCloneCluster && overlapDbWithSerial && plan.concurrent.find(group => clusterProjects.has(group.name));
    const concurrency = dedicatedCloneCluster && !gatePlan ? Math.max(2, serialUnitGroups) : serialUnitGroups;
    const overlap = gatePlan?.overlapDbWithSerial ?? (dedicatedCloneCluster || overlapUnitWork);
    const overlapDb = gatePlan?.overlapDbWithSerial ?? (dedicatedCloneCluster || !!earlyCluster);
    if (printPlan) {
      console.log(JSON.stringify({
        parallelProjects: earlyCluster ? [["pure"], ["db-isolated"]] : parallelJob ? [parallelJob.projects] : [],
        parallel: parallelJob, concurrent: plan.concurrent, quiet: plan.quiet, skipped: plan.skipped,
        earlyCluster: earlyCluster ? earlyCluster.name : null, overlap, concurrency,
      }, null, 2));
      return 0;
    }
    const directory = resolve(process.env.SCOPESIGMA_UNIT_LOG_DIR ?? `reports/private/unit-groups/${Date.now()}-${process.pid}`);
    mkdirSync(directory, { recursive: true });
    const results: Array<{ name: string; exitCode: number; durationMs: number; report: string }> = [];
    const started = performanceNow();
    console.log(`[unit groups] concurrency=${concurrency} overlap=${overlap} overlap-db-with-serial=${overlapDb} cpus=${cpuCount} logs=${directory}`);
    const run = async (name: string, projects: string[], selection: string[] = []) => {
      const start = performanceNow(), report = join(directory, `${name}.json`);
      const log = join(directory, `${name}.log`);
      const execute = () => runVitest([...forwarded, ...selection, ...projects.flatMap(project => ["--project", project]), "--reporter=default", "--reporter=json", `--outputFile=${report}`], log);
      const kind: WorkerKind | undefined = projects.includes("db-isolated") ? "database"
        : projects.every(project => project === "pure" || project.startsWith("serial")) ? "serial" : undefined;
      const before = gatePlan && kind ? probeResources() : undefined;
      let exitCode: number;
      if (gatePlan && kind && process.env.GATE_MEASURE_WORKERS === "1" && process.env.GATE_EXPORT_DIRECTORY) {
        const attempts: ResourceAttempt[] = [];
        const result = await runResourceAttempts({ browser: 1, serial: 1, database: 1 },
          async () => ({ code: await execute(), kind }), { attempts, limit: 0 });
        exitCode = result.code;
        appendFileSync(join(process.env.GATE_EXPORT_DIRECTORY, "resource-attempts.jsonl"),
          JSON.stringify({ event: "measurement", data: attempts[0] }) + "\n");
      } else {
        exitCode = await execute();
      }
      if (gatePlan && exitCode) {
        const oomKills = before ? oomKillDelta(before, probeResources()) : 0;
        const output = kind ? readFileSync(log, "utf8") : "";
        // A cgroup kill may belong to another phase running in parallel.
        const workerOom = oomKills > 0 && output.includes(vitestWorkerExit);
        let testFailure = false;
        try { testFailure = vitestTestFailure(JSON.parse(readFileSync(report, "utf8")), workerOom); }
        catch { /* A terminated child may not write a report. */ }
        if (testFailure) console.log("[gate failure] Vitest reported a failing test.");
        const reason = classifyResourceFailure({ code: exitCode, output, assertionFailed: testFailure, oomKills: workerOom ? oomKills : 0 });
        if (kind && reason) console.log(`[gate worker resource] ${kind}: ${reason}`);
      }
      const durationMs = Math.round(performanceNow() - start);
      results.push({ name, exitCode, durationMs, report });
      console.log(`[unit group] name=${name} durationMs=${durationMs} exitCode=${exitCode}`);
      return exitCode;
    };
    for (const name of plan.skipped) console.log(`[unit group] name=${name} skipped=all files excluded`);
    const parallel = () => run("parallel", ["pure", "db-isolated"], overlapUnitWork ? ["--no-cache"] : []);
    const serial = ({ name, projects, arguments: args }: UnitGroupInvocation) =>
      run(name, projects, [...args, "--no-cache"]);
    if (gatePlan) {
      // Attribute each failure and peak to the project that ran. Serial groups
      // and clone forks use separate phases so their budgets do not multiply.
      const runParallel = async () => {
        if (!parallelJob) return 0;
        const exits = [];
        for (const project of parallelJob.projects) {
          exits.push(await run(`parallel-${project}`, [project], [...parallelJob.arguments, "--passWithNoTests", ...(overlapDb ? ["--no-cache"] : [])]));
        }
        return exits.find(code => code !== 0) ?? 0;
      };
      if (overlapDb && parallelJob && dedicatedCloneCluster) {
        await runBoundedGroups([parallelJob, ...plan.concurrent], concurrency, group =>
          group === parallelJob ? runParallel() : serial(group));
      } else {
        await runParallel();
        await runBoundedGroups(plan.concurrent, concurrency, serial);
      }
    } else if (dedicatedCloneCluster) {
      const jobs = parallelJob ? [parallelJob, ...plan.concurrent] : plan.concurrent;
      await runBoundedGroups(jobs, concurrency, serial);
    } else if (earlyCluster) {
      // Pure can use all three CPUs reserved outside the browser cap. Once it
      // finishes, two DB clone forks can share those CPUs with one cluster fork.
      await run("parallel-pure", ["pure"], ["--no-cache"]);
      await Promise.all([run("parallel-db", ["db-isolated"], ["--no-cache"]), serial(earlyCluster)]);
      await runBoundedGroups(plan.concurrent.filter(group => group !== earlyCluster), concurrency, serial);
    } else if (overlapUnitWork) {
      // The first slot belongs to the shared cluster: template/clone teardown
      // must finish before shared serial setup provisions that cluster's roles.
      // All other slots are guarded process groups or dedicated clusters.
      await runBoundedGroups(plan.concurrent, concurrency, async group => {
        if (group.name === "serial") await parallel();
        return serial(group);
      });
    } else {
      await parallel();
      await runBoundedGroups(plan.concurrent, concurrency, serial);
    }
    console.log(`[unit groups] durationMs=${Math.round(performanceNow() - started)}`);
    for (const group of plan.quiet) await run(group.name, group.projects, group.arguments);
    const reports = results.flatMap(result => {
      try { return [JSON.parse(readFileSync(result.report, "utf8")) as Record<string, unknown>]; }
      catch { return []; } // A startup failure has a nonzero exit and its full log.
    });
    const durationMs = Math.round(performanceNow() - started);
    const summary: Record<string, unknown> = { success: !interrupted && reports.length === results.length && results.every(result => result.exitCode === 0), platformSkips, startTime: Date.now() - durationMs, durationMs, testResults: reports.flatMap(report => report.testResults as unknown[]) };
    for (const key of ["numTotalTestSuites", "numPassedTestSuites", "numFailedTestSuites", "numPendingTestSuites", "numTotalTests", "numPassedTests", "numFailedTests", "numPendingTests", "numTodoTests"]) summary[key] = reports.reduce((sum, report) => sum + Number(report[key] ?? 0), 0);
    if (requestedJson) {
      mkdirSync(resolve(requestedJson, ".."), { recursive: true });
      writeFileSync(requestedJson, JSON.stringify(summary));
    }
    writeFileSync(join(directory, "groups.json"), JSON.stringify({ concurrency, cpuCount, overlapUnitWork: overlap, overlapDbWithSerial: overlapDb, durationMs, skipped: plan.skipped, results, summary }, null, 2));
    console.log(`[unit total] files=${(summary.testResults as unknown[]).length} tests=${summary.numTotalTests} passed=${summary.numPassedTests} failed=${summary.numFailedTests} durationMs=${durationMs}`);
    if (process.env.SCOPESIGMA_CHECK_UNIT_TIMINGS === "1") {
      const timingReport = process.env.SCOPESIGMA_UNIT_TIMING_REPORT ?? join(directory, "unit-timings.json");
      const checked = spawnSync(process.execPath, [
        "scripts/dev/check-test-budget.mjs", "--timings", "-", "config/gate/test-budget-timings.json", timingReport,
      ], {
        input: JSON.stringify(summary),
        stdio: ["pipe", "inherit", "inherit"],
      });
      if (checked.error || checked.status !== 0) console.warn(`Unit timing advisory: could not write ${timingReport}.`);
    }
    return interrupted || (summary.success ? 0 : 1);
  }
}

export async function runUnitTestsCli(argv: string[]): Promise<number> {
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) process.on(signal, () => {
    interrupted = code;
    for (const child of children) child.kill(signal);
  });
  return runUnitTests(argv);
}

function performanceNow() { return globalThis.performance.now(); }
