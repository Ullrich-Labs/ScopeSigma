import { and, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/application/errors";
import type {
  ProgressContractType, ProgressInputCurrentWorkPackage, ProgressInputHistory, ProgressInputPlannedWorkPackage, ProgressInputScopeItem,
  ProgressResponse, ProgressValueEntry,
} from "@/contracts/progress";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import {
  baselineEstimateRevisions, baselinePhaseRevisions, baselines, baselineScopeItemRevisions, calculationModelVersions,
  estimateRevisions, estimates, phaseAllocations, phaseRevisions, phases, projects, scopeItemRevisions, scopeItems,
} from "@/db/schema";
import { readBillingPackageView } from "@/application/billing-package-queries";
import { decimal } from "@/domain/decimal";
import { progressFigures } from "@/domain/progress/figures";
import { groupBy } from "@/shared/group-by";

interface ProgressQuery {
  today: string;
  baselineId?: string;
  timeZone: string;
  /** Contract filter (ADR-115 decision 6); omitted = all work. */
  contractType?: ProgressContractType;
}

function baselineWorkPackages(tx: ScopeSigmaTransaction, projectId: string, baselineId: string) {
  return tx.select({ scopeItemId: baselineScopeItemRevisions.scopeItemId })
    .from(baselineScopeItemRevisions)
    .innerJoin(scopeItemRevisions, and(
      eq(scopeItemRevisions.projectId, baselineScopeItemRevisions.projectId),
      eq(scopeItemRevisions.id, baselineScopeItemRevisions.scopeItemRevisionId),
    ))
    .where(and(eq(baselineScopeItemRevisions.projectId, projectId), eq(baselineScopeItemRevisions.baselineId, baselineId),
      eq(scopeItemRevisions.nodeType, "WORK_PACKAGE")));
}

/**
 * Planned hours per bucket. A CAPTURED_PHASE baseline buckets by stable phase (resolved through its captured phase
 * revisions); a LEGACY_PINNED baseline keeps each allocation on its saved phase revision (ADR-045 decision 2), so two
 * pins of one phase stay separate buckets with their own dates.
 */
async function readPlanned(
  tx: ScopeSigmaTransaction, projectId: string, baselineId: string, legacy: boolean,
): Promise<{ planned: ProgressInputPlannedWorkPackage[]; baselineItems: ProgressInputScopeItem[]; pins: Set<string> }> {
  const members = await tx.select({
    scopeItemId: baselineScopeItemRevisions.scopeItemId, nodeType: scopeItemRevisions.nodeType,
    parentId: scopeItemRevisions.parentScopeItemId, sortOrder: scopeItemRevisions.sortOrder,
    code: scopeItemRevisions.outlineCode, title: scopeItemRevisions.title, contractType: scopeItemRevisions.contractType,
  }).from(baselineScopeItemRevisions)
    .innerJoin(scopeItemRevisions, and(
      eq(scopeItemRevisions.projectId, baselineScopeItemRevisions.projectId),
      eq(scopeItemRevisions.id, baselineScopeItemRevisions.scopeItemRevisionId),
    ))
    .where(and(eq(baselineScopeItemRevisions.projectId, projectId), eq(baselineScopeItemRevisions.baselineId, baselineId)));
  const rows = await tx.select({
    scopeItemId: estimateRevisions.scopeItemId,
    expectedEffortHours: estimateRevisions.expectedEffortHours,
    targets: calculationModelVersions.componentManifestJson,
    targetKey: phaseAllocations.allocationTargetKey,
    phaseId: phaseAllocations.phaseId,
    phaseRevisionId: phaseAllocations.phaseRevisionId,
    hours: phaseAllocations.resolvedHours,
  }).from(baselineEstimateRevisions)
    .innerJoin(estimateRevisions, and(eq(estimateRevisions.projectId, baselineEstimateRevisions.projectId),
      eq(estimateRevisions.id, baselineEstimateRevisions.estimateRevisionId)))
    .innerJoin(calculationModelVersions, eq(calculationModelVersions.id, estimateRevisions.modelVersionId))
    .leftJoin(phaseAllocations, and(eq(phaseAllocations.projectId, estimateRevisions.projectId),
      eq(phaseAllocations.estimateRevisionId, estimateRevisions.id)))
    .where(and(eq(baselineEstimateRevisions.projectId, projectId), eq(baselineEstimateRevisions.baselineId, baselineId)));
  const byItem = groupBy(rows, row => row.scopeItemId);
  const pins = new Set<string>();
  const planned = members.filter(item => item.nodeType === "WORK_PACKAGE").map(({ scopeItemId, contractType }) => {
    const estimate = byItem.get(scopeItemId) ?? [];
    const allocations = new Map<string, ReturnType<typeof decimal>>();
    for (const { targets, targetKey, phaseId, phaseRevisionId, hours } of estimate) {
      if (phaseId === null || phaseRevisionId === null || hours === null) continue;
      const metric = targets.allocationTargets.find(target => target.key === targetKey)?.metricCategory;
      if (!metric || metric === "COMMERCIAL_BUFFER") {
        throw new ValidationError("This baseline has phase allocation data that Progress cannot read.");
      }
      if (metric !== "EXPECTED") continue;
      const bucket = legacy ? phaseRevisionId : phaseId;
      if (legacy) pins.add(phaseRevisionId);
      allocations.set(bucket, (allocations.get(bucket) ?? decimal("0")).plus(hours));
    }
    return { scopeItemId, contractType, expectedEffortHours: estimate[0]?.expectedEffortHours ?? null,
      allocations: [...allocations].map(([phaseId, hours]) => ({ phaseId, hours: hours.toFixed() })) };
  });
  const baselineItems = members.map(({ scopeItemId, parentId, sortOrder, code, title }) => ({ scopeItemId, parentId, sortOrder, code, title }));
  return { planned, baselineItems, pins };
}

function valueHistory(entries: Map<string, string | null>): ProgressValueEntry[] {
  let previous: string | null = null;
  return [...entries.keys()].sort().flatMap(date => {
    const value = entries.get(date) ?? null;
    if (value === previous) return [];
    previous = value;
    return [{ date, value }];
  });
}

function historyDate(formatter: Intl.DateTimeFormat, instant: Date) {
  const parts = formatter.formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(value => value.type === type)!.value;
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
}

/** Current work packages, each with what it was at the baseline sequence (absent, retired, a group or a work package). */
async function readCurrent(tx: ScopeSigmaTransaction, projectId: string, snapshotSequence: number): Promise<ProgressInputCurrentWorkPackage[]> {
  const items = await tx.select({
    scopeItemId: scopeItems.id, code: scopeItemRevisions.outlineCode, title: scopeItemRevisions.title,
    lifecycleState: scopeItemRevisions.lifecycleState, actualEffortHours: scopeItemRevisions.actualEffortHours,
    completionPercent: scopeItemRevisions.completionPercent, contractType: scopeItemRevisions.contractType,
    // Remaining effort (D-222 / ADR-118): the current active estimate's expected effort.
    currentExpectedEffortHours: estimateRevisions.expectedEffortHours,
  }).from(scopeItems)
    .innerJoin(scopeItemRevisions, and(eq(scopeItemRevisions.projectId, scopeItems.projectId),
      eq(scopeItemRevisions.scopeItemId, scopeItems.id), eq(scopeItemRevisions.id, scopeItems.currentRevisionId)))
    .leftJoin(estimates, and(eq(estimates.projectId, scopeItems.projectId), eq(estimates.scopeItemId, scopeItems.id),
      eq(estimates.lifecycleState, "ACTIVE")))
    .leftJoin(estimateRevisions, and(eq(estimateRevisions.projectId, estimates.projectId), eq(estimateRevisions.id, estimates.currentRevisionId)))
    .where(and(eq(scopeItems.projectId, projectId), eq(scopeItemRevisions.nodeType, "WORK_PACKAGE")))
    .orderBy(scopeItemRevisions.outlineCode, scopeItemRevisions.title, scopeItems.id);
  if (!items.length) return [];
  const atBaseline = await tx.selectDistinctOn([scopeItemRevisions.scopeItemId], {
    scopeItemId: scopeItemRevisions.scopeItemId, nodeType: scopeItemRevisions.nodeType, lifecycleState: scopeItemRevisions.lifecycleState,
  }).from(scopeItemRevisions)
    // Project-scoped in SQL, never one bind parameter per item (PostgreSQL allows 65,535 per statement).
    .where(and(eq(scopeItemRevisions.projectId, projectId), lte(scopeItemRevisions.projectSequence, snapshotSequence)))
    .orderBy(scopeItemRevisions.scopeItemId, desc(scopeItemRevisions.projectSequence));
  const states = new Map(atBaseline.map(row => [row.scopeItemId,
    row.lifecycleState === "RETIRED" ? "RETIRED" as const : row.nodeType === "GROUP" ? "GROUP" as const : "WORK_PACKAGE" as const]));
  return items.map(item => ({ ...item, stateAtBaseline: states.get(item.scopeItemId) ?? "ABSENT" }));
}

/**
 * Value histories of every WORK_PACKAGE member of the baseline, whatever the item is now. All its revisions count, so a
 * package turned into a group keeps the hours it recorded, and the clearing revision of the conversion is a change too.
 */
async function readHistories(
  tx: ScopeSigmaTransaction, projectId: string, baselineId: string, timeZone: string,
): Promise<ProgressInputHistory[]> {
  // Send only value changes from the database. Ordinary edits carry both values forward.
  const members = baselineWorkPackages(tx, projectId, baselineId).as("progress_members");
  const revisionOrder = sql`partition by ${scopeItemRevisions.scopeItemId} order by ${scopeItemRevisions.projectSequence}`;
  const history = tx.select({
    scopeItemId: scopeItemRevisions.scopeItemId, sequence: scopeItemRevisions.projectSequence,
    createdAt: scopeItemRevisions.createdAt, actual: scopeItemRevisions.actualEffortHours,
    completion: scopeItemRevisions.completionPercent,
    previousActual: sql<string | null>`lag(${scopeItemRevisions.actualEffortHours}) over (${revisionOrder})`.as("previous_actual"),
    previousCompletion: sql<string | null>`lag(${scopeItemRevisions.completionPercent}) over (${revisionOrder})`.as("previous_completion"),
  }).from(scopeItemRevisions)
    .innerJoin(members, eq(scopeItemRevisions.scopeItemId, members.scopeItemId))
    .where(eq(scopeItemRevisions.projectId, projectId))
    .as("progress_history");

  const changes = await tx.select().from(history).where(sql`
    ${history.actual} is distinct from ${history.previousActual} or ${history.completion} is distinct from ${history.previousCompletion}
  `).orderBy(history.sequence);
  const changesByItem = groupBy(changes, row => row.scopeItemId);
  const formatter = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });

  return [...changesByItem].map(([scopeItemId, itemChanges]) => {
    const actual = new Map<string, string | null>();
    const completion = new Map<string, string | null>();
    for (const change of itemChanges) {
      const date = historyDate(formatter, change.createdAt);
      // Sequence order makes the last change on a local date win.
      if (change.actual !== change.previousActual) actual.set(date, change.actual);
      if (change.completion !== change.previousCompletion) completion.set(date, change.completion);
    }
    return { scopeItemId, actualHistory: valueHistory(actual), completionHistory: valueHistory(completion) };
  });
}

