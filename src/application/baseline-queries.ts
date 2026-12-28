import { vocabularyAtSequence } from "@/application/vocabulary-queries";
import { phaseDto } from "@/application/phase-resolution-queries";
import { resolvePhase, type PhaseResolutionContext } from "@/domain/phases/resolution";
import { demandHours, phaseDemandHours } from "@/domain/resources/demand-context";
import { convertedDepartmentIndex, resolveDepartmentId } from "@/domain/department";
import { and, count, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/application/errors";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import {
  baselineEstimateRevisions, baselinePhaseRevisions, baselines, baselineScopeItemRevisions,
  calculationModelFamilies, calculationModelVersions, changeSets, estimateComponents,
  estimateRevisionLookupVersions, estimateRevisions, lookupSets, lookupSetVersions,
  phaseAllocations, phaseRevisions, projectDimensions, projectDimensionValues, projects,
  resourceTypes, scopeItemRevisionDimensionValues, scopeItemRevisionResourceAssignments,
  scopeItemRevisions, scopeItemRevisionTags, users,
} from "@/db/schema";
import type { BaselineChangeContext, BaselineEstimate, BaselineSnapshot, BaselineSummary, ComparisonMetric } from "@/contracts/baseline-delta";
import { compareBaselines } from "@/domain/delta/compare-baselines";
import type { GroupHistory } from "@/domain/delta/group-trend";


function groupBy<T>(rows: T[], key: (row: T) => string) {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row); const group = grouped.get(id);
    if (group) group.push(row); else grouped.set(id, [row]);
  }
  return grouped;
}

/** Historical reads use sealed memberships and exact owned revisions, never current pointers. */
export class BaselineQueries {
  constructor(readonly database: ScopeSigmaDatabase,
    private readonly snapshotOwner: "self" | "caller" = "self") {}

