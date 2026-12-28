import { appendFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  classifyResourceFailure, databaseResource, hasAssertionFailure, maxDownscales, oomKillDelta, probeResources, pureUnitWorkers,
  runResourceAttempts, sizeWorkers, workerKinds, workerOverlap,
  type ResourceAttempt, type ResourceOutcome, type WorkerKind,
} from "../../scripts/dev/gate-resources.mjs";
import { validateProfile } from "../../scripts/dev/gate-profile.mjs";
import { gateConcurrencySchema, parseGateWorkerOverrides, type GateConcurrency } from "./gate-concurrency";

export function plannedGateConcurrency(environment = process.env): GateConcurrency | undefined {
  const plan = environment.GATE_WORKER_PLAN;
  return plan === undefined ? undefined : gateConcurrencySchema.parse(JSON.parse(plan));
}

export class AdaptiveGate {
  readonly sample = probeResources();
  readonly measuring = process.env.GATE_MEASURE_WORKERS === "1";
  readonly lowest = this.measuring || process.env.GATE_LOWEST_WORKERS === "1";
  readonly profile = validateProfile(JSON.parse(process.env.GATE_PROFILE_JSON ?? '{"schema":1}'));
  readonly attempts: ResourceAttempt[] = [];
  readonly sizing: ReturnType<typeof sizeWorkers>;
  readonly initial: ReturnType<typeof sizeWorkers>["workers"];
  readonly workers: ReturnType<typeof sizeWorkers>["workers"];
  private retries = 0;
  private active = 0;
  private starts = 0;
  private readonly retryLimit = Number(process.env.GATE_RETRY_LIMIT ?? maxDownscales);
  private readonly terminal: { code: number; resource?: string; retryWhole?: boolean; kind?: WorkerKind }[] = [];

  constructor(readonly tier: "change" | "full") {
    if (!Number.isInteger(this.retryLimit) || this.retryLimit < 0 || this.retryLimit > maxDownscales) {
      throw new Error("Invalid gate resource retry limit.");
    }
    this.sizing = sizeWorkers(this.sample, this.profile, this.workerOverrides(), this.lowest, tier === "change");
    this.initial = { ...this.sizing.workers };
    this.workers = { ...this.initial };
    const remaining = process.env.GATE_WORKER_CEILINGS;
    if (remaining) {
      const ceilings = validateProfile({ schema: 1, caps: JSON.parse(remaining) }).caps!;
      for (const kind of workerKinds) this.workers[kind] = this.initial[kind] = Math.min(this.initial[kind], ceilings[kind] ?? Infinity);
    }
    const { cpus, limitBytes } = this.sample;
    console.log(`[gate resources] CPUs=${cpus} memory=${Math.floor(limitBytes / 1024 ** 2)} MiB workers=${JSON.stringify(this.workers)}`);
    if (this.profile.suggestion) {
      console.log(`[gate resources] previous successful downscale (review before applying): ${JSON.stringify(this.profile.suggestion)}`);
    }
    this.journal("initial", this.initial);
  }

  private workerOverrides() {
    const explicit = parseGateWorkerOverrides({ playwrightWorkers: process.env.SCOPESIGMA_E2E_WORKERS, unitCpus: process.env.SCOPESIGMA_UNIT_CPUS });
    return { browser: explicit.playwrightWorkers, serial: explicit.unitCpus === undefined ? undefined : Math.max(1, Math.floor(explicit.unitCpus / 2)) };
  }