export async function readProjectProgress(database: ScopeSigmaDatabase, projectId: string, query: ProgressQuery): Promise<ProgressResponse> {
  const snapshot = await database.transaction(async tx => {
    const [project] = await tx.select({ id: projects.id, code: projects.code, name: projects.name })
      .from(projects).where(eq(projects.id, projectId));
    if (!project) throw new NotFoundError("Project was not found.");

    const baselineRows = await tx.select({
      phaseResolutionMode: baselines.phaseResolutionMode,
      id: baselines.id, name: baselines.name, versionLabel: baselines.versionLabel,
      snapshotSequence: baselines.snapshotSequence, createdAt: baselines.createdAt,
    }).from(baselines).where(eq(baselines.projectId, projectId)).orderBy(desc(baselines.snapshotSequence));
    const choices = baselineRows.map(({ id, name, versionLabel, snapshotSequence, createdAt }) =>
      ({ id, name, versionLabel, snapshotSequence, createdAt: createdAt.toISOString() }));
    const baseline = query.baselineId === undefined ? choices[0] : choices.find(row => row.id === query.baselineId);
    if (!baseline) {
      if (query.baselineId !== undefined) throw new NotFoundError("Could not find that baseline in this project.");
      return { status: "NO_BASELINE" as const, project, baselines: [] as [] };
    }

    const legacy = baselineRows.find(row => row.id === baseline.id)!.phaseResolutionMode === "LEGACY_PINNED";
    const phaseColumns = {
      revisionId: phaseRevisions.id, phaseId: phaseRevisions.phaseId, name: phaseRevisions.name, code: phaseRevisions.phaseCode,
      sortOrder: phaseRevisions.sortOrder, startDate: phaseRevisions.startDate, finishDate: phaseRevisions.finishDate,
    };
    const captured = await tx.select(phaseColumns).from(baselinePhaseRevisions)
      .innerJoin(phaseRevisions, and(eq(phaseRevisions.projectId, baselinePhaseRevisions.projectId),
        eq(phaseRevisions.id, baselinePhaseRevisions.phaseRevisionId)))
      .where(and(eq(baselinePhaseRevisions.projectId, projectId), eq(baselinePhaseRevisions.baselineId, baseline.id),
        eq(phaseRevisions.lifecycleState, "ACTIVE")))
      .orderBy(phaseRevisions.sortOrder, phaseRevisions.id);
    const { planned, baselineItems, pins } = await readPlanned(tx, projectId, baseline.id, legacy);
    // Saved pins of this baseline's estimates, selected in SQL (no per-pin bind parameters); EXPECTED pins only.
    const pinnedIds = tx.select({ id: phaseAllocations.phaseRevisionId }).from(baselineEstimateRevisions)
      .innerJoin(phaseAllocations, and(eq(phaseAllocations.projectId, baselineEstimateRevisions.projectId),
        eq(phaseAllocations.estimateRevisionId, baselineEstimateRevisions.estimateRevisionId)))
      .where(and(eq(baselineEstimateRevisions.projectId, projectId), eq(baselineEstimateRevisions.baselineId, baseline.id)));
    const pinned = pins.size ? (await tx.select(phaseColumns).from(phaseRevisions)
      .where(and(eq(phaseRevisions.projectId, projectId), inArray(phaseRevisions.id, pinnedIds)))
      .orderBy(phaseRevisions.sortOrder, phaseRevisions.revisionNumber, phaseRevisions.id)).filter(row => pins.has(row.revisionId)) : [];
    const pinnedByPhase = groupBy(pinned, row => row.phaseId);
    // Legacy rows are keyed by phase revision: one row per saved pin, the captured revision for an unallocated phase.
    const baselinePhases = legacy ? [
      ...captured.flatMap(row => pinnedByPhase.get(row.phaseId) ?? [row]),
      ...pinned.filter(row => !captured.some(phase => phase.phaseId === row.phaseId)),
    ] : captured;
    const retired = await tx.select({ id: phases.id }).from(phases)
      .innerJoin(phaseRevisions, and(eq(phaseRevisions.projectId, phases.projectId),
        eq(phaseRevisions.id, phases.currentRevisionId)))
      .where(and(eq(phases.projectId, projectId), eq(phaseRevisions.lifecycleState, "RETIRED")));
    const retiredIds = new Set(retired.map(row => row.id));
    const removedPhaseKeys = new Set(baselinePhases.filter(row => retiredIds.has(row.phaseId))
      .map(row => legacy ? row.revisionId : row.phaseId));
    const phaseInputs = baselinePhases.map(({ revisionId, phaseId, name, code, sortOrder, startDate, finishDate }) =>
      ({ phaseId: legacy ? revisionId : phaseId, name, code, sortOrder, startDate, finishDate }));
    const current = await readCurrent(tx, projectId, baseline.snapshotSequence);
    const histories = await readHistories(tx, projectId, baseline.id, query.timeZone);
    const billingPackages = await readBillingPackageView(tx, projectId, query.contractType);
    return { status: "READY" as const, project, baselines: choices, baseline, removedPhaseKeys, billingPackages, input: { phases: phaseInputs, baselineItems, planned, current, histories, today: query.today,
      ...(query.contractType ? { contractType: query.contractType } : {}) } };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });

  if (snapshot.status === "NO_BASELINE") return snapshot;
  const { input, removedPhaseKeys, ...ready } = snapshot;
  const figures = progressFigures(input);
  return {
    ...ready,
    ...(removedPhaseKeys.size > 0 ? { baselineIncludesRemovedPhases: true as const } : {}),
    figures: { ...figures, phases: figures.phases.filter(phase => !removedPhaseKeys.has(phase.phaseId)) },
  };
}
