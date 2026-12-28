import { z } from "zod";

const workerCount = z.number().int().positive();
export const f19ConcurrencySchema = z.object({
  mode: z.enum(["serial", "concurrent"]),
  cpus: workerCount,
  threshold: workerCount,
  reason: z.string(),
});

export const gateConcurrencySchema = z.object({
  availableCpus: workerCount,
  playwright: z.object({ global: workerCount, chromium: workerCount }),
  serialUnitGroups: workerCount,
  dbIsolatedWorkers: workerCount,
  overlapUnitWork: z.boolean(),
  overlapDbWithSerial: z.boolean(),
  laneMode: z.enum(["sequential", "concurrent"]),
  f19: f19ConcurrencySchema,
  reason: z.string(),
});

export type GateConcurrency = z.infer<typeof gateConcurrencySchema>;

interface ConcurrencyOverrides {
  playwrightWorkers?: string;
  unitCpus?: string;
  f19Mode?: string;
  prioritizeBrowserWorkflows?: boolean;
}

const concurrentMinCpus = 8;
const f19BrowserOverlapMinCpus = 9;

export function canOverlapF19WithBrowser(concurrency: GateConcurrency): boolean {
  return concurrency.laneMode === "concurrent" &&
    concurrency.f19.mode === "concurrent" &&
    concurrency.availableCpus >= f19BrowserOverlapMinCpus;
}

function parseDiagnosticOverride(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const count = Number(value);
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(count)) {
    throw new Error(`${name} must be a positive safe integer.`);
  }
  return count;
}

export function parseGateWorkerOverrides({ playwrightWorkers, unitCpus }: ConcurrencyOverrides) {
  return {
    playwrightWorkers: parseDiagnosticOverride("SCOPESIGMA_E2E_WORKERS", playwrightWorkers),
    unitCpus: parseDiagnosticOverride("SCOPESIGMA_UNIT_CPUS", unitCpus),
  };
}

/** Keep the change browser lane at the measured six-worker ceiling. */
export function changeBrowserWorkers(availableCpus: number, override?: string): number {
  return parseDiagnosticOverride("SCOPESIGMA_E2E_WORKERS", override)
    ?? Math.max(1, Math.min(6, Math.floor(availableCpus * 0.75)));
}

/**
 * The caller supplies cgroup-aware os.availableParallelism().
 *
 * On 1–4 CPUs, separate unit/recovery from browser/build so import and browser
 * server work no longer compete. Retain the browser budget within its own lane.
 * On 5–8 CPUs, keep the lanes concurrent, reserve three CPUs outside the browser
 * cap, and run at most two DB forks at once. On 5–6 CPUs, leave more headroom
 * for subprocesses by running one serial unit group while the browser lane is
 * active. On 6 CPUs, two DB clone workers can share the three-CPU reserve with
 * that one serial slot when it runs a dedicated cluster. The pure phase still
 * runs alone. At 7–8 CPUs two serial groups fit the reserve.
 * From 9 CPUs up, keep the 75% browser allotment and three unit slots, and
 * let reviewed serial groups use spare slots during the parallel unit phase.
 * The two dedicated recovery clusters let recovery run alongside unit on this tier.
 * The 10-CPU gate keeps seven browser workers because #325 measured a net
 * slowdown with eight competing against the unit lane.
 *
 * The Chromium cap normally reserves one slot for isolated projects. With seven
 * or more workers in the gate config, enqueue those projects before the bulk of
 * Chromium so it can use all slots once isolated work has been dispatched.
 * F-19 can run its own isolated forks from 8 CPUs up.
 * Diagnostic overrides affect their respective browser, unit or F-19 setting.
 */
export function gateConcurrency(availableCpus: number, overrides: ConcurrencyOverrides = {}): GateConcurrency {
  if (!Number.isSafeInteger(availableCpus) || availableCpus < 1) {
    throw new Error("Available CPU count must be a positive safe integer.");
  }
  const { f19Mode, prioritizeBrowserWorkflows } = overrides;
  const { playwrightWorkers: browserOverride, unitCpus: serialCpuOverride } = parseGateWorkerOverrides(overrides);
  if (f19Mode !== undefined && f19Mode !== "serial" && f19Mode !== "concurrent") {
    throw new Error("GATE_F19_MODE must be serial or concurrent.");
  }

  const sequential = availableCpus <= 4;
  const constrained = availableCpus <= 8;
  const browserBudget = constrained && !sequential ? availableCpus - 3 : Math.max(1, Math.floor(availableCpus * 0.75));
  const global = browserOverride ?? browserBudget;
  const prioritizedBrowserWorkflows = prioritizeBrowserWorkflows && global >= 7;
  const chromium = prioritizedBrowserWorkflows ? global : Math.max(1, global - 1);
  const dbIsolatedWorkers = Math.max(1, Math.min(constrained ? 2 : 3, Math.floor(availableCpus / 2)));
  const serialUnitGroups = serialCpuOverride === undefined
    ? (!sequential && availableCpus <= 6 ? 1 : dbIsolatedWorkers)
    : Math.max(1, Math.floor(serialCpuOverride / 2));
  const f19Concurrent = availableCpus >= concurrentMinCpus;
  const f19Reason = f19Mode === undefined
    ? `${availableCpus} available CPUs ${f19Concurrent ? "meet" : "are below"} threshold ${concurrentMinCpus}`
    : `measurement override GATE_F19_MODE=${f19Mode}`;
  const automaticReason = sequential
    ? "Separate unit/recovery and browser/build on 1–4 CPUs to avoid contention."
    : constrained
      ? "Reserve three CPUs outside the browser cap and limit unit workers while lanes overlap on 5–8 CPUs."
      : "Use three unit workers and a CPU-based browser allotment on 9 or more CPUs.";
  const reason = [
    automaticReason,
    ...(prioritizedBrowserWorkflows ? ["Queue long and isolated browser work before the main Chromium project."] : []),
    ...(browserOverride === undefined ? [] : ["SCOPESIGMA_E2E_WORKERS sets the browser cap."]),
    ...(serialCpuOverride === undefined ? [] : ["SCOPESIGMA_UNIT_CPUS sets the serial unit group budget."]),
  ].join(" ");

  return {
    availableCpus,
    playwright: { global, chromium },
    serialUnitGroups,
    dbIsolatedWorkers,
    overlapUnitWork: !constrained && serialUnitGroups > 1,
    overlapDbWithSerial: availableCpus === 6 && serialUnitGroups === 1,
    laneMode: sequential ? "sequential" : "concurrent",
    f19: {
      mode: f19Mode ?? (f19Concurrent ? "concurrent" : "serial"),
      cpus: availableCpus,
      threshold: concurrentMinCpus,
      reason: f19Reason,
    },
    reason,
  };
}
