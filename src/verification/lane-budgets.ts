import { createHash } from "node:crypto";
import Decimal from "decimal.js";
import { z } from "zod";
import type { ChangeGatePlan } from "./change-selection";
import type { ChangeLane } from "./gate-lanes";
import { unitTestGroup, type UnitTestGroups } from "./unit-test-groups";

const nonNegativeNumber = z.number().finite().nonnegative();
const positiveNumber = z.number().finite().positive();

const fileCount = z.number().int().nonnegative();
const selectionFingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/);
const selectionSchema = z.object({
  fingerprint: selectionFingerprintSchema,
  files: fileCount,
}).strict();
const laneSelectionsSchema = z.object({
  static: selectionSchema,
  unit: selectionSchema.extend({ groups: z.array(z.string()) }),
  build: selectionSchema,
  browser: selectionSchema,
}).strict();

const workerProfile = z.strictObject({
  browser: z.number().int().positive(), serial: z.number().int().positive(), database: z.number().int().positive(),
  pure: z.number().int().positive(),
  retried: z.boolean().optional(),
  schedule: z.enum(["sequential", "concurrent"]), unitSchedule: z.enum(["phased", "overlap"]),
});
export type LaneWorkers = z.infer<typeof workerProfile>;

const recordedLaneSchema = z.strictObject({
  seconds: nonNegativeNumber,
  budgetSeconds: positiveNumber,
});
const recordedSelectionSchema = z.strictObject({
  scenario: z.string().min(1),
  path: z.string().min(1),
  lanes: z.strictObject({
    static: recordedLaneSchema,
    unit: recordedLaneSchema,
    build: recordedLaneSchema,
    browser: recordedLaneSchema,
  }),
  total: nonNegativeNumber,
  selection: laneSelectionsSchema,
  workers: workerProfile.extend({ retried: z.literal(false).optional() }),
  unitCases: fileCount.optional(),
  browserTests: fileCount.optional(),
  recordedAt: z.string().min(1).optional(),
  head: z.string().min(1).optional(),
});

type LaneSelections = z.infer<typeof laneSelectionsSchema>;

function fingerprint(files: readonly string[], details: unknown = null) {
  const sorted = [...new Set(files)].sort();
  return {
    fingerprint: createHash("sha256").update(JSON.stringify([sorted, details])).digest("hex"),
    files: sorted.length,
  };
}

function workerKey(profile: LaneWorkers) {
  return [
    profile.browser, profile.serial, profile.database, profile.schedule, profile.unitSchedule, profile.retried ?? false,
    profile.pure,
  ];
}

// A lane can take a different amount of time when the rest of the run selects different work.
export function laneReferenceFingerprint(selection: LaneSelections, workers: LaneWorkers): string {
  const { static: staticLane, unit, build, browser } = selection;
  return fingerprint([], [
    [staticLane.fingerprint, unit.fingerprint, build.fingerprint, browser.fingerprint],
    workerKey(workers),
  ]).fingerprint;
}

export function laneSelections(
  plan: ChangeGatePlan, inventory: ReadonlySet<string>, groups: UnitTestGroups,
  performanceFiles: readonly string[], smokeSpecs: readonly string[], changedTests: readonly string[],
): LaneSelections {
  const excluded = new Set([...plan.unit.coreExcludes, ...performanceFiles]);
  const selectedGroups = [...plan.unit.groups].sort();
  const unit = [...inventory].filter(file => {
    if (!/^src\/.*\.test\.ts$/.test(file) || excluded.has(file)) return false;
    const project = unitTestGroup(file, groups);
    return !project.startsWith("serial-") || selectedGroups.includes(project.slice("serial-".length));
  });
  if (plan.unit.recovery) {
    unit.push(...[...inventory].filter(file => /^tests\/recovery\/.*\.test\.ts$/.test(file)),
      "src/verification/database-recovery.test.ts");
  }
  if (plan.unit.performance) unit.push(...performanceFiles);

  const browser = new Map(smokeSpecs.map(file => [file, "@smoke"]));
  for (const file of plan.browser.specs) browser.set(file, browser.has(file) ? "@smoke + @core" : "@core");
  for (const file of plan.browser.wholeSpecs) browser.set(file, "whole");
  return {
    static: fingerprint(changedTests),
    unit: {
      ...fingerprint(unit, [selectedGroups, plan.unit.recovery, plan.unit.performance]),
      groups: selectedGroups,
    },
    build: fingerprint([]),
    browser: fingerprint([...browser].map(([file, mode]) => `${file}:${mode}`), [...plan.browser.isolated].sort()),
  };
}

