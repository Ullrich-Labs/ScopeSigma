import { childEnvironment } from "../ops/child-environment";
import { randomUUID } from "node:crypto";
import { e2eGateEnvironment, fullGateEnvironment } from "@/verification/gate-environment";
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { AdaptiveGate, browserTestFailure, resourceLog } from "@/verification/adaptive-gate";
import { classifyResourceFailure, resourceExitCode } from "./gate-resources.mjs";
import { createInterface } from "node:readline";
import { Client, Pool } from "pg";
import { z } from "zod";
import { APPLICATION_POOL_MAX, BROWSER_SEED_POOL_MAX, DIAGNOSTIC_POOL_MAX, MIGRATION_POOL_MAX, PURGE_POOL_MAX, RECALCULATION_PARITY_POOL_MAX, REFRESH_FIXTURE_POOL_MAX, SINGLE_CONNECTION_TEST_POOL_MAX, TEST_FIXTURE_POOL_MAX, WRITE_PROTOCOL_WRITER_POOL_MAX } from "@/db/pool-limits";
import { type GateConcurrency } from "@/verification/gate-concurrency";
import { browserCommands, gateLaneSchema, gateLanes, laneIds, recoveryCommand, testCommand, testSteps } from "@/verification/gate-evidence";
import { serialGroupAdminVariable, serialGroupHost } from "@/verification/serial-group-protocol";
import { validateUnitCloneDatabases, validateVerificationDatabaseUrl } from "@/config/verification-database-url";
import type { UnitTestGroups } from "@/verification/unit-test-groups";
import { createGateRun, runGateLanes, type GateLane } from "@/verification/gate-lanes";
import { isolatedBrowserGroups } from "@/verification/browser-isolation";
import { loadPerformanceLaneConfig, performanceCoverage, type PerformanceLaneDecision } from "@/verification/performance-lane";
import { assertRecoveryEnvironment } from "@/verification/recovery-environment";
import { validateGateDatabases } from "@/verification/gate-databases";
import { checkPowershellDeployTests, formatPowershellSkipLine, powershellHostOnlySkipRecords } from "@/verification/powershell-test-support";
import { runWithPlaywrightArtifacts } from "./gate-playwright-artifacts";
import { backupDownloadDirectory } from "../ops/backup-space-policy";
import { assertGateBackupSpace } from "./gate-backup-space";

const milestone = process.env.VERIFICATION_MILESTONE ?? "m7";
if (!["m3", "m4a", "m4b", "m5", "m6", "m7"].includes(milestone)) throw new Error("Unsupported verification milestone.");
const directory = `reports/${milestone}`;
const now = () => new Date().toISOString();
const performanceLane: PerformanceLaneDecision = process.env.GATE_PERFORMANCE_LANE ? JSON.parse(process.env.GATE_PERFORMANCE_LANE) : { runs: true, reason: "standalone full verification" };
const unitExcludes = z.array(z.string()).parse(JSON.parse(process.env.GATE_UNIT_EXCLUDES ?? "[]"));
const selected = process.env.GATE_LANES?.split(",").map(lane => {
  const parsed = gateLaneSchema.safeParse(lane);
  if (!parsed.success) throw new Error("Invalid GATE_LANES");
  return parsed.data;
});
if (selected && new Set(selected).size !== selected.length) throw new Error("Invalid GATE_LANES");
let exitCode = 1;
const record = createGateRun({ performanceLane, sourceRevision: process.env.SOURCE_REVISION ?? "UNRECORDED", sourceDirty: process.env.SOURCE_DIRTY ?? "UNKNOWN", f19Files: [], now });

