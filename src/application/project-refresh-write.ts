import type { Actor } from "@/application/project-command-schemas";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { ScopeSigmaTransaction } from "@/db/client";
import * as t from "@/db/schema";
import type { RefreshAnalysis } from "@/domain/project-refresh";
import { storedTagName } from "@/domain/project-vocabulary";
import { decimal, fixedDecimal } from "@/domain/decimal";
import { tagKey } from "@/domain/project-refresh/units";
import { transferDepartmentName } from "@/domain/project-transfer/departments";
import { newUuidV7 } from "@/shared/uuid";
import { createApprovedLegacyDefinitions, requireManagedLookup, requireManagedModel } from "./legacy-definitions";
import { refreshBatches as batch, refreshPointers } from "./project-refresh-batch";
import { phasesAtSequence } from "./phase-resolution-queries";
import type { RefreshCommitInput } from "./project-refresh-service";

export async function writeProjectRefresh(tx: ScopeSigmaTransaction, input: { projectId: string; actor: Actor; sequence: number;
  analysis: RefreshAnalysis; definitions: Awaited<ReturnType<typeof createApprovedLegacyDefinitions>>; changeSet: RefreshCommitInput["changeSet"]; acknowledgedWarningIds: string[] }) {
  const { projectId, actor, sequence, analysis, definitions } = input, { plan } = analysis;
  const models = { legacy_psp: definitions.modelVersionIds.legacyPsp, direct_hours: definitions.modelVersionIds.directHours, pert: definitions.modelVersionIds.pert,
    service: definitions.modelVersionIds.service, admin_duration: definitions.modelVersionIds.adminDuration };
  for (const key of Object.keys(models) as (keyof typeof models)[]) await requireManagedModel(tx, models[key], key);
  await requireManagedLookup(tx, definitions.lookupVersionIds.baseHours, "base-hours");
  await requireManagedLookup(tx, definitions.lookupVersionIds.planningHours, "planning-hours");
  const changeSetId = newUuidV7(), stamp = { projectId, projectSequence: sequence, changeSetId, createdBy: actor.userId, actorAssurance: actor.assurance };
  await tx.insert(t.changeSets).values({ id: changeSetId, projectId, createdSequence: sequence, code: "REFRESH", ...input.changeSet, createdAt: sql`transaction_timestamp()`, closedAt: sql`transaction_timestamp()`,
    sourceType: "MANUAL", sourceReference: `project-transfer:sha256:${analysis.sha256}`, createdBy: actor.userId, actorAssurance: actor.assurance });
  const resources = await tx.select().from(t.resourceTypes).where(eq(t.resourceTypes.projectId, projectId));
  const departments = await tx.select().from(t.departments).where(eq(t.departments.projectId, projectId));
  const tags = await tx.select().from(t.tags).where(eq(t.tags.projectId, projectId));
  const dimensions = await tx.select().from(t.projectDimensions).where(eq(t.projectDimensions.projectId, projectId));
  const values = await tx.select().from(t.projectDimensionValues).where(eq(t.projectDimensionValues.projectId, projectId));
  let resourceSort = resources.reduce((n, r) => Math.max(n, r.sortOrder), -1);
  const addedResources = (plan.vocabulary.resourceTypes ?? []).map(r => ({ key: r.key, name: r.name, originalName: r.name, id: newUuidV7(), projectId, sortOrder: ++resourceSort }));
  let departmentSort = departments.reduce((n, d) => Math.max(n, d.sortOrder), -1);
  const addedDepartments = (plan.vocabulary.departments ?? []).map(d => ({ id: newUuidV7(), projectId, name: d.name.trim(), originalName: d.name.trim(), sortOrder: ++departmentSort }));
  const addedTags = (plan.vocabulary.tags ?? []).map(r => ({ category: r.category, name: r.name, originalName: r.name, id: newUuidV7(), projectId, normalizedName: storedTagName(r.name) }));
  const addedDimensions = (plan.vocabulary.dimensions ?? []).filter(d => !dimensions.some(old => old.key === d.key)).map(d => ({ id: newUuidV7(), projectId, key: d.key, name: d.name, isMultiValue: d.isMultiValue, valueType: "CONTROLLED" as const }));
  const dimensionIds = new Map([...dimensions, ...addedDimensions].map(d => [d.key, d.id]));
  const addedValues = (plan.vocabulary.dimensions ?? []).flatMap(d => {
    const dimensionId = dimensionIds.get(d.key)!;
    let sortOrder = values.filter(v => v.dimensionId === dimensionId).reduce((n, v) => Math.max(n, v.sortOrder), -1);
    return d.values.map(v => ({ key: v.key, label: v.label, originalLabel: v.label, projectId, id: newUuidV7(), dimensionId, sortOrder: ++sortOrder }));
  });
  await batch(addedResources, rows => tx.insert(t.resourceTypes).values(rows)); await batch(addedDepartments, rows => tx.insert(t.departments).values(rows)); await batch(addedTags, rows => tx.insert(t.tags).values(rows));
  await batch(addedDimensions, rows => tx.insert(t.projectDimensions).values(rows)); await batch(addedValues, rows => tx.insert(t.projectDimensionValues).values(rows));
  const vocabularyAudits = [
    ...addedTags.map(row => ({ id: row.id, eventType: "TAG_CREATED", subjectType: "TAG", summaryJson: { category: row.category, name: row.name } })),
    ...addedValues.map(row => ({ id: row.id, eventType: "DIMENSION_VALUE_CREATED", subjectType: "PROJECT_DIMENSION_VALUE", summaryJson: { dimensionId: row.dimensionId, key: row.key, label: row.label } })),
    ...addedResources.map(row => ({ id: row.id, eventType: "RESOURCE_TYPE_CREATED", subjectType: "RESOURCE_TYPE", summaryJson: { key: row.key, name: row.name } })),
    ...addedDepartments.map(row => ({ id: row.id, eventType: "DEPARTMENT_CREATED", subjectType: "DEPARTMENT", summaryJson: { name: row.name } })),
  ].map(row => ({ ...stamp, id: newUuidV7(), eventType: row.eventType, subjectType: row.subjectType, subjectId: row.id, subjectRevisionId: null, summaryJson: row.summaryJson }));
  await batch(vocabularyAudits, rows => tx.insert(t.auditEvents).values(rows));
  // D-208: a work package's discipline names a department by its exact current name.
  const departmentIds = new Map([...departments, ...addedDepartments].map(d => [d.name.trim(), d.id]));
  const resourceIds = new Map([...resources, ...addedResources].map(r => [r.key, r.id])), tagIds = new Map([...tags, ...addedTags].map(r => [tagKey(r), r.id]));
  const valueIds = new Map([...values, ...addedValues].map(v => [JSON.stringify([v.dimensionId, v.key]), v.id]));
  const oldPhases = await phasesAtSequence(tx, projectId, sequence - 1), phaseIds = new Map(oldPhases.map(p => [`p-${p.phaseId}`, { id: p.phaseId, revision: p.id }]));
  const phaseWrites = plan.phases.map(p => ({ ...p, stable: p.id ?? newUuidV7(), revision: newUuidV7() }));
  for (const p of phaseWrites) phaseIds.set(p.ref, { id: p.stable, revision: p.revision });
  await batch(phaseWrites.filter(p => !p.id).map(p => ({ projectId, id: p.stable, currentRevisionId: p.revision })), rows => tx.insert(t.phases).values(rows));
  const phaseRows = phaseWrites.map(p => {
    const { ref, children, ...fields } = p.target.data; void ref; void children;
    return { ...stamp, ...fields, id: p.revision, phaseId: p.stable, revisionNumber: p.revisionNumber,
      parentPhaseId: p.target.parent === null ? null : phaseIds.get(p.target.parent)!.id, sortOrder: p.target.sortOrder };
  });
  await batch(phaseRows, rows => tx.insert(t.phaseRevisions).values(rows));
  await refreshPointers(tx, projectId, "phases", phaseWrites.filter(p => p.id).map(p => ({ id: p.id!, base: p.baseRevisionId!, revision: p.revision })));
  const previousPhases = new Map(oldPhases.map(phase => [phase.phaseId, phase]));
  const phaseAudits = phaseRows.flatMap(phase => {
    const before = previousPhases.get(phase.phaseId);
    if (!before) return [];
    const changedFields: string[] = (["startDate", "finishDate", "endsWithMilestone", "milestoneLabel"] as const)
      .filter(field => before[field] !== (phase[field] ?? (field === "endsWithMilestone" ? false : null)));
    const duration = phase.workingDurationMinutes ?? null;
    if (before.workingDurationMinutes !== duration && (before.workingDurationMinutes === null || duration === null
      || !decimal(before.workingDurationMinutes).eq(duration))) {
      changedFields.push("workingDurationMinutes");
    }
    return changedFields.length ? [{ ...stamp, id: newUuidV7(), eventType: "PHASE_REVISED", subjectType: "PHASE", subjectId: phase.phaseId,
      subjectRevisionId: phase.id, summaryJson: { baseRevisionId: before.id, changedFields } }] : [];
  });
  await batch(phaseAudits, rows => tx.insert(t.auditEvents).values(rows));
  const departmentIdFor = (data: { type: string; discipline?: string | null }) => {
    const name = transferDepartmentName(data);
    if (name === null) return null;
    const id = departmentIds.get(name);
    if (!id) throw new Error("Refresh department integrity error: a named Department/Expertise is missing.");
    return id;
  };
  // D-222 / ADR-118 decision 10: billing packages are not in the transfer file; a refresh keeps each item's own assignment.
  const billingPackageIds = new Map((await tx.select({ id: t.scopeItems.id, billingPackageId: t.scopeItemRevisions.billingPackageId }).from(t.scopeItems)
    .innerJoin(t.scopeItemRevisions, and(eq(t.scopeItemRevisions.projectId, t.scopeItems.projectId), eq(t.scopeItemRevisions.id, t.scopeItems.currentRevisionId)))
    .where(eq(t.scopeItems.projectId, projectId))).map(row => [row.id, row.billingPackageId]));
  const scopeWrites = plan.scope.map(p => ({ ...p, stable: p.id ?? newUuidV7(), revision: newUuidV7() }));
  const scopeIds = new Map(scopeWrites.map(s => [s.ref, s.stable]));
  const scopeId = (ref: string) => scopeIds.get(ref) ?? ref.slice(2);
  await batch(scopeWrites.filter(p => !p.id).map(p => ({ projectId, id: p.stable, currentRevisionId: p.revision, lifecycleState: p.target.lifecycleState })), rows => tx.insert(t.scopeItems).values(rows));
  await batch(scopeWrites.map(p => ({ ...stamp, id: p.revision, scopeItemId: p.stable, revisionNumber: p.revisionNumber, nodeType: p.target.data.type,
    parentScopeItemId: p.target.parent === null ? null : scopeId(p.target.parent), sortOrder: p.target.sortOrder, title: p.target.data.title,
    outlineCode: p.target.data.outlineCode, description: p.target.data.description,
    discipline: p.target.data.type === "GROUP" ? p.target.data.discipline ?? null : null, departmentId: departmentIdFor(p.target.data), billingPackageId: p.id ? billingPackageIds.get(p.id) ?? null : null, actualEffortHours: p.target.data.type === "WORK_PACKAGE" ? p.target.data.actualEffortHours ?? null : null, contractType: p.target.data.type === "WORK_PACKAGE" ? p.target.data.contractType ?? null : null, completionPercent: p.target.data.type === "WORK_PACKAGE" ? p.target.data.completionPercent ?? null : null, statusCode: p.target.data.statusCode,
    lifecycleState: p.target.lifecycleState, retiredReason: p.target.lifecycleState === "RETIRED" ? "SCOPE_REMOVED" as const : null })), rows => tx.insert(t.scopeItemRevisions).values(rows));
  await batch(scopeWrites.flatMap(p => (p.target.data.tags ?? []).map(tag => ({ projectId, scopeItemRevisionId: p.revision, tagId: tagIds.get(tagKey(tag))! }))), rows => tx.insert(t.scopeItemRevisionTags).values(rows));
  await batch(scopeWrites.flatMap(p => (p.target.data.dimensionValues ?? []).map(v => { const dimensionId = dimensionIds.get(v.dimension)!; return { projectId, scopeItemRevisionId: p.revision, dimensionId, valueId: valueIds.get(JSON.stringify([dimensionId, v.value]))! }; })), rows => tx.insert(t.scopeItemRevisionDimensionValues).values(rows));
  await batch(scopeWrites.flatMap(p => (p.target.data.resources ?? []).map((r, sortOrder) => ({ id: newUuidV7(), projectId, scopeItemRevisionId: p.revision, resourceTypeId: resourceIds.get(r.resourceType)!,
    phaseId: r.phase == null ? null : phaseIds.get(r.phase)!.id, phaseRevisionId: r.phase == null ? null : p.resourcePins[sortOrder] ?? phaseIds.get(r.phase)!.revision,
    assignmentUnits: r.percent == null ? null : fixedDecimal(decimal(r.percent).div(100), 4), sortOrder }))), rows => tx.insert(t.scopeItemRevisionResourceAssignments).values(rows));
  await refreshPointers(tx, projectId, "scope_items", scopeWrites.filter(p => p.id).map(p => ({ id: p.id!, base: p.baseRevisionId!, revision: p.revision, lifecycleState: p.target.lifecycleState })));
  // Evidence for retirement is copied in bounded, set-based reads, never recalculated.
  const retiredIds = plan.estimates.filter(e => e.retired).map(e => e.baseRevisionId!);
  const retiredRevisions: (typeof t.estimateRevisions.$inferSelect)[] = [], retiredComponents: (typeof t.estimateComponents.$inferSelect)[] = [], retiredAllocations: (typeof t.phaseAllocations.$inferSelect)[] = [], retiredLookups: (typeof t.estimateRevisionLookupVersions.$inferSelect)[] = [];
  await batch(retiredIds, async ids => {
    retiredRevisions.push(...await tx.select().from(t.estimateRevisions).where(and(eq(t.estimateRevisions.projectId, projectId), inArray(t.estimateRevisions.id, ids))));
    retiredComponents.push(...await tx.select().from(t.estimateComponents).where(and(eq(t.estimateComponents.projectId, projectId), inArray(t.estimateComponents.estimateRevisionId, ids))));
    retiredAllocations.push(...await tx.select().from(t.phaseAllocations).where(and(eq(t.phaseAllocations.projectId, projectId), inArray(t.phaseAllocations.estimateRevisionId, ids))));
    retiredLookups.push(...await tx.select().from(t.estimateRevisionLookupVersions).where(and(eq(t.estimateRevisionLookupVersions.projectId, projectId), inArray(t.estimateRevisionLookupVersions.estimateRevisionId, ids))));
  });
  const revisionsById = new Map(retiredRevisions.map(r => [r.id, r]));
  const byRevision = <T extends { estimateRevisionId: string }>(rows: T[]) => {
    const result = new Map<string, T[]>();
    for (const row of rows) { const group = result.get(row.estimateRevisionId) ?? []; group.push(row); result.set(row.estimateRevisionId, group); }
    return result;
  };
  const componentsByRevision = byRevision(retiredComponents), allocationsByRevision = byRevision(retiredAllocations), lookupsByRevision = byRevision(retiredLookups);
  for (let offset = 0; offset < plan.estimates.length; offset += 100) {
    const group = plan.estimates.slice(offset, offset + 100).map(e => ({ ...e, stable: e.id ?? newUuidV7(), revision: newUuidV7() }));
    const stableRows: (typeof t.estimates.$inferInsert)[] = [], revisions: (typeof t.estimateRevisions.$inferInsert)[] = [], components: (typeof t.estimateComponents.$inferInsert)[] = [], allocations: (typeof t.phaseAllocations.$inferInsert)[] = [], lookups: (typeof t.estimateRevisionLookupVersions.$inferInsert)[] = [];
    for (const e of group) {
      if (e.retired) {
        const old = revisionsById.get(e.baseRevisionId!); if (!old) throw new Error("Retirement estimate evidence is missing.");
        revisions.push({ ...old, ...stamp, id: e.revision, revisionNumber: e.revisionNumber, createdAt: undefined, lifecycleState: "RETIRED", retiredReason: "SCOPE_REMOVED" });
        components.push(...(componentsByRevision.get(old.id) ?? []).map(c => ({ ...c, id: newUuidV7(), estimateRevisionId: e.revision })));
        allocations.push(...(allocationsByRevision.get(old.id) ?? []).map(a => ({ ...a, id: newUuidV7(), estimateRevisionId: e.revision })));
        lookups.push(...(lookupsByRevision.get(old.id) ?? []).map(l => ({ ...l, estimateRevisionId: e.revision })));
      } else {
        const target = e.target!, calculator = target.calculator;
        if (!e.id) stableRows.push({ id: e.stable, projectId, scopeItemId: scopeId(e.ref), currentRevisionId: e.revision, lifecycleState: "ACTIVE" });
        revisions.push({ ...stamp, id: e.revision, estimateId: e.stable, scopeItemId: scopeId(e.ref), revisionNumber: e.revisionNumber, modelVersionId: models[calculator.calculatorFamily], inputsJson: calculator.inputs,
          ...target.totals, calculationTraceJson: calculator.trace, warningsJson: calculator.warnings, overrideSummary: calculator.overrideSummary, lifecycleState: "ACTIVE" });
        components.push(...calculator.components.map(c => ({ ...c, id: newUuidV7(), projectId, estimateRevisionId: e.revision })));
        allocations.push(...target.allocations.map((a, sortOrder) => { const phase = phaseIds.get(plan.phaseRefs[a.phase]!)!; return { id: newUuidV7(), projectId, estimateRevisionId: e.revision, allocationTargetKey: target.target,
          phaseId: phase.id, phaseRevisionId: e.allocationPins[sortOrder] ?? phase.revision, basisType: "HOURS" as const, basisValue: a.hours, resolvedHours: a.hours, sortOrder }; }));
        if (calculator.calculatorFamily === "legacy_psp") lookups.push(...Object.values(definitions.lookupVersionIds).map(lookupSetVersionId => ({ projectId, estimateRevisionId: e.revision, lookupSetVersionId })));
      }
    }
    await batch(stableRows, rows => tx.insert(t.estimates).values(rows)); await batch(revisions, rows => tx.insert(t.estimateRevisions).values(rows));
    await batch(components, rows => tx.insert(t.estimateComponents).values(rows)); await batch(allocations, rows => tx.insert(t.phaseAllocations).values(rows));
    await batch(lookups, rows => tx.insert(t.estimateRevisionLookupVersions).values(rows));
    await refreshPointers(tx, projectId, "estimates", group.filter(e => e.id).map(e => ({ id: e.id!, base: e.baseRevisionId!, revision: e.revision, lifecycleState: e.retired ? "RETIRED" : "ACTIVE" })));
  }
  await tx.insert(t.auditEvents).values({ ...stamp, id: newUuidV7(), eventType: "PROJECT_REFRESHED", subjectType: "PROJECT", subjectId: projectId,
    summaryJson: { source: analysis.source ?? null, sourceFormatVersion: analysis.sourceFormatVersion, baseSequence: analysis.baseSequence, observedSequence: analysis.observedSequence,
      counts: analysis.counts, recalculationCount: analysis.calculationDifferences.length, acknowledgedWarningIds: input.acknowledgedWarningIds,
      resolutionCount: Object.keys(analysis.resolutions).length, resolutionCounts: { FILE: Object.values(analysis.resolutions).filter(c => c === "FILE").length, LOCAL: Object.values(analysis.resolutions).filter(c => c === "LOCAL").length }, resolutionIds: Object.keys(analysis.resolutions).sort(),
      governedConflicts: Object.fromEntries(analysis.conflicts.filter(c => c.governedBy).map(c => [c.id, c.governedBy])) } });
  return changeSetId;
}