type BudgetAction = "required" | "database or migration exception";
const referenceHostRole = "mac-gate-host";

function plainProductReference(references: LaneBudgetsConfig["recorded"][string] | undefined) {
  if (!references) return;
  // The baseline supplies file counts and groups across worker profiles. Use the
  // first fingerprint in lexical order so JSON entry order has no effect.
  const key = Object.keys(references).sort().find(key => references[key]?.scenario === "plain-product");
  return key === undefined ? undefined : references[key];
}

export function laneBudgetAction(
  paths: readonly string[], plan: ChangeGatePlan, config: LaneBudgetsConfig,
): BudgetAction | undefined {
  const databaseOrMigration = paths.some(path => /^(?:src\/db|drizzle)\//.test(path));
  const baselineGroups = plainProductReference(config.recorded[referenceHostRole])?.selection.unit.groups ?? [];
  const extraIntegrity = plan.unit.groups.some(group => group.startsWith("integrity-") && !baselineGroups.includes(group));
  if (databaseOrMigration && (plan.unit.recovery || plan.unit.performance || extraIntegrity)) {
    return "database or migration exception";
  }
  if (databaseOrMigration || paths.some(path => /^(?:src\/(?!verification\/)|public\/|docs\/templates\/)/.test(path))) return "required";
}

export const laneBudgetsSchema = z.object({
  schema: z.literal(2),
  tier: z.literal("change"),
  totalBudgetSeconds: positiveNumber,
  growthWarning: z.object({
    ratio: z.number().finite().gt(1),
    minExtraSeconds: nonNegativeNumber,
  }).strict(),
  recorded: z.record(z.string().min(1), z.record(selectionFingerprintSchema, recordedSelectionSchema)),
}).strict();

export type LaneBudgetsConfig = z.infer<typeof laneBudgetsSchema>;

export function parseLaneBudgets(input: unknown): LaneBudgetsConfig {
  return laneBudgetsSchema.parse(input);
}

export interface LaneBudgetMetrics {
  budgetSeconds: number | null;
  recordedSeconds: number | null;
  overBudget: number;
  growthWarning: boolean;
  comparisonSkipped?: string;
  fingerprint?: string;
  workers?: LaneWorkers;
}

export type EnrichedLaneRow<T extends { lane: ChangeLane; seconds: number }> = T & LaneBudgetMetrics;

export interface TotalBudgetSummary extends LaneBudgetMetrics {
  seconds: number;
  action?: BudgetAction;
}

export interface LaneBudgetEvaluation<T extends { lane: ChangeLane; seconds: number }> {
  hostRole: string;
  hostKnown: boolean;
  lanes: EnrichedLaneRow<T>[];
  total: TotalBudgetSummary;
  warnings: string[];
}

function computeMetrics(
  seconds: number,
  budgetSeconds: number | null,
  recordedSeconds: number | null,
  growth: LaneBudgetsConfig["growthWarning"],
): LaneBudgetMetrics {
  const actual = new Decimal(seconds);
  const overBudget = budgetSeconds !== null && actual.gt(budgetSeconds)
    ? actual.minus(budgetSeconds).toDecimalPlaces(3).toNumber()
    : 0;
  const growthWarning = recordedSeconds !== null
    && recordedSeconds > 0
    && actual.gt(new Decimal(recordedSeconds).times(growth.ratio))
    && actual.minus(recordedSeconds).gt(growth.minExtraSeconds);
  return { budgetSeconds, recordedSeconds, overBudget, growthWarning };
}

function formatSeconds(value: number): string {
  return Number.isInteger(value) ? String(value) : String(new Decimal(value).toDecimalPlaces(1).toNumber());
}

function formatWarningLine(label: string, seconds: number, metrics: LaneBudgetMetrics): string | null {
  if (!metrics.growthWarning && metrics.overBudget <= 0) return null;
  const parts: string[] = [];
  if (metrics.growthWarning && metrics.recordedSeconds !== null && metrics.recordedSeconds > 0) {
    const percent = Math.round(((seconds - metrics.recordedSeconds) / metrics.recordedSeconds) * 100);
    parts.push(`${percent} % over the recorded ${formatSeconds(metrics.recordedSeconds)} s`);
  }
  if (metrics.overBudget > 0 && metrics.budgetSeconds !== null) {
    parts.push(`${formatSeconds(metrics.overBudget)} s over the ${formatSeconds(metrics.budgetSeconds)} s budget`);
  }
  return `${label}: ${formatSeconds(seconds)} s, ${parts.join(", ")}`;
}

export function evaluateLaneBudgets<T extends { lane: ChangeLane; seconds: number }>(
  lanes: readonly T[],
  hostRole: string,
  config: LaneBudgetsConfig,
  options: { totalSeconds: number; selection: LaneSelections; workers: LaneWorkers; action?: BudgetAction; skipReference?: string },
): LaneBudgetEvaluation<T> {
  const hostRecords = Object.hasOwn(config.recorded, hostRole) ? config.recorded[hostRole] : undefined;
  const hostKnown = hostRecords !== undefined;
  const { selection, workers, totalSeconds } = options;
  const referenceFingerprint = laneReferenceFingerprint(selection, workers);
  const reference = workers.retried || options.skipReference ? undefined : hostRecords?.[referenceFingerprint];
  const plainProduct = reference ? undefined : plainProductReference(hostRecords);
  const sameSelection = !reference && Object.values(hostRecords ?? {}).some(record =>
    laneReferenceFingerprint(record.selection, workers) === referenceFingerprint);
  const comparisonSkipped = options.skipReference ?? (!hostKnown ? "host role has no reference"
    : workers.retried ? "run retried with reduced workers"
    : sameSelection ? "worker counts or scheduling differ from the reference"
    : "selection has no reference");

  const enrichedLanes: EnrichedLaneRow<T>[] = lanes.map(row => {
    const picked = selection[row.lane];
    const timing = reference?.lanes[row.lane];
    const evidence = { workers, fingerprint: fingerprint([picked.fingerprint], workerKey(workers)).fingerprint };
    const metrics = computeMetrics(row.seconds, timing?.budgetSeconds ?? null, timing?.seconds ?? null, config.growthWarning);
    if (timing) return { ...row, ...evidence, ...metrics };
    const plainLane = plainProduct?.selection[row.lane];
    const extra = plainLane ? picked.files - plainLane.files : 0;
    const detail = !sameSelection && extra !== 0
      ? `${comparisonSkipped} (${extra < 0 ? "" : "+"}${extra} files against plain product)`
      : comparisonSkipped;
    return { ...row, ...evidence, ...metrics, comparisonSkipped: detail };
  });

  const total: TotalBudgetSummary = {
    seconds: totalSeconds,
    ...computeMetrics(totalSeconds, config.totalBudgetSeconds, reference?.total ?? null, config.growthWarning),
    fingerprint: referenceFingerprint,
    workers,
  };

  const warnings: string[] = [];
  for (const row of enrichedLanes) {
    const line = formatWarningLine(`lane ${row.lane}`, row.seconds, row);
    if (line) warnings.push(line);
  }
  const totalLine = formatWarningLine("total", total.seconds, total);
  if (totalLine) warnings.push(totalLine);
  if (hostKnown && options.action && (total.overBudget > 0 || enrichedLanes.some(row => row.overBudget > 0 || row.growthWarning))) {
    total.action = options.action;
  }

  return { hostRole, hostKnown, lanes: enrichedLanes, total, warnings };
}
