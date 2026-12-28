import { and, desc, eq, inArray, lte } from "drizzle-orm";
import { HierarchyQueries } from "@/application/hierarchy-queries";
import { phasesAtSequence } from "@/application/phase-resolution-queries";
import { NotFoundError } from "@/application/errors";
import { mapProjectExport, type ProjectExportSnapshot } from "@/application/project-export-mapping";
import { projectTransferExportWarnings } from "@/application/project-transfer-limits";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import {
  calculationModelFamilies, calculationModelVersions, estimateRevisions, phaseAllocations,
  departments, projectDimensions, projectDimensionValues, projects, resourceTypes, scopeItemRevisionResourceAssignments, tags,
} from "@/db/schema";
import { recordedValue } from "@/shared/about-format";

/** SOURCE_REVISION follows About's recorded-value mechanism, omitting unknown labels. */
export function exportApplicationRevision(environment: Record<string, string | undefined> = process.env): string | undefined {
  const revision = recordedValue(environment.SOURCE_REVISION);
  return ["UNRECORDED", "UNKNOWN", "INVALID"].includes(revision) ? undefined : revision;
}

/** The caller owns one read-only snapshot. Queries on its connection are sequential. */
export async function readProjectExportSnapshot(tx: ScopeSigmaTransaction, projectId: string, sequence?: number): Promise<ProjectExportSnapshot> {
  const [project] = await tx.select({ code: projects.code, name: projects.name, changeSequence: projects.changeSequence })
    .from(projects).where(eq(projects.id, projectId));
  if (!project) throw new NotFoundError("Project was not found.", { projectId });
  const readSequence = sequence ?? project.changeSequence;
  project.changeSequence = readSequence;
  const hierarchy = await new HierarchyQueries(tx).atSequence(projectId, project.changeSequence);
  const phaseRows = await phasesAtSequence(tx, projectId, project.changeSequence);
  const resourceChoices = await tx.select({ id: resourceTypes.id, key: resourceTypes.key, name: resourceTypes.name, lifecycleState: resourceTypes.lifecycleState }).from(resourceTypes).where(eq(resourceTypes.projectId, projectId)).orderBy(resourceTypes.sortOrder, resourceTypes.id);
  const departmentChoices = await tx.select({ id: departments.id, name: departments.name, lifecycleState: departments.lifecycleState }).from(departments)
    .where(eq(departments.projectId, projectId)).orderBy(departments.sortOrder, departments.id);
  const tagChoices = await tx.select({ id: tags.id, category: tags.category, name: tags.name, lifecycleState: tags.lifecycleState }).from(tags).where(eq(tags.projectId, projectId)).orderBy(tags.category, tags.name, tags.id);
  const dimensions = await tx.select({ id: projectDimensions.id, key: projectDimensions.key, name: projectDimensions.name, isMultiValue: projectDimensions.isMultiValue }).from(projectDimensions).where(eq(projectDimensions.projectId, projectId)).orderBy(projectDimensions.name, projectDimensions.id);
  const dimensionValues = await tx.select({ id: projectDimensionValues.id, dimensionId: projectDimensionValues.dimensionId, key: projectDimensionValues.key, label: projectDimensionValues.label, lifecycleState: projectDimensionValues.lifecycleState }).from(projectDimensionValues).where(eq(projectDimensionValues.projectId, projectId)).orderBy(projectDimensionValues.sortOrder, projectDimensionValues.id);
  const scopeRevisionIds = hierarchy.items.map(row => row.revisionId);
  const resources = scopeRevisionIds.length ? await tx.select({ scopeItemRevisionId: scopeItemRevisionResourceAssignments.scopeItemRevisionId,
    resourceTypeId: scopeItemRevisionResourceAssignments.resourceTypeId, phaseId: scopeItemRevisionResourceAssignments.phaseId,
    assignmentUnits: scopeItemRevisionResourceAssignments.assignmentUnits }).from(scopeItemRevisionResourceAssignments)
    .where(and(eq(scopeItemRevisionResourceAssignments.projectId, projectId), inArray(scopeItemRevisionResourceAssignments.scopeItemRevisionId, scopeRevisionIds)))
    .orderBy(scopeItemRevisionResourceAssignments.sortOrder, scopeItemRevisionResourceAssignments.id) : [];
  const latest = tx.selectDistinctOn([estimateRevisions.estimateId], { id: estimateRevisions.id, scopeItemId: estimateRevisions.scopeItemId,
    modelVersionId: estimateRevisions.modelVersionId, inputs: estimateRevisions.inputsJson, lifecycleState: estimateRevisions.lifecycleState,
    expectedEffortHours: estimateRevisions.expectedEffortHours, contingencyHours: estimateRevisions.contingencyHours,
    commercialBufferHours: estimateRevisions.commercialBufferHours, quotedEffortHours: estimateRevisions.quotedEffortHours })
    .from(estimateRevisions).where(and(eq(estimateRevisions.projectId, projectId), lte(estimateRevisions.projectSequence, readSequence)))
    .orderBy(estimateRevisions.estimateId, desc(estimateRevisions.projectSequence)).as("export_estimate");
  const currentEstimates = await tx.select({ id: latest.id, scopeItemId: latest.scopeItemId,
    model: calculationModelFamilies.key, calculatorVersion: calculationModelVersions.version, inputs: latest.inputs,
    expectedEffortHours: latest.expectedEffortHours, contingencyHours: latest.contingencyHours,
    commercialBufferHours: latest.commercialBufferHours, quotedEffortHours: latest.quotedEffortHours })
    .from(latest).innerJoin(calculationModelVersions, eq(calculationModelVersions.id, latest.modelVersionId))
    .innerJoin(calculationModelFamilies, eq(calculationModelFamilies.id, calculationModelVersions.familyId))
    .where(eq(latest.lifecycleState, "ACTIVE"));
  const estimateIds = currentEstimates.map(row => row.id);
  const allocations = estimateIds.length ? await tx.select({ estimateRevisionId: phaseAllocations.estimateRevisionId, phaseId: phaseAllocations.phaseId, resolvedHours: phaseAllocations.resolvedHours }).from(phaseAllocations)
    .where(and(eq(phaseAllocations.projectId, projectId), inArray(phaseAllocations.estimateRevisionId, estimateIds)))
    .orderBy(phaseAllocations.sortOrder, phaseAllocations.id) : [];
  const phases = phaseRows.map(row => ({ phaseId: row.phaseId, parentPhaseId: row.parentPhaseId, sortOrder: row.sortOrder, name: row.name,
    phaseCode: row.phaseCode, externalSource: row.externalSource, externalId: row.externalId, startDate: row.startDate, finishDate: row.finishDate,
    workingDurationMinutes: row.workingDurationMinutes, calendarName: row.calendarName, notes: row.notes,
    endsWithMilestone: row.endsWithMilestone, milestoneLabel: row.milestoneLabel }));
  return { project, scope: hierarchy.items, phases, resourceTypes: resourceChoices, departments: departmentChoices, tags: tagChoices, dimensions, dimensionValues, resources,
    estimates: currentEstimates, allocations };
}

export class ProjectExportService {
  constructor(readonly database: ScopeSigmaDatabase,
    private readonly dependencies: { clock: () => Date; applicationRevision?: string } = { clock: () => new Date(), applicationRevision: exportApplicationRevision() }) {}

  async export(projectId: string) {
    const snapshot = await this.database.transaction(tx => readProjectExportSnapshot(tx, projectId),
      { isolationLevel: "repeatable read", accessMode: "read only" });
    const document = mapProjectExport(snapshot, { exportedAt: this.dependencies.clock().toISOString(), applicationRevision: this.dependencies.applicationRevision });
    const warnings = projectTransferExportWarnings(document);
    return { document, warnings };
  }
}