  concurrency(workers = this.workers, f19Override?: "serial" | "concurrent"): GateConcurrency {
    const { cpus } = this.sample;
    const { workerMiB, headroom } = this.sizing;
    const { overlap, overlapRecovery, overlapDbWithSerial } = workerOverlap(workers, cpus, headroom, workerMiB, this.lowest);
    const f19Concurrent = !this.lowest && cpus >= 8 && headroom >= 6144;
    const browser = workers.browser;
    return {
      availableCpus: cpus,
      playwright: { global: browser, chromium: this.tier === "change" || browser >= 7 ? browser : Math.max(1, browser - 1) },
      serialUnitGroups: workers.serial, dbIsolatedWorkers: workers.database,
      overlapUnitWork: overlapRecovery, overlapDbWithSerial,
      laneMode: overlap ? "concurrent" : "sequential",
      f19: { cpus, threshold: 8, mode: f19Override ?? (f19Concurrent ? "concurrent" : "serial"),
        reason: f19Override ? "measurement override" : "CPU and memory budget" },
      reason: `CPU and cgroup memory budget with ${this.sizing.reserveMiB} MiB reserved`,
    };
  }

  journal(event: string, data: unknown) {
    const destination = process.env.GATE_EXPORT_DIRECTORY;
    if (destination) appendFileSync(join(destination, "resource-attempts.jsonl"), JSON.stringify({ event, data }) + "\n");
  }

  async run<T extends ResourceOutcome>(
    lane: string, command: string, fallback: WorkerKind | undefined,
    execute: (limits: GateConcurrency) => Promise<T>,
    vitest?: { report: string; grouped?: boolean },
  ) {
    // A retry reads only fresh command evidence. Build and completed independent
    // commands stay in this container, including the browser's standalone build.
    const result = await runResourceAttempts({ ...this.workers }, async workers => {
      const concurrent = this.active > 0;
      this.active++;
      const started = ++this.starts;
      const before = probeResources();
      this.journal("start", { lane, command, workers, pureWorkers: pureUnitWorkers(workers.serial), kind: fallback, ...before });
      try {
        const result = await execute(this.concurrency(workers));
        const kills = oomKillDelta(before, probeResources());
        const overlapped = concurrent || this.starts !== started;
        const direct = classifyResourceFailure(result);
        const parentKilled = result.signal === "SIGKILL" || result.code === 137;
        // A direct Vitest run can exit 1 after the kernel killed only a fork.
        // Require the worker diagnostic alongside a new kill in this command's window.
        const directVitest = vitest && !vitest.grouped;
        const workerOom = Boolean(directVitest && kills > 0 && result.output?.includes(vitestWorkerExit));
        const trackKills = parentKilled || workerOom || (!directVitest && fallback !== undefined);
        const oomKills = trackKills ? kills : 0;
        let assertionFailed = result.assertionFailed;
        if (vitest && result.code && !result.cancelled && !assertionFailed) {
          try {
            assertionFailed = vitestTestFailure(JSON.parse(await readFile(vitest.report, "utf8")),
              workerOom || direct === "cgroup OOM kill");
          } catch { /* A killed command may not finish its report. */ }
        }
        const sharedKill = !direct && oomKills > 0 && overlapped;
        const reportedKind = result.output?.match(/\[gate worker resource\] (serial|database)\b/)?.[1] as WorkerKind | undefined;
        const kind = sharedKill || (parentKilled && fallback === "serial") ? undefined : reportedKind
          ?? (result.output && databaseResource.test(result.output) && fallback === "serial" ? "database" : fallback);
        // A shared OOM count cannot identify a failed subprocess when lanes overlap.
        // Static/build/recovery failures also lack a worker count to reduce in place.
        const retryWhole = !kind || parentKilled;
        return { ...result, lane, command, kind, oomKills, retryWhole, assertionFailed };
      } catch (error) {
        this.terminal.push({ code: 1 });
        this.journal("finish", { lane, command, workers, code: 1 });
        throw error;
      } finally { this.active--; }
    }, {
      attempts: this.attempts,
      claimRetry: () => {
        if (this.retries >= this.retryLimit || this.terminal.some(row => row.code && !row.resource)) return false;
        this.retries++;
        this.journal("retry", lane);
        return true;
      },
      record: attempt => {
        this.journal("finish", attempt);
        if (attempt.resource) console.log(`RUNNER_ERROR: resource (${lane}: ${attempt.resource})`);
      },
    });
    // The successful retry may no longer emit the marker that identified the
    // failing kind. Record every count it actually used.
    for (const kind of workerKinds) this.workers[kind] = Math.min(this.workers[kind], result.workers[kind]);
    if (!result.cancelled) this.terminal.push(result);
    else if (result.assertionFailed || hasAssertionFailure(result.output ?? "")) this.terminal.push({ code: 1 });
    return result;
  }

