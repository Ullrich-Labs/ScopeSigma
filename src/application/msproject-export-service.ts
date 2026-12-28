import { and, desc, eq, lte } from "drizzle-orm";
import { z } from "zod";
import { NotFoundError, ValidationError } from "@/application/errors";
import { HierarchyQueries } from "@/application/hierarchy-queries";
import { allocationsWithMetric, phasesInDisplayOrder } from "@/application/current-allocations";
import { phasesAtSequence } from "@/application/phase-resolution-queries";
import type { MsProjectExportSummary } from "@/contracts/msproject-export";
import type { ScopeSigmaDatabase } from "@/db/client";
import { departments, estimateRevisions, projects } from "@/db/schema";
import { buildMsProjectExport, msProjectEstimateFor, msProjectGroupTree, type MsProjectPhase, type MsProjectRow, type MsProjectScopeItem } from "@/domain/msproject-export/msproject-export";
import { groupBy } from "@/shared/group-by";
import { PRODUCT_FILE_PREFIX, PRODUCT_NAME_ASCII } from "@/shared/product-name";

/** Request body: the ticked group ids (none = whole project), at most 1,000, and what to answer. */
export const msProjectExportRequest = z.strictObject({
  groups: z.array(z.uuid()).max(1_000),
  format: z.enum(["summary", "xlsx"]).default("xlsx"),
});
export type MsProjectExportRequest = z.infer<typeof msProjectExportRequest>;

/** Status words of items retired in the product (ADR-113 decision 5). */
export const MS_PROJECT_REMOVED_STATUS = `Removed in ${PRODUCT_NAME_ASCII}`;

/** ASCII download name `<prefix>-msproject-<project code>-<UTC stamp>.xlsx`. */
export function msProjectExportFilename(code: string, exportedAt: Date): string {
  const safe = code.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[.-]+/, "") || "project";
  const stamp = exportedAt.toISOString().slice(0, 19).replace(/[-:]/g, "") + "Z";
  return `${PRODUCT_FILE_PREFIX}-msproject-${safe}-${stamp}.xlsx`;
}

export interface MsProjectExport {
  summary: MsProjectExportSummary;
  rows: MsProjectRow[];
  exportedAt: Date;
}

/**
 * MS Project export (D-215 / ADR-113, #937). Reads the current working state, retired items included, in one read-only
 * snapshot of this project and maps it with the pure domain module. It writes nothing: no revision, change set, audit
 * event or export record.
 */
export class MsProjectExportService {
  constructor(readonly database: ScopeSigmaDatabase, private readonly clock: () => Date = () => new Date()) {}

  async export(projectId: string, selectedGroupIds: string[]): Promise<MsProjectExport> {
    const read = await this.database.transaction(async tx => {
      const [project] = await tx.select({ code: projects.code, name: projects.name, changeSequence: projects.changeSequence }).from(projects).where(eq(projects.id, projectId));
      if (!project) throw new NotFoundError("Project was not found.", { projectId });
      const sequence = project.changeSequence;
      const hierarchy = await new HierarchyQueries(tx).atSequence(projectId, sequence, { includeRetired: true });
      // Retired phases too: a retired work package keeps the allocations of its estimate, which may name a phase retired
      // later (D-212 checks active estimates only). Active work packages cannot reference a retired phase.
      const phases = await phasesAtSequence(tx, projectId, sequence, { includeRetired: true });
      const departmentRows = await tx.select({ id: departments.id, name: departments.name }).from(departments).where(eq(departments.projectId, projectId));
      // The latest revision of every estimate of this project; msProjectEstimateFor picks the one each item exports.
      const estimates = await tx.selectDistinctOn([estimateRevisions.estimateId], { id: estimateRevisions.id, scopeItemId: estimateRevisions.scopeItemId,
        projectSequence: estimateRevisions.projectSequence, lifecycleState: estimateRevisions.lifecycleState, expectedEffortHours: estimateRevisions.expectedEffortHours })
        .from(estimateRevisions).where(and(eq(estimateRevisions.projectId, projectId), lte(estimateRevisions.projectSequence, sequence)))
        .orderBy(estimateRevisions.estimateId, desc(estimateRevisions.projectSequence));
      const byItem = groupBy(estimates, estimate => estimate.scopeItemId);
      const chosen = new Map(hierarchy.items.flatMap(item => {
        const estimate = item.nodeType === "WORK_PACKAGE" ? msProjectEstimateFor(item, byItem.get(item.scopeItemId) ?? []) : null;
        return estimate ? [[item.scopeItemId, estimate] as const] : [];
      }));
      const allocations = await allocationsWithMetric(tx, projectId, [...chosen.values()].map(estimate => estimate.id));
      return { project, sequence, hierarchy, phases, departmentRows, chosen, allocations };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });

    const departmentName = new Map(read.departmentRows.map(row => [row.id, row.name]));
    const items: MsProjectScopeItem[] = read.hierarchy.items.map(item => {
      const estimate = item.nodeType === "WORK_PACKAGE" ? read.chosen.get(item.scopeItemId) : undefined;
      return {
        id: item.scopeItemId, parentId: item.parentScopeItemId, sortOrder: item.sortOrder, nodeType: item.nodeType, lifecycleState: item.lifecycleState,
        title: item.title, code: item.outlineCode, department: item.departmentId ? departmentName.get(item.departmentId) ?? null : null,
        contractType: item.contractType, expectedEffortHours: estimate?.expectedEffortHours ?? null,
        actualEffortHours: item.actualEffortHours, completionPercent: item.completionPercent,
        allocations: estimate ? (read.allocations.get(estimate.id) ?? []).map(({ phaseId, hours, metric }) => ({ phaseId, hours, metric })) : [],
      };
    });
    const tree = msProjectGroupTree(items);
    const known = new Set(tree.groups.map(group => group.id));
    const unknown = selectedGroupIds.filter(id => !known.has(id));
    if (unknown.length) throw new ValidationError("Only active groups of this project can be exported. Reload the dialog and tick the groups again.", { groups: unknown });
    const phases: MsProjectPhase[] = phasesInDisplayOrder(read.phases).map(phase => ({ id: phase.phaseId, name: phase.name, startDate: phase.startDate, finishDate: phase.finishDate }));
    const result = buildMsProjectExport({ items, phases, selectedGroupIds, removedStatus: MS_PROJECT_REMOVED_STATUS });
    const exportedAt = this.clock();
    return {
      summary: {
        project: { id: projectId, code: read.project.code, name: read.project.name }, sequence: read.sequence,
        ...tree, totals: result.totals, file: msProjectExportFilename(read.project.code, exportedAt),
      },
      rows: result.rows,
      exportedAt,
    };
  }
}