async function checkConnectionBudget(url: URL, planned: number, breakdown: string) {
  const client = new Client({ connectionString: url.toString(), connectionTimeoutMillis: 5_000, query_timeout: 5_000 });
  await client.connect();
  try {
    const { rows: [settings] } = await client.query<{ usable: number }>(`
      select current_setting('max_connections')::int
           - current_setting('superuser_reserved_connections')::int
           - current_setting('reserved_connections')::int as usable
    `);
    const usable = settings?.usable;
    if (typeof usable !== "number" || !Number.isSafeInteger(usable) || usable < 0) {
      throw new Error(`Full gate could not determine usable PostgreSQL connections on ${url.hostname}.`);
    }
    if (planned > usable) {
      throw new Error(`PostgreSQL connection limit: Full gate plans ${planned} PostgreSQL connections on ${url.hostname}, but only ${usable} non-reserved slots are configured. Apply the isolated Compose configuration before running the gate.`);
    }
    console.log(`[gate connections] host=${url.hostname} planned=${planned} (${breakdown}) usable=${usable} headroom=${usable - planned}`);
  } finally {
    await client.end();
  }
}

async function checkGateConnections(concurrency: GateConcurrency, executesF19: boolean) {
  const recovery = assertRecoveryEnvironment(process.env);
  const { admin, urls } = validateGateDatabases(process.env);
  const owns = (lane: GateLane) => !selected || selected.includes(lane);
  // The driver sets its default when constructing a pool; no connection is opened.
  const fixturePoolMax = new Pool().options.max;
  if (fixturePoolMax === undefined) throw new Error("Cannot determine the default PostgreSQL pool size.");
  const diagnosticDemand = 3 * DIAGNOSTIC_POOL_MAX;
  const nextServerDemand = APPLICATION_POOL_MAX + diagnosticDemand;
  // Shared, fresh and clone Next processes can retain idle connections. Count
  // the install-time admin server and purge pool too. Seeding precedes fixtures,
  // so reserve the larger pool plus three backup snapshot/dump connections.
  const nextPools = (2 + isolatedBrowserGroups.length + 1) * nextServerDemand + PURGE_POOL_MAX;
  const browserDemand = owns(laneIds.e2e) ? nextPools + Math.max(fixturePoolMax, BROWSER_SEED_POOL_MAX) + 3 : 0;
  // Reserve six fixture pools for shared serial work on the main cluster.
  // Clone forks, dedicated serial groups and recovery have separate servers.
  const sharedReserve = 6 * fixturePoolMax;
  const cloneDemand = concurrency.dbIsolatedWorkers * (3 * fixturePoolMax + diagnosticDemand);
  const unitDemand = owns(laneIds.unit) ? sharedReserve : 0;
  const overlaps = concurrency.laneMode === "concurrent" && browserDemand > 0 && unitDemand > 0;
  const middlePeak = overlaps ? browserDemand + unitDemand : Math.max(browserDemand, unitDemand);
  // F-19 reserves two default pools for baseline sealing, one default and
  // one single-connection pool for estimate validation, and a default admin
  // pool and capped application pool for each of the two refresh files. The
  // import-limit test adds a fixture pool and copy uses one connection.
  // The two domain files need no pools.
  const f19Demand = executesF19
    ? 5 * fixturePoolMax + 2 * SINGLE_CONNECTION_TEST_POOL_MAX + 2 * REFRESH_FIXTURE_POOL_MAX + TEST_FIXTURE_POOL_MAX
    : 0;
  const f19Peak = concurrency.laneMode === "concurrent" && owns(laneIds.unit)
    ? browserDemand + f19Demand : f19Demand;
  const mainPeak = Math.max(middlePeak, f19Peak, owns(laneIds.failFast) ? sharedReserve : 0);
  const devDemand = nextServerDemand + PURGE_POOL_MAX;
  const checks = [{
    url: admin,
    planned: mainPeak + devDemand,
    breakdown: `browser=${browserDemand} unit=${unitDemand} f19=${f19Demand} dev=${devDemand} overlap=${overlaps}`,
  }];
  if (owns(laneIds.unit)) {
    // Each group occupies one serial fork on its own service. The write-protocol
    // purge fixture uses the driver's default pool, as does its observer.
    const serialClusterDemand: Readonly<Record<string, number | undefined>> = {
      "integrity-audit": fixturePoolMax + Math.max(1, RECALCULATION_PARITY_POOL_MAX) + 1, // CLI and health check
      "integrity-audit-guards": fixturePoolMax + 2,
      "write-protocol": 2 * fixturePoolMax + WRITE_PROTOCOL_WRITER_POOL_MAX + 2,
    };
    const { serialGroups } = JSON.parse(await readFile("config/unit-test-groups.json", "utf8")) as UnitTestGroups;
    if (!serialGroups) throw new Error("Full gate requires serial groups to plan PostgreSQL connections.");
    for (const [name, group] of Object.entries(serialGroups)) {
      if (group.resource !== "cluster") continue;
      const planned = serialClusterDemand[name];
      if (typeof planned !== "number") throw new Error(`Full gate has no PostgreSQL budget for serial group ${name}.`);
      const { url } = validateVerificationDatabaseUrl(process.env, serialGroupAdminVariable(name), serialGroupHost(name), "postgres");
      checks.push({ url, planned, breakdown: `unit=${planned}` });
    }
    const { admin: cloneAdmin } = validateUnitCloneDatabases(process.env);
    checks.push({ url: cloneAdmin, planned: cloneDemand, breakdown: `unit-clones=${cloneDemand}` });
    // Recovery fixtures use the driver default. Keep the separate reserves for
    // source clients and backup helpers, and target clients and restore tools.
    const recoverySourceDemand = fixturePoolMax + MIGRATION_POOL_MAX + 7;
    const recoveryTargetDemand = 2 * fixturePoolMax + MIGRATION_POOL_MAX + 9;
    checks.push(
      { url: recovery.sourceAdmin, planned: recoverySourceDemand, breakdown: `recovery=${recoverySourceDemand}` },
      { url: recovery.targetAdmin, planned: recoveryTargetDemand, breakdown: `recovery=${recoveryTargetDemand}` },
    );
  }
  for (const { url, planned, breakdown } of checks) await checkConnectionBudget(url, planned, breakdown);
  return urls;
}

