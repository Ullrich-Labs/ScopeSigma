import { and, desc, eq, inArray, lte, sql } from "drizzle-orm";
import type { ScopeSigmaTransaction } from "@/db/client";
import * as t from "@/db/schema";
import { HierarchyQueries } from "./hierarchy-queries";
import { phasesAtSequence } from "./phase-resolution-queries";
import type { RefreshIdentity } from "@/domain/project-refresh/types";

export async function readRefreshIdentity(tx: ScopeSigmaTransaction, projectId: string, baseSequence: number, currentSequence: number): Promise<RefreshIdentity> {
  // Use the caller's repeatable-read snapshot, including definitions unused by any item.
  const { rows: [vocabulary] } = await tx.execute<{ changed: boolean }>(sql`select exists (
    select 1 from ${t.tagRevisions} where ${t.tagRevisions.projectId} = ${projectId} and ${t.tagRevisions.changeSequence} > ${baseSequence}
    union all
    select 1 from ${t.projectDimensionValueRevisions} where ${t.projectDimensionValueRevisions.projectId} = ${projectId} and ${t.projectDimensionValueRevisions.changeSequence} > ${baseSequence}
    union all
    select 1 from ${t.resourceTypeRevisions} where ${t.resourceTypeRevisions.projectId} = ${projectId} and ${t.resourceTypeRevisions.changeSequence} > ${baseSequence}
    union all
    select 1 from ${t.departmentRevisions} where ${t.departmentRevisions.projectId} = ${projectId} and ${t.departmentRevisions.changeSequence} > ${baseSequence}
  ) as changed`);
  const scope = await new HierarchyQueries(tx).atSequence(projectId, currentSequence, { includeRetired: true });
  const phases = await phasesAtSequence(tx, projectId, currentSequence, { includeRetired: true });
  const estimatesAt = (sequence: number) => tx.selectDistinctOn([t.estimateRevisions.estimateId], { id: t.estimateRevisions.id, estimateId: t.estimateRevisions.estimateId,
    scopeItemId: t.estimateRevisions.scopeItemId, revisionNumber: t.estimateRevisions.revisionNumber, lifecycleState: t.estimateRevisions.lifecycleState }).from(t.estimateRevisions)
    .where(and(eq(t.estimateRevisions.projectId, projectId), lte(t.estimateRevisions.projectSequence, sequence)))
    .orderBy(t.estimateRevisions.estimateId, desc(t.estimateRevisions.projectSequence));
  const baseEstimates = await estimatesAt(baseSequence);
  const localEstimates = baseSequence === currentSequence ? baseEstimates : await estimatesAt(currentSequence);
  const resources = await tx.select().from(t.resourceTypes).where(eq(t.resourceTypes.projectId, projectId));
  const tags = await tx.select().from(t.tags).where(eq(t.tags.projectId, projectId));
  const dimensions = await tx.select().from(t.projectDimensions).where(eq(t.projectDimensions.projectId, projectId));
  const values = await tx.select().from(t.projectDimensionValues).where(eq(t.projectDimensionValues.projectId, projectId));
  const receipts = await tx.select().from(t.projectMutationRequests).where(and(eq(t.projectMutationRequests.projectId, projectId), inArray(t.projectMutationRequests.committedSequence, [baseSequence, baseSequence + 1])));
  const changes = await tx.select().from(t.changeSets).where(eq(t.changeSets.projectId, projectId));
  // W12 counts real refreshes only (ADR-062): a manual change set may carry the code text REFRESH.
  const refreshes = await tx.select({ sequence: t.auditEvents.projectSequence }).from(t.auditEvents)
    .where(and(eq(t.auditEvents.projectId, projectId), eq(t.auditEvents.eventType, "PROJECT_REFRESHED")));
  const scopeByRevision = new Map(scope.items.map(s => [s.revisionId, `s-${s.scopeItemId}`]));
  const estimateByRevision = new Map(localEstimates.filter(e => e.lifecycleState === "ACTIVE").map(e => [e.id, `s-${e.scopeItemId}`]));
  const assignments = scope.items.length ? await tx.select().from(t.scopeItemRevisionResourceAssignments)
    .where(and(eq(t.scopeItemRevisionResourceAssignments.projectId, projectId), inArray(t.scopeItemRevisionResourceAssignments.scopeItemRevisionId, [...scopeByRevision.keys()]))) : [];
  const allocations = estimateByRevision.size ? await tx.select().from(t.phaseAllocations)
    .where(and(eq(t.phaseAllocations.projectId, projectId), inArray(t.phaseAllocations.estimateRevisionId, [...estimateByRevision.keys()]))) : [];
  const resourceKeys = new Map(resources.map(r => [r.id, r.key])), dimensionKeys = new Map(dimensions.map(d => [d.id, d.key]));
  const baseReceipt = receipts.find(r => r.committedSequence === baseSequence), nextReceipt = receipts.find(r => r.committedSequence === baseSequence + 1);
  const estimateIdentity = (rows: typeof localEstimates) => rows.map(e => ({ scopeRef: `s-${e.scopeItemId}`, id: e.estimateId, revisionId: e.id, revisionNumber: e.revisionNumber, lifecycleState: e.lifecycleState }));
  return { projectId, scope: scope.items.map(s => ({ ref: `s-${s.scopeItemId}`, id: s.scopeItemId, revisionId: s.revisionId, revisionNumber: s.revisionNumber,
    parent: s.parentScopeItemId === null ? null : `s-${s.parentScopeItemId}`, sortOrder: s.sortOrder, lifecycleState: s.lifecycleState, nodeType: s.nodeType, title: s.title })),
    phases: phases.map(p => ({ ref: `p-${p.phaseId}`, id: p.phaseId, revisionId: p.id, revisionNumber: p.revisionNumber, lifecycleState: p.lifecycleState, parent: p.parentPhaseId === null ? null : `p-${p.parentPhaseId}`, sortOrder: p.sortOrder })),
    baseEstimates: estimateIdentity(baseEstimates), localEstimates: estimateIdentity(localEstimates),
    resources: assignments.map(r => ({ scopeRef: scopeByRevision.get(r.scopeItemRevisionId)!, resourceType: resourceKeys.get(r.resourceTypeId)!, phase: r.phaseId === null ? null : `p-${r.phaseId}`, pin: r.phaseRevisionId, units: r.assignmentUnits })),
    allocations: allocations.map(a => ({ scopeRef: estimateByRevision.get(a.estimateRevisionId)!, target: a.allocationTargetKey, phase: `p-${a.phaseId}`, pin: a.phaseRevisionId, basisType: a.basisType, basisValue: a.basisValue, hours: a.resolvedHours })),
    resourceTypes: resources.map(r => ({ id: r.id, key: r.key, sortOrder: r.sortOrder })), tags: tags.map(r => ({ id: r.id, category: r.category, name: r.name })),
    dimensions: dimensions.map(d => ({ id: d.id, key: d.key })), values: values.map(v => ({ id: v.id, dimension: dimensionKeys.get(v.dimensionId)!, key: v.key, sortOrder: v.sortOrder })),
    baseReceipt: baseReceipt ? { createdAt: baseReceipt.createdAt.toISOString(), commandType: baseReceipt.commandType } : null,
    nextReceipt: nextReceipt ? { createdAt: nextReceipt.createdAt.toISOString() } : null,
    sourceReferences: changes.flatMap(c => c.sourceReference ? [c.sourceReference] : []), refreshSequences: refreshes.map(r => r.sequence), vocabularyChangedSince: vocabulary!.changed };
}
