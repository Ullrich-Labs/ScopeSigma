import { and, eq, inArray } from "drizzle-orm";
import type { ScopeSigmaTransaction } from "@/db/client";
import { calculationModelVersions, estimateRevisions, phaseAllocations } from "@/db/schema";
import type { MetricCategory } from "@/shared/enumerations";
import { groupBy } from "@/shared/group-by";

export type AllocationWithMetric = { estimateRevisionId: string; phaseId: string; hours: string; metric: MetricCategory | null };

/**
 * Phase allocations of the given estimate revisions with the metric of their allocation target (EXPECTED, CONTINGENCY or
 * COMMERCIAL_BUFFER; null when the model does not declare the target). Jira export (ADR-103) and calculated Staffing
 * (ADR-110) use only EXPECTED allocations, so contingency or buffer allocated to phases never counts as planned work.
 */
export async function allocationsWithMetric(tx: ScopeSigmaTransaction, projectId: string, estimateRevisionIds: string[]) {
  if (!estimateRevisionIds.length) return new Map<string, AllocationWithMetric[]>();
  const rows = await tx.select({ estimateRevisionId: phaseAllocations.estimateRevisionId, phaseId: phaseAllocations.phaseId, hours: phaseAllocations.resolvedHours,
    target: phaseAllocations.allocationTargetKey, manifest: calculationModelVersions.componentManifestJson }).from(phaseAllocations)
    .innerJoin(estimateRevisions, and(eq(estimateRevisions.projectId, phaseAllocations.projectId), eq(estimateRevisions.id, phaseAllocations.estimateRevisionId)))
    .innerJoin(calculationModelVersions, eq(calculationModelVersions.id, estimateRevisions.modelVersionId))
    .where(and(eq(phaseAllocations.projectId, projectId), inArray(phaseAllocations.estimateRevisionId, estimateRevisionIds)))
    .orderBy(phaseAllocations.sortOrder, phaseAllocations.id);
  return groupBy(rows.map(({ estimateRevisionId, phaseId, hours, target, manifest }): AllocationWithMetric => ({ estimateRevisionId, phaseId, hours,
    metric: manifest.allocationTargets.find(entry => entry.key === target)?.metricCategory ?? null })), row => row.estimateRevisionId);
}

/** Phases as the plan shows them: parents before children, siblings by sort order. */
export function phasesInDisplayOrder<T extends { phaseId: string; parentPhaseId: string | null; sortOrder: number }>(phases: readonly T[]): T[] {
  const children = groupBy([...phases], phase => phase.parentPhaseId ?? "");
  const ids = new Set(phases.map(phase => phase.phaseId));
  const ordered: T[] = [];
  const seen = new Set<string>();
  const visit = (parent: string) => {
    for (const phase of [...(children.get(parent) ?? [])].sort((a, b) => a.sortOrder - b.sortOrder || a.phaseId.localeCompare(b.phaseId))) {
      if (seen.has(phase.phaseId)) continue;
      seen.add(phase.phaseId); ordered.push(phase); visit(phase.phaseId);
    }
  };
  visit("");
  for (const phase of phases) if (phase.parentPhaseId && !ids.has(phase.parentPhaseId) && !seen.has(phase.phaseId)) { seen.add(phase.phaseId); ordered.push(phase); visit(phase.phaseId); }
  return ordered;
}