  async list(projectId: string): Promise<{ project: { id: string; code: string; name: string; changeSequence: number }; baselines: BaselineSummary[] }> {
    if (this.snapshotOwner === "caller") {
      // Recovery already owns an exported snapshot shared with pg_dump. Never end it.
      const settings = await this.database.execute<{ isolation: string; readOnly: string }>(sql`
        select current_setting('transaction_isolation') as isolation,
          current_setting('transaction_read_only') as "readOnly"`);
      if (settings.rows[0]?.isolation !== "repeatable read" || settings.rows[0]?.readOnly !== "on") {
        throw new Error("Caller-owned baseline reads require a read-only REPEATABLE READ transaction.");
      }
      return this.listFromSnapshot(this.database, projectId);
    }
    return this.database.transaction(tx => this.listFromSnapshot(tx, projectId),
      { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  private async listFromSnapshot(tx: ScopeSigmaDatabase | ScopeSigmaTransaction, projectId: string) {
    const [project] = await tx.select({ id: projects.id, code: projects.code,
      name: projects.name, changeSequence: projects.changeSequence }).from(projects).where(eq(projects.id, projectId));
    if (!project) throw new NotFoundError("Project was not found.", { projectId });
    // A transaction owns one connection; issue its queries sequentially.
    const scopeCounts = await tx.select({ baselineId: baselineScopeItemRevisions.baselineId, scopeCount: count(),
        workPackageCount: sql<number>`count(*) filter (where ${scopeItemRevisions.nodeType} = 'WORK_PACKAGE')`.mapWith(Number) })
        .from(baselineScopeItemRevisions).innerJoin(scopeItemRevisions, and(
          eq(scopeItemRevisions.projectId, baselineScopeItemRevisions.projectId), eq(scopeItemRevisions.id, baselineScopeItemRevisions.scopeItemRevisionId)))
        .where(eq(baselineScopeItemRevisions.projectId, projectId)).groupBy(baselineScopeItemRevisions.baselineId);
    const estimateTotals = await tx.select({ baselineId: baselineEstimateRevisions.baselineId, estimateCount: count(),
        expectedEffortHours: sql<string>`sum(${estimateRevisions.expectedEffortHours})::text`,
        contingencyHours: sql<string>`sum(${estimateRevisions.contingencyHours})::text`,
        commercialBufferHours: sql<string>`sum(${estimateRevisions.commercialBufferHours})::text`,
        quotedEffortHours: sql<string>`sum(${estimateRevisions.quotedEffortHours})::text` })
        .from(baselineEstimateRevisions).innerJoin(estimateRevisions, and(
          eq(estimateRevisions.projectId, baselineEstimateRevisions.projectId), eq(estimateRevisions.id, baselineEstimateRevisions.estimateRevisionId)))
        .where(eq(baselineEstimateRevisions.projectId, projectId)).groupBy(baselineEstimateRevisions.baselineId);
    const phaseCounts = await tx.select({ baselineId: baselinePhaseRevisions.baselineId, phaseCount: count() })
        .from(baselinePhaseRevisions).where(eq(baselinePhaseRevisions.projectId, projectId)).groupBy(baselinePhaseRevisions.baselineId);
    const rows = await tx.select({ baseline: baselines, actorName: users.name }).from(baselines)
        .innerJoin(users, eq(users.id, baselines.createdBy)).where(eq(baselines.projectId, projectId))
        .orderBy(desc(baselines.snapshotSequence), baselines.id);
    const scopes = new Map(scopeCounts.map(row => [row.baselineId, row]));
    const estimates = new Map(estimateTotals.map(row => [row.baselineId, row]));
    const phases = new Map(phaseCounts.map(row => [row.baselineId, row.phaseCount]));
    return { project, baselines: rows.map(({ baseline, actorName }) => {
      const totals = estimates.get(baseline.id);
      return { phaseResolutionMode: baseline.phaseResolutionMode, id: baseline.id, projectId, name: baseline.name, versionLabel: baseline.versionLabel,
        snapshotSequence: baseline.snapshotSequence, createdAt: baseline.createdAt.toISOString(), actorName,
        actorAssurance: baseline.actorAssurance, scopeCount: scopes.get(baseline.id)?.scopeCount ?? 0,
        workPackageCount: scopes.get(baseline.id)?.workPackageCount ?? 0, estimateCount: totals?.estimateCount ?? 0,
        phaseCount: phases.get(baseline.id) ?? 0,
        totals: { expectedEffortHours: totals?.expectedEffortHours ?? "0.000000", contingencyHours: totals?.contingencyHours ?? "0.000000",
          commercialBufferHours: totals?.commercialBufferHours ?? "0.000000", quotedEffortHours: totals?.quotedEffortHours ?? "0.000000" } };
    }) };
  }

  /**
   * Every saved baseline's sealed scope membership and stored estimate totals for the group trend (#493), read in one
   * read-only snapshot together with the baseline list, project-scoped throughout. No current pointers, no recalculation.
   */
  async groupHistory(projectId: string): Promise<GroupHistory> {
    const read = async (tx: ScopeSigmaDatabase | ScopeSigmaTransaction): Promise<GroupHistory> => {
      const { baselines: listed } = await this.listFromSnapshot(tx, projectId);
      const scopes = await tx.select({ baselineId: baselineScopeItemRevisions.baselineId, scopeItemId: scopeItemRevisions.scopeItemId,
        nodeType: scopeItemRevisions.nodeType, parentId: scopeItemRevisions.parentScopeItemId, sortOrder: scopeItemRevisions.sortOrder,
        code: scopeItemRevisions.outlineCode, title: scopeItemRevisions.title })
        .from(baselineScopeItemRevisions).innerJoin(scopeItemRevisions, and(eq(scopeItemRevisions.projectId, baselineScopeItemRevisions.projectId),
          eq(scopeItemRevisions.id, baselineScopeItemRevisions.scopeItemRevisionId)))
        .where(eq(baselineScopeItemRevisions.projectId, projectId));
      const estimates = await tx.select({ baselineId: baselineEstimateRevisions.baselineId, scopeItemId: estimateRevisions.scopeItemId,
        expectedEffortHours: estimateRevisions.expectedEffortHours, contingencyHours: estimateRevisions.contingencyHours,
        commercialBufferHours: estimateRevisions.commercialBufferHours, quotedEffortHours: estimateRevisions.quotedEffortHours })
        .from(baselineEstimateRevisions).innerJoin(estimateRevisions, and(eq(estimateRevisions.projectId, baselineEstimateRevisions.projectId),
          eq(estimateRevisions.id, baselineEstimateRevisions.estimateRevisionId)))
        .where(eq(baselineEstimateRevisions.projectId, projectId));
      const totals = new Map(estimates.map(({ baselineId, scopeItemId, ...values }) => [`${baselineId}:${scopeItemId}`, values]));
      return { baselines: listed, items: scopes.map(scope => ({ ...scope, totals: totals.get(`${scope.baselineId}:${scope.scopeItemId}`) ?? null })) };
    };
    if (this.snapshotOwner === "caller") throw new Error("The group history owns its snapshot; recovery reads do not use it.");
    return this.database.transaction(read, { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  async snapshot(projectId: string, baselineId: string): Promise<BaselineSnapshot> {
    const listed = await this.list(projectId);
    const baseline = listed.baselines.find(row => row.id === baselineId);
    if (!baseline) throw new NotFoundError("Baseline was not found in this project.", { projectId, baselineId });
    const [scopes, estimates, phaseRows, changes] = await Promise.all([
      this.database.select({ scope: scopeItemRevisions }).from(baselineScopeItemRevisions)
        .innerJoin(scopeItemRevisions, and(eq(scopeItemRevisions.projectId, baselineScopeItemRevisions.projectId),
          eq(scopeItemRevisions.id, baselineScopeItemRevisions.scopeItemRevisionId)))
        .where(and(eq(baselineScopeItemRevisions.projectId, projectId), eq(baselineScopeItemRevisions.baselineId, baselineId)))
        .orderBy(scopeItemRevisions.sortOrder, scopeItemRevisions.id),
      this.database.select({ estimate: estimateRevisions, model: calculationModelVersions, family: calculationModelFamilies })
        .from(baselineEstimateRevisions).innerJoin(estimateRevisions, and(eq(estimateRevisions.projectId, baselineEstimateRevisions.projectId),
          eq(estimateRevisions.id, baselineEstimateRevisions.estimateRevisionId)))
        .innerJoin(calculationModelVersions, eq(calculationModelVersions.id, estimateRevisions.modelVersionId))
        .innerJoin(calculationModelFamilies, eq(calculationModelFamilies.id, calculationModelVersions.familyId))
        .where(and(eq(baselineEstimateRevisions.projectId, projectId), eq(baselineEstimateRevisions.baselineId, baselineId))),
      this.database.select({ phase: phaseRevisions }).from(baselinePhaseRevisions)
        .innerJoin(phaseRevisions, and(eq(phaseRevisions.projectId, baselinePhaseRevisions.projectId), eq(phaseRevisions.id, baselinePhaseRevisions.phaseRevisionId)))
        .where(and(eq(baselinePhaseRevisions.projectId, projectId), eq(baselinePhaseRevisions.baselineId, baselineId)))
        .orderBy(phaseRevisions.sortOrder, phaseRevisions.id),
      this.changes(projectId, baseline.snapshotSequence),
    ]);
    const scopeIds = scopes.map(row => row.scope.id); const estimateIds = estimates.map(row => row.estimate.id);
    const [tagRows, dimensionRows, resourceRows, components, allocations, lookups] = await Promise.all([
      // Vocabulary is loaded once below; do not repeat its metadata for every membership.
      scopeIds.length ? this.database.select({ revisionId: scopeItemRevisionTags.scopeItemRevisionId, tagId: scopeItemRevisionTags.tagId })
        .from(scopeItemRevisionTags)
        .where(and(eq(scopeItemRevisionTags.projectId, projectId), inArray(scopeItemRevisionTags.scopeItemRevisionId, scopeIds))).orderBy(scopeItemRevisionTags.tagId) : [],
      scopeIds.length ? this.database.select({ revisionId: scopeItemRevisionDimensionValues.scopeItemRevisionId, dimension: projectDimensions, value: projectDimensionValues })
        .from(scopeItemRevisionDimensionValues).innerJoin(projectDimensions, and(eq(projectDimensions.projectId, scopeItemRevisionDimensionValues.projectId), eq(projectDimensions.id, scopeItemRevisionDimensionValues.dimensionId)))
        .innerJoin(projectDimensionValues, and(eq(projectDimensionValues.projectId, scopeItemRevisionDimensionValues.projectId), eq(projectDimensionValues.id, scopeItemRevisionDimensionValues.valueId)))
        .where(and(eq(scopeItemRevisionDimensionValues.projectId, projectId), inArray(scopeItemRevisionDimensionValues.scopeItemRevisionId, scopeIds))).orderBy(projectDimensions.id, projectDimensionValues.id) : [],
      scopeIds.length ? this.database.select({ assignment: scopeItemRevisionResourceAssignments, name: resourceTypes.name, phase: phaseRevisions })
        .from(scopeItemRevisionResourceAssignments).innerJoin(resourceTypes, and(eq(resourceTypes.projectId, scopeItemRevisionResourceAssignments.projectId), eq(resourceTypes.id, scopeItemRevisionResourceAssignments.resourceTypeId)))
        .leftJoin(phaseRevisions, and(eq(phaseRevisions.projectId, scopeItemRevisionResourceAssignments.projectId), eq(phaseRevisions.id, scopeItemRevisionResourceAssignments.phaseRevisionId)))
        .where(and(eq(scopeItemRevisionResourceAssignments.projectId, projectId), inArray(scopeItemRevisionResourceAssignments.scopeItemRevisionId, scopeIds)))
        .orderBy(scopeItemRevisionResourceAssignments.sortOrder, scopeItemRevisionResourceAssignments.id) : [],
      estimateIds.length ? this.database.select().from(estimateComponents).where(and(eq(estimateComponents.projectId, projectId), inArray(estimateComponents.estimateRevisionId, estimateIds)))
        .orderBy(estimateComponents.sortOrder, estimateComponents.componentKey) : [],
      estimateIds.length ? this.database.select({ allocation: phaseAllocations, phase: phaseRevisions }).from(phaseAllocations)
        .leftJoin(phaseRevisions, and(eq(phaseRevisions.projectId, phaseAllocations.projectId), eq(phaseRevisions.id, phaseAllocations.phaseRevisionId)))
        .where(and(eq(phaseAllocations.projectId, projectId), inArray(phaseAllocations.estimateRevisionId, estimateIds)))
        .orderBy(phaseAllocations.sortOrder, phaseAllocations.id) : [],
      estimateIds.length ? this.database.select({ revisionId: estimateRevisionLookupVersions.estimateRevisionId,
        id: lookupSetVersions.id, name: lookupSets.name, version: lookupSetVersions.version })
        .from(estimateRevisionLookupVersions).innerJoin(lookupSetVersions, eq(lookupSetVersions.id, estimateRevisionLookupVersions.lookupSetVersionId))
        .innerJoin(lookupSets, eq(lookupSets.id, lookupSetVersions.lookupSetId))
        .where(and(eq(estimateRevisionLookupVersions.projectId, projectId), inArray(estimateRevisionLookupVersions.estimateRevisionId, estimateIds))).orderBy(lookupSetVersions.id) : [],
    ]);
    const vocabulary = await vocabularyAtSequence(this.database, projectId, baseline.snapshotSequence);
    const vocabularyTags = new Map(vocabulary.tags.map(row => [row.id, row]));
    const vocabularyValues = new Map(vocabulary.dimensionValues.map(row => [row.id, row]));
    const vocabularyResources = new Map(vocabulary.resourceTypes.map(row => [row.id, row]));
    const convertedDepartments = convertedDepartmentIndex(vocabulary.departments);
    const departmentNames = new Map(vocabulary.departments.map(row => [row.id, row.name]));
    const capturedPhases = new Map(phaseRows.map(({ phase }) => [phase.phaseId, phaseDto(phase)]));
    const savedPhases = new Map([...resourceRows.flatMap(({ phase }) => phase ? [phase] : []), ...allocations.flatMap(({ phase }) => phase ? [phase] : [])].map(phase => [phase.id, phaseDto(phase)]));
    const context: PhaseResolutionContext = baseline.phaseResolutionMode === "CAPTURED_PHASE"
      ? { mode: "CAPTURED_PHASE", phases: capturedPhases } : { mode: "LEGACY_PINNED", revisions: savedPhases };
    const effective = (phaseId: string, pin: string) => resolvePhase(context, phaseId, pin);
    const tagMap = groupBy(tagRows, row => row.revisionId); const dimensionMap = groupBy(dimensionRows, row => row.revisionId);
    const resourceMap = groupBy(resourceRows, row => row.assignment.scopeItemRevisionId);
    const componentMap = groupBy(components, row => row.estimateRevisionId);
    const allocationMap = groupBy(allocations, row => row.allocation.estimateRevisionId);
    const lookupMap = groupBy(lookups, row => row.revisionId);
    const estimateMap = new Map<string, BaselineEstimate>(estimates.map(({ estimate, model, family }) => [estimate.scopeItemId, {
      id: estimate.estimateId, revisionId: estimate.id, revisionNumber: estimate.revisionNumber, projectSequence: estimate.projectSequence,
      changeSetId: estimate.changeSetId, modelVersionId: estimate.modelVersionId, modelFamilyKey: family.key,
      modelName: family.name, modelVersion: model.version, inputs: estimate.inputsJson, overrideSummary: estimate.overrideSummary,
      expectedEffortHours: estimate.expectedEffortHours, contingencyHours: estimate.contingencyHours,
      commercialBufferHours: estimate.commercialBufferHours, quotedEffortHours: estimate.quotedEffortHours,
      lookups: (lookupMap.get(estimate.id) ?? []).map(({ id, name, version }) => ({ id, name, version })),
      components: (componentMap.get(estimate.id) ?? []).map(row => ({ key: row.componentKey, label: row.label, category: row.metricCategory,
        hours: row.hours, sourceKind: row.sourceKind, isOverridden: row.isOverridden, overrideReason: row.overrideReason, trace: row.traceJson })),
      allocations: (allocationMap.get(estimate.id) ?? []).map(({ allocation }) => {
        const category = model.componentManifestJson.allocationTargets.find(target => target.key === allocation.allocationTargetKey)?.metricCategory;
        if (!category || category === "COMMERCIAL_BUFFER") throw new ValidationError("A baseline contains an invalid phase allocation target.", { baselineId, estimateRevisionId: estimate.id });
        return { target: allocation.allocationTargetKey, category, hours: allocation.resolvedHours,
          basisType: allocation.basisType, basisValue: allocation.basisValue, savedPhaseRevisionId: allocation.phaseRevisionId, phase: effective(allocation.phaseId, allocation.phaseRevisionId) };
      }),
    }]));
    return { project: { id: listed.project.id, code: listed.project.code, name: listed.project.name }, baseline,
      vocabulary: { tags: vocabulary.tags.map(({ id, category, name }) => ({ id, category, name })), dimensionValues: vocabulary.dimensionValues.map(({ id, label }) => ({ id, label })), resourceTypes: vocabulary.resourceTypes.map(({ id, name }) => ({ id, name })), departments: vocabulary.departments.map(({ id, name }) => ({ id, name })) }, phases: phaseRows.map(({ phase }) => phaseDto(phase)), changes,
      items: scopes.map(({ scope }) => { const departmentId = resolveDepartmentId(scope, convertedDepartments); return { id: scope.scopeItemId, revisionId: scope.id, revisionNumber: scope.revisionNumber,
        projectSequence: scope.projectSequence, changeSetId: scope.changeSetId, nodeType: scope.nodeType, parentId: scope.parentScopeItemId,
        sortOrder: scope.sortOrder, code: scope.outlineCode, title: scope.title, description: scope.description,
        departmentId, contractType: scope.contractType, discipline: departmentId ? departmentNames.get(departmentId) ?? null : null, status: scope.statusCode,
        tags: (tagMap.get(scope.id) ?? []).map(({ tagId }) => {
          const tag = vocabularyTags.get(tagId)!;
          return { id: tagId, category: tag.category, name: tag.name };
        }),
        dimensions: (dimensionMap.get(scope.id) ?? []).map(({ dimension, value }) => ({ id: dimension.id, key: dimension.key,
          name: dimension.name, valueId: value.id, valueKey: value.key, label: vocabularyValues.get(value.id)!.label })),
        resources: (resourceMap.get(scope.id) ?? []).map(({ assignment }) => {
          const phase = assignment.phaseId && assignment.phaseRevisionId ? effective(assignment.phaseId, assignment.phaseRevisionId) : null;
          return { resourceTypeId: assignment.resourceTypeId, name: vocabularyResources.get(assignment.resourceTypeId)!.name, assignmentUnits: assignment.assignmentUnits,
            savedPhaseRevisionId: assignment.phaseRevisionId, phase,
            resourceDemandHours: baseline.phaseResolutionMode === "LEGACY_PINNED"
              ? demandHours(assignment.assignmentUnits, phase?.workingDurationMinutes ?? null)
              : phaseDemandHours(assignment.assignmentUnits, phase) };
        }), estimate: estimateMap.get(scope.scopeItemId) ?? null }; }),
    };
  }

  async compare(projectId: string, baselineAId: string, baselineBId: string, metric: ComparisonMetric = "EXPECTED_EFFORT") {
    const [a, b] = await Promise.all([this.snapshot(projectId, baselineAId), this.snapshot(projectId, baselineBId)]);
    return compareBaselines(a, b, metric);
  }

  private async changes(projectId: string, sequence: number): Promise<BaselineChangeContext[]> {
    const [scopes, estimates, phases] = await Promise.all([
      this.database.select({ change: changeSets, sequence: scopeItemRevisions.projectSequence, scopeItemId: scopeItemRevisions.scopeItemId })
        .from(scopeItemRevisions).innerJoin(changeSets, and(eq(changeSets.projectId, scopeItemRevisions.projectId), eq(changeSets.id, scopeItemRevisions.changeSetId)))
        .where(and(eq(scopeItemRevisions.projectId, projectId), lte(scopeItemRevisions.projectSequence, sequence))),
      this.database.select({ change: changeSets, sequence: estimateRevisions.projectSequence, scopeItemId: estimateRevisions.scopeItemId })
        .from(estimateRevisions).innerJoin(changeSets, and(eq(changeSets.projectId, estimateRevisions.projectId), eq(changeSets.id, estimateRevisions.changeSetId)))
        .where(and(eq(estimateRevisions.projectId, projectId), lte(estimateRevisions.projectSequence, sequence))),
      this.database.select({ change: changeSets, sequence: phaseRevisions.projectSequence, phaseId: phaseRevisions.phaseId })
        .from(phaseRevisions).innerJoin(changeSets, and(eq(changeSets.projectId, phaseRevisions.projectId), eq(changeSets.id, phaseRevisions.changeSetId)))
        .where(and(eq(phaseRevisions.projectId, projectId), lte(phaseRevisions.projectSequence, sequence))),
    ]);
    return [...scopes, ...estimates, ...phases].map(row => ({ changeSetId: row.change.id, code: row.change.code,
      reasonCode: row.change.reasonCode, internalReason: row.change.internalReason, customerExplanation: row.change.customerExplanation,
      sourceType: row.change.sourceType, sourceReference: row.change.sourceReference, sequence: row.sequence,
      scopeItemId: "scopeItemId" in row ? row.scopeItemId : null, phaseId: "phaseId" in row ? row.phaseId : null,
    })).sort((a, b) => a.sequence - b.sequence || a.changeSetId.localeCompare(b.changeSetId));
  }
}