const adaptive = new AdaptiveGate("full");
try {
  if (!selected || selected.includes(laneIds.e2e)) await assertGateBackupSpace(backupDownloadDirectory(process.env));
  const override = process.env.GATE_F19_MODE;
  if (override !== undefined && (selected?.length !== 1 || selected[0] !== testSteps.f19.lane)) {
    throw new Error(`GATE_F19_MODE is for standalone measurement with GATE_LANES=${testSteps.f19.lane}.`);
  }
  const executesF19 = performanceLane.runs && (!selected || selected.includes(testSteps.f19.lane));
  if (override !== undefined && override !== "serial" && override !== "concurrent") throw new Error("GATE_F19_MODE must be serial or concurrent.");
  const concurrency = adaptive.concurrency(undefined, executesF19 ? override : undefined);
  record.concurrency = concurrency;
  console.log(
    `[gate concurrency] CPUs=${concurrency.availableCpus} lanes=${concurrency.laneMode} ` +
    `playwright=${concurrency.playwright.global}/${concurrency.playwright.chromium} ` +
    `serial-unit-groups=${concurrency.serialUnitGroups} db-isolated-workers=${concurrency.dbIsolatedWorkers} ` +
    `overlap-unit-work=${concurrency.overlapUnitWork} overlap-db-with-serial=${concurrency.overlapDbWithSerial} ` +
    `f19=${concurrency.f19.mode}. ${concurrency.reason} F-19: ${concurrency.f19.reason}.`,
  );
  const runsUnitLane = !selected || selected.includes(laneIds.unit);
  const powershellTests = runsUnitLane ? checkPowershellDeployTests() : null;
  record.hostOnlySkips = powershellTests ? powershellHostOnlySkipRecords(powershellTests) : [];
  const powershellSkipLine = powershellTests ? formatPowershellSkipLine(powershellTests) : null;
  if (powershellSkipLine && process.env.SCOPESIGMA_PWSH_SKIP_REPORTED !== "1") console.log(powershellSkipLine);
  let databaseUrls: Awaited<ReturnType<typeof checkGateConnections>> | undefined;
  const preflight = await adaptive.run("fail-fast", "PostgreSQL capacity check", "database", async limits => {
    try {
      databaseUrls = await checkGateConnections({ ...limits, laneMode: concurrency.laneMode }, executesF19);
      return { code: 0 };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const output = `${message} code: ${(error as { code?: string } | undefined)?.code ?? ""}`;
      if (!classifyResourceFailure({ code: 1, output })) throw error;
      console.error(output);
      return { code: 1, output };
    }
  });
  if (preflight.code) process.exitCode = exitCode = preflight.resource ? resourceExitCode : 1;
  else await verifyLanes(concurrency, executesF19, databaseUrls);
} finally {
  const resources = adaptive.evidence();
  const evidenceFailure = record.commands.some(row => (row.steps ?? [row]).some(step => step.status === "FAIL" && step.error));
  if (evidenceFailure) Object.assign(resources, { resource: undefined, retryWhole: false, testFailure: true });
  if (resources.resource && exitCode) process.exitCode = exitCode = resourceExitCode;
  if (record.concurrency) record.concurrency = {
    ...record.concurrency,
    playwright: adaptive.concurrency().playwright,
    serialUnitGroups: resources.workers.serial,
    dbIsolatedWorkers: resources.workers.database,
  };
  Object.assign(record, { resources });
  record.generatedAt = now();
  await mkdir(directory, { recursive: true });
  if (selected) await writeFile(`${directory}/shard.json`, JSON.stringify({ schema: "scopesigma-gate-shard/1", sourceTree: process.env.SOURCE_TREE, lanes: selected, otherShardLanes: gateLanes.filter(lane => !selected.includes(lane)), exitCode, record }, null, 2) + "\n");
  await writeFile(`${directory}/verification-run.json`, JSON.stringify(record, null, 2) + "\n");
}

