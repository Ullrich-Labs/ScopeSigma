import { phasesAtSequence, phaseDto } from "@/application/phase-resolution-queries";
import { resolvePhase } from "@/domain/phases/resolution";
import { and, eq, inArray, lte, max } from "drizzle-orm";
import { HierarchyQueries } from "@/application/hierarchy-queries";
import type { ScopeSigmaDatabase } from "@/db/client";
import { estimateRevisions, scopeItemRevisionResourceAssignments } from "@/db/schema";
import { calculatePureGroupRollups } from "@/domain/rollups/calculate-rollups";
import { resolvePhaseDemandDuration } from "@/domain/resources/demand-context";
import { aggregateFteDemand } from "@/domain/resources/aggregate-fte";

// Every collection is selected as of the same committed sequence. Later commits
// cannot alter selected revisions or their associations.
export class PlanningQueries {
  constructor(readonly database: ScopeSigmaDatabase, readonly afterSequencePinned?: (sequence: number) => Promise<void>) {}

  async rollups(projectId: string, requestedSequence?: number) {
    const scope = await new HierarchyQueries(this.database).atSequence(projectId, requestedSequence);
    await this.afterSequencePinned?.(scope.sequence);
    const latest = this.database.select({
      estimateId: estimateRevisions.estimateId,
      sequence: max(estimateRevisions.projectSequence).mapWith(Number).as("latest_sequence"),
    }).from(estimateRevisions).where(and(
      eq(estimateRevisions.projectId, projectId), lte(estimateRevisions.projectSequence, scope.sequence),
    )).groupBy(estimateRevisions.estimateId).as("latest_estimate");
    const estimates = await this.database.select({
      scopeItemId: estimateRevisions.scopeItemId, lifecycleState: estimateRevisions.lifecycleState,
      expectedEffortHours: estimateRevisions.expectedEffortHours, contingencyHours: estimateRevisions.contingencyHours,
      commercialBufferHours: estimateRevisions.commercialBufferHours, quotedEffortHours: estimateRevisions.quotedEffortHours,
    }).from(estimateRevisions).innerJoin(latest, and(
      eq(estimateRevisions.estimateId, latest.estimateId), eq(estimateRevisions.projectSequence, latest.sequence),
    )).where(eq(estimateRevisions.projectId, projectId));
    return { projectId, sequence: scope.sequence, values: calculatePureGroupRollups(
      scope.items.map(item => ({ id: item.scopeItemId, parentId: item.parentScopeItemId, nodeType: item.nodeType, lifecycleState: item.lifecycleState })),
      estimates.filter(row => row.lifecycleState === "ACTIVE"),
    ) };
  }

  async fteDemand(projectId: string, requestedSequence?: number) {
    const scope = await new HierarchyQueries(this.database).atSequence(projectId, requestedSequence);
    await this.afterSequencePinned?.(scope.sequence);
    const phases = new Map((await phasesAtSequence(this.database, projectId, scope.sequence)).map(row => [row.phaseId, phaseDto(row)]));
    const ids = scope.items.filter(item => item.nodeType === "WORK_PACKAGE").map(item => item.revisionId);
    const assignments = ids.length === 0 ? [] : await this.database.select({
      resourceTypeId: scopeItemRevisionResourceAssignments.resourceTypeId,
      phaseId: scopeItemRevisionResourceAssignments.phaseId,
      phaseRevisionId: scopeItemRevisionResourceAssignments.phaseRevisionId,
      assignmentUnits: scopeItemRevisionResourceAssignments.assignmentUnits,
    }).from(scopeItemRevisionResourceAssignments).where(and(
      eq(scopeItemRevisionResourceAssignments.projectId, projectId),
      inArray(scopeItemRevisionResourceAssignments.scopeItemRevisionId, ids),
    ));
    return { projectId, sequence: scope.sequence, values: aggregateFteDemand(assignments.map(row => {
      const phase = row.phaseId && row.phaseRevisionId ? resolvePhase({ mode: "WORKING", phases }, row.phaseId, row.phaseRevisionId) : null;
      return { ...row, phaseRevisionId: phase?.revisionId ?? null, workingDurationMinutes: resolvePhaseDemandDuration(phase).minutes };
    })) };
  }
}