  evidence() {
    const failures = this.terminal.filter(row => row.code !== 0);
    const resource = failures.length && failures.every(row => row.resource) ? failures[0]!.resource : undefined;
    return {
      limits: { cpus: this.sample.cpus, memoryBytes: this.sample.limitBytes,
        reserveMiB: this.sizing.reserveMiB, workerMiB: this.sizing.workerMiB },
      initial: this.initial, workers: this.workers, pureWorkers: pureUnitWorkers(this.workers.serial),
      retries: this.retries, attempts: this.attempts,
      measuring: this.measuring, resource,
      retryKinds: failures.every(row => row.kind) ? [...new Set(failures.map(row => row.kind))] : undefined,
      retryWhole: Boolean(resource && failures.some(row => row.retryWhole)),
      testFailure: failures.some(row => !row.resource),
    };
  }
}

/** Keep only the relevant lines, including a late assertion after a resource signal. */
export function resourceLog() {
  const lines = new Map<string, string>();
  return {
    add(line: string) {
      const destination = process.env.GATE_EXPORT_DIRECTORY;
      if (destination && !lines.has("assertion") && hasAssertionFailure(line)) {
        appendFileSync(join(destination, "resource-attempts.jsonl"), JSON.stringify({ event: "assertion" }) + "\n");
      }
      for (const [kind, pattern] of [
        ["assertion", hasAssertionFailure],
        ["database", (value: string) => databaseResource.test(value)],
        ["vitestWorkerExit", (value: string) => value.includes(vitestWorkerExit)],
        ["crash", (value: string) => /Target crashed|SIGKILL|exit(?:ed with)? code 137|\[gate worker resource\]/i.test(value)],
      ] as const) if (pattern(line) && !lines.has(kind)) lines.set(kind, line);
      if (line.includes("[gate worker resource]")) lines.set("worker", line);
    },
    output: () => [...lines.values()].join("\n"),
  };
}

function failedCase(errors: string[] | undefined) {
  return !errors?.length || errors.some(output => !classifyResourceFailure({ code: 1, output }));
}

export const vitestWorkerExit = "Worker exited unexpectedly";
const vitestPoolWorkerError = /^\[vitest-pool\]: Worker \S+ emitted error\.$/;

export function vitestTestFailure(report: {
  testResults?: { status?: string; message?: string; assertionResults?: { status: string; failureMessages?: string[] }[] }[];
}, workerOom = false) {
  return report.testResults?.some(suite => {
    const failedTests = suite.assertionResults?.filter(test => test.status === "failed") ?? [];
    if (failedTests.some(test => failedCase(test.failureMessages))) return true;
    if (suite.status !== "failed") return false;
    if (!suite.message) return failedTests.length === 0;
    if (workerOom && (suite.message === vitestWorkerExit || vitestPoolWorkerError.test(suite.message))) return false;
    return failedCase([suite.message]);
  }) ?? false;
}

interface BrowserResultSuite {
  suites?: BrowserResultSuite[];
  specs?: { tests: { status: string; results: { status: string; errors?: { message?: string }[] }[] }[] }[];
}

export function browserTestFailure({ suites, specs }: BrowserResultSuite): boolean {
  return Boolean(specs?.some(spec => spec.tests.some(test => test.status === "unexpected" &&
    test.results.some(result => ["failed", "timedOut"].includes(result.status) &&
      failedCase(result.errors?.map(error => error.message ?? "")))))) ||
    (suites?.some(browserTestFailure) ?? false);
}