async function verifyLanes(concurrency: GateConcurrency, executesF19: boolean, databaseUrls: Awaited<ReturnType<typeof checkGateConnections>> | undefined) {
  const powershellSkipLine = record.hostOnlySkips?.length;
  const { files: f19Files } = loadPerformanceLaneConfig();
  const f19Execution = executesF19 ? concurrency.f19 : undefined;
  const recoveryReport = `${directory}/lanes/recovery-vitest.json`;
  const f19Report = executesF19 ? `${directory}/lanes/f19-vitest.json` : undefined;
  record.commands = createGateRun({ sourceRevision: record.sourceRevision, sourceDirty: record.sourceDirty, f19Files, unitExcludes, performanceLane, f19Execution, f19Report, now }).commands;
  const f19Step = record.commands.find(row => row.command === testCommand)!.steps!.find(step => step.name === testSteps.f19.name)!;
  await mkdir(`${directory}/lanes`, { recursive: true });
  for (const lane of gateLanes) await writeFile(`${directory}/lanes/${lane}.log`, "");

  const environment = {
    ...fullGateEnvironment(childEnvironment()), ...databaseUrls,
    ...(powershellSkipLine ? { SCOPESIGMA_PWSH_SKIP_REPORTED: "1" } : {}),
  };
  const browserResultFile = `${directory}/lanes/browser-result.json`;
  const browserProjectsFile = `${directory}/lanes/browser-projects.json`;
  const browserEnvironment = e2eGateEnvironment(environment, randomUUID().replaceAll("-", ""));
  const logLine = (lane: GateLane, line: string) => {
    appendFileSync(`${directory}/lanes/${lane}.log`, line + "\n");
    console.log(`[${lane}] ${line}`);
  };
  const run = (lane: GateLane, argv: readonly string[], limits: GateConcurrency, playwrightOutput?: string) => {
    return new Promise<{ code: number; output: string; signal: string | null }>((resolve, reject) => {
      const relevant = resourceLog();
      const log = (line: string) => logLine(lane, line);
      log(`$ ${argv.join(" ")}`);
      const env: NodeJS.ProcessEnv = lane === laneIds.e2e ? {
        ...browserEnvironment,
        ...(argv.join(" ") === browserCommands.test ? { GATE_BROWSER_PROJECTS_FILE: browserProjectsFile, GATE_BROWSER_RESULT: browserResultFile } : {}),
        ...(playwrightOutput ? { GATE_PLAYWRIGHT_OUTPUT_DIR: playwrightOutput } : {}),
      } : {
        ...environment, SCOPESIGMA_CHECK_UNIT_TIMINGS: "1", SCOPESIGMA_UNIT_TIMING_REPORT: `${directory}/lanes/unit-timings.json`,
      };
      env.GATE_WORKER_PLAN = JSON.stringify(limits);
      const child = spawn(argv[0]!, argv.slice(1), { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      let outputError: unknown;
      for (const stream of [child.stdout, child.stderr]) {
        if (stream) createInterface({ input: stream }).on("line", line => {
          try { log(line); relevant.add(line); } catch (error) { outputError = error; }
        });
      }
      child.once("error", error => {
        try { log(`Spawn error: ${error.message}`); } catch { /* Preserve the spawn failure if its log also fails. */ }
        reject(error);
      });
      // close, rather than exit: both output pipes must be drained before finishing a row.
      child.once("close", (code, signal) => {
        try {
          if (outputError) throw outputError;
          if (signal || code !== 0) {
            const program = argv[0] === process.execPath ? argv[1] ?? argv[0] : argv[0];
            const reason = signal ? `terminated by ${signal}` : code === null ? "ended without an exit code" : `exited with code ${code}`;
            log(`${program} ${reason}.`);
          }
          resolve({ code: code ?? 1, signal, output: relevant.output() });
        } catch (error) {
          reject(error);
        }
      });
    });
  };
  const exportDirectory = process.env.GATE_EXPORT_DIRECTORY;
  process.exitCode = exitCode = await runGateLanes(record, { now, run: async (lane, argv) => {
    if (lane === laneIds.e2e && argv.join(" ") === browserCommands.test) {
      const code = (await adaptive.run(lane, argv.join(" "), "browser", async limits => {
        await writeFile(browserProjectsFile, "");
        await writeFile(browserResultFile, "");
        let result: Awaited<ReturnType<typeof run>>;
        if (exportDirectory) {
          let observed: typeof result | undefined;
          // Each test attempt may still contribute failure artifacts to the evidence.
          await runWithPlaywrightArtifacts(exportDirectory, async output => {
            observed = await run(lane, argv, limits, output);
            return observed.code;
          });
          result = observed!;
        } else result = await run(lane, argv, limits);
        if (!result.code) return result;
        try {
          return { ...result, assertionFailed: browserTestFailure(JSON.parse(await readFile(browserResultFile, "utf8"))) };
        } catch { return result; }
      })).code;
      if (code === 0) {
        const row = record.commands.find(row => row.command === browserCommands.test)!;
        row.browserProjects = z.array(z.string()).parse(JSON.parse(await readFile(browserProjectsFile, "utf8")));
      }
      return code;
    }
    if (argv.join(" ") === recoveryCommand) {
      const recoveryArgv = [...argv, "--reporter=default", "--reporter=json", `--outputFile=${recoveryReport}`];
      return (await adaptive.run(lane, recoveryArgv.join(" "), undefined, async limits => {
        await writeFile(recoveryReport, "");
        return run(lane, recoveryArgv, limits);
      }, { report: recoveryReport })).code;
    }
    if (lane !== f19Step.lane || !f19Report || !f19Execution) {
      const kind = argv[0] === "pnpm" && argv[1] === "test" ? "serial" : undefined;
      return (await adaptive.run(lane, argv.join(" "), kind, limits => run(lane, argv, limits))).code;
    }
    const code = (await adaptive.run(lane, argv.join(" "), f19Execution.mode === "concurrent" ? "database" : undefined,
      async limits => {
        await writeFile(f19Report, "");
        return run(lane, argv, limits);
      }, { report: f19Report })).code;
    try {
      const { files, problem } = performanceCoverage(JSON.parse(await readFile(f19Report, "utf8")), f19Files, process.cwd());
      f19Step.performance = { ...f19Execution, files };
      if (code === 0 && problem) throw new Error(problem);
    } catch (error) {
      if (code === 0) throw error;
      logLine(lane, "Vitest report unavailable: " + (error instanceof Error ? error.message : String(error)));
    }
    try {
      await run(lane, [
        process.execPath, "scripts/dev/check-test-budget.mjs", "--timings", f19Report,
        "config/gate/test-budget-timings.json", `${directory}/lanes/f19-timings.json`,
      ], concurrency);
    } catch (error) {
      logLine(lane, `F-19 timing advisory: ${error instanceof Error ? error.message : String(error)}`);
    }
    return code;
  } }, selected);
}
