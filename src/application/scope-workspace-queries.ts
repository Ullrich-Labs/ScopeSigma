import { latestTemplateRevision, localAccess, visibleProjectRole, visibleProjectsWhere, type Access } from "./project-access";
import { vocabularyAtSequence } from "@/application/vocabulary-queries";
import { billingPackagesAtSequence } from "@/application/billing-package-queries";
import { effectiveBillingPackages } from "@/domain/billing-packages";
import { phasesAtSequence, phaseDto } from "@/application/phase-resolution-queries";
import { resolvePhase } from "@/domain/phases/resolution";
import { phaseDemandHours } from "@/domain/resources/demand-context";
import { and, desc, eq, inArray, lte, max, sql } from "drizzle-orm";
import { HierarchyQueries } from "@/application/hierarchy-queries";
import { NotFoundError } from "@/application/errors";
import type { ScopeSigmaDatabase } from "@/db/client";
import {
  baselineScopeItemRevisions, baselines, calculationModelFamilies, calculationModelVersions,
  changeSets, estimateComponents, estimateRevisionLookupVersions, estimateRevisions,
  lookupSets, lookupSetVersions, phaseAllocations, projectDimensions,
  projectDimensionValues, projects, projectTemplateRevisions, resourceTypes, scopeItemRevisions,
  scopeItemRevisionResourceAssignments, tags, users,
} from "@/db/schema";
import { HISTORY_LIMITS, type ScopeItemDetail, type ScopeWorkspace, type WorkspaceAllocation } from "@/contracts/scope-workspace";
import { scopeHistory } from "@/application/scope-history-queries";


function warnings(values: unknown[]): Array<{ code: string; message: string }> {
  return values.map(value => {
    const warning = value && typeof value === "object" ? value as Record<string, unknown> : {};
    return { code: typeof warning.code === "string" ? warning.code : "CALCULATION_WARNING",
      message: typeof warning.message === "string" ? warning.message : String(value) };
  });
}

// Pin once, then select immutable revisions at or before that sequence and
// associations owned by those exact revisions. READ COMMITTED alone is insufficient.
export class ScopeWorkspaceQueries {
  constructor(readonly database: ScopeSigmaDatabase, readonly afterSequencePinned?: (sequence: number) => Promise<void>) {}

  async projects(access: Access = localAccess) {
    return this.database.select({ id: projects.id, code: projects.code, name: projects.name, hidden: projects.hidden,
      status: projects.status, changeSequence: projects.changeSequence,
      templateRevisionId: latestTemplateRevision<string>(projectTemplateRevisions.id),
      isTemplate: sql<boolean>`coalesce(${latestTemplateRevision<boolean>(projectTemplateRevisions.isTemplate)}, false)`,
      ...(access.mode === "entra" ? { role: visibleProjectRole(access) } : {}),
    }).from(projects).where(visibleProjectsWhere(access)).orderBy(projects.code, projects.id);
  }

  private async changes(projectId: string, ids: string[]) {
    const rows = ids.length ? await this.database.select({ change: changeSets, actorName: users.name })
      .from(changeSets).innerJoin(users, eq(users.id, changeSets.createdBy))
      .where(and(eq(changeSets.projectId, projectId), inArray(changeSets.id, ids))) : [];
    return new Map(rows.map(({ change, actorName }) => [change.id, {
      changeSetId: change.id, code: change.code, reason: change.reasonCode,
      explanation: change.internalReason, sourceType: change.sourceType, sourceReference: change.sourceReference,
      actorName, at: change.createdAt.toISOString(),
    }]));
  }

  private async actors(ids: string[]) {
    const rows = ids.length ? await this.database.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...new Set(ids)])) : [];
    return new Map(rows.map(row => [row.id, row.name]));
  }

  async snapshot(projectId: string, requestedSequence?: number): Promise<ScopeWorkspace> {
    const hierarchy = await new HierarchyQueries(this.database).atSequence(projectId, requestedSequence);
    const sequence = hierarchy.sequence;
    await this.afterSequencePinned?.(sequence);
    const phaseRows = await phasesAtSequence(this.database, projectId, sequence);
    const phaseMap = new Map(phaseRows.map(row => [row.phaseId, phaseDto(row)]));
    const effective = (phaseId: string, savedPin: string) => resolvePhase({ mode: "WORKING", phases: phaseMap }, phaseId, savedPin);
    const scopeIds = hierarchy.items.map(item => item.revisionId);
    const latest = this.database.select({ estimateId: estimateRevisions.estimateId,
      sequence: max(estimateRevisions.projectSequence).mapWith(Number).as("latest_sequence") })
      .from(estimateRevisions).where(and(eq(estimateRevisions.projectId, projectId), lte(estimateRevisions.projectSequence, sequence)))
      .groupBy(estimateRevisions.estimateId).as("workspace_estimate");
    const [projectRows, estimateRows, scopeRows, tagRows, dimensionRows, resourceRows] = await Promise.all([
      this.database.select({ id: projects.id, code: projects.code, name: projects.name, hidden: projects.hidden, status: projects.status,
        changeSequence: projects.changeSequence }).from(projects).where(eq(projects.id, projectId)),
      this.database.select({ id: estimateRevisions.id, estimateId: estimateRevisions.estimateId,
        scopeItemId: estimateRevisions.scopeItemId, revisionNumber: estimateRevisions.revisionNumber,
        projectSequence: estimateRevisions.projectSequence, changeSetId: estimateRevisions.changeSetId, createdBy: estimateRevisions.createdBy, createdAt: estimateRevisions.createdAt,
        expectedEffortHours: estimateRevisions.expectedEffortHours, contingencyHours: estimateRevisions.contingencyHours,
        commercialBufferHours: estimateRevisions.commercialBufferHours, quotedEffortHours: estimateRevisions.quotedEffortHours,
        warningsJson: estimateRevisions.warningsJson, overrideSummary: estimateRevisions.overrideSummary,
        modelName: calculationModelFamilies.name, modelVersion: calculationModelVersions.version,
        modelFamilyKey: calculationModelFamilies.key, inputs: estimateRevisions.inputsJson, trace: estimateRevisions.calculationTraceJson })
        .from(estimateRevisions).innerJoin(latest, and(eq(estimateRevisions.estimateId, latest.estimateId), eq(estimateRevisions.projectSequence, latest.sequence)))
        .innerJoin(calculationModelVersions, eq(calculationModelVersions.id, estimateRevisions.modelVersionId))
        .innerJoin(calculationModelFamilies, eq(calculationModelFamilies.id, calculationModelVersions.familyId))
        .where(and(eq(estimateRevisions.projectId, projectId), eq(estimateRevisions.lifecycleState, "ACTIVE"))),
      scopeIds.length ? this.database.select({ id: scopeItemRevisions.id, changeSetId: scopeItemRevisions.changeSetId, createdBy: scopeItemRevisions.createdBy, createdAt: scopeItemRevisions.createdAt })
        .from(scopeItemRevisions).where(and(eq(scopeItemRevisions.projectId, projectId), inArray(scopeItemRevisions.id, scopeIds))) : Promise.resolve([]),
      this.database.select().from(tags).where(eq(tags.projectId, projectId)),
      this.database.select({ value: projectDimensionValues, dimension: projectDimensions }).from(projectDimensionValues)
        .innerJoin(projectDimensions, and(eq(projectDimensions.projectId, projectDimensionValues.projectId), eq(projectDimensions.id, projectDimensionValues.dimensionId)))
        .where(eq(projectDimensionValues.projectId, projectId)),
      scopeIds.length ? this.database.select({ assignment: scopeItemRevisionResourceAssignments, name: resourceTypes.name })
        .from(scopeItemRevisionResourceAssignments).innerJoin(resourceTypes, and(eq(resourceTypes.projectId, scopeItemRevisionResourceAssignments.projectId), eq(resourceTypes.id, scopeItemRevisionResourceAssignments.resourceTypeId)))
        .where(and(eq(scopeItemRevisionResourceAssignments.projectId, projectId), inArray(scopeItemRevisionResourceAssignments.scopeItemRevisionId, scopeIds))) : Promise.resolve([]),
    ]);
    const estimateIds = estimateRows.map(row => row.id);
    const [allocationRows, changes, actors, componentRows, lookupRows] = await Promise.all([
      estimateIds.length ? this.database.select({ allocation: phaseAllocations }).from(phaseAllocations)
        .where(and(eq(phaseAllocations.projectId, projectId), inArray(phaseAllocations.estimateRevisionId, estimateIds))).orderBy(phaseAllocations.sortOrder) : Promise.resolve([]),
      this.changes(projectId, [...new Set([...scopeRows.map(row => row.changeSetId), ...estimateRows.map(row => row.changeSetId), ...phaseRows.map(row => row.changeSetId)])]),
      this.actors([...scopeRows, ...estimateRows, ...phaseRows].map(row => row.createdBy)),
      estimateIds.length ? this.database.select({ revisionId: estimateComponents.estimateRevisionId, key: estimateComponents.componentKey,
        label: estimateComponents.label, hours: estimateComponents.hours }).from(estimateComponents)
        .where(and(eq(estimateComponents.projectId, projectId), inArray(estimateComponents.estimateRevisionId, estimateIds)))
        .orderBy(estimateComponents.sortOrder) : Promise.resolve([]),
      estimateIds.length ? this.database.select({ revisionId: estimateRevisionLookupVersions.estimateRevisionId,
        id: lookupSetVersions.id, name: lookupSets.name, version: lookupSetVersions.version })
        .from(estimateRevisionLookupVersions).innerJoin(lookupSetVersions, eq(lookupSetVersions.id, estimateRevisionLookupVersions.lookupSetVersionId))
        .innerJoin(lookupSets, eq(lookupSets.id, lookupSetVersions.lookupSetId))
        .where(and(eq(estimateRevisionLookupVersions.projectId, projectId), inArray(estimateRevisionLookupVersions.estimateRevisionId, estimateIds)))
        .orderBy(lookupSets.key, lookupSetVersions.version) : Promise.resolve([]),
    ]);
    for (const row of phaseRows) phaseMap.get(row.phaseId)!.change = { ...changes.get(row.changeSetId)!,
      sequence: row.projectSequence, actorName: actors.get(row.createdBy)!, at: row.createdAt.toISOString() };
    const componentsByRevision = new Map<string, typeof componentRows>();
    for (const row of componentRows) { const list = componentsByRevision.get(row.revisionId) ?? []; list.push(row); componentsByRevision.set(row.revisionId, list); }
    const lookupsByRevision = new Map<string, typeof lookupRows>();
    for (const row of lookupRows) { const list = lookupsByRevision.get(row.revisionId) ?? []; list.push(row); lookupsByRevision.set(row.revisionId, list); }
    const vocabulary = await vocabularyAtSequence(this.database, projectId, sequence);
    const billingEntries = new Map((await billingPackagesAtSequence(this.database, projectId, sequence)).map(row => [row.id, row]));
    const effectiveBilling = effectiveBillingPackages(hierarchy.items.map(item => ({ id: item.scopeItemId, parentId: item.parentScopeItemId, billingPackageId: item.billingPackageId })));
    const billingPackageOf = (id: string) => {
      const effective = effectiveBilling.get(id), entry = effective?.billingPackageId ? billingEntries.get(effective.billingPackageId) : undefined;
      return entry ? { id: entry.id, code: entry.code, name: entry.name, inherited: effective!.inherited, retired: entry.lifecycleState === "RETIRED" } : null;
    };
    const vocabularyTags = new Map(vocabulary.tags.map(row => [row.id, row]));
    const vocabularyValues = new Map(vocabulary.dimensionValues.map(row => [row.id, row]));
    const vocabularyResources = new Map(vocabulary.resourceTypes.map(row => [row.id, row]));
    const vocabularyDepartments = new Map(vocabulary.departments.map(row => [row.id, row]));
    const tagMap = new Map(tagRows.filter(row => vocabularyTags.has(row.id)).map(row => [row.id, { id: row.id, category: row.category, name: vocabularyTags.get(row.id)!.name, lifecycleState: vocabularyTags.get(row.id)!.lifecycleState }]));
    const dimensionMap = new Map(dimensionRows.filter(({ value }) => vocabularyValues.has(value.id)).map(({ value, dimension }) => [value.id,
      { id: dimension.id, key: dimension.key, name: dimension.name, valueId: value.id, valueKey: value.key, label: vocabularyValues.get(value.id)!.label, lifecycleState: vocabularyValues.get(value.id)!.lifecycleState }]));
    const scopeMap = new Map(scopeRows.map(row => [row.id, row]));
    const estimateMap = new Map(estimateRows.map(row => [row.scopeItemId, row]));
    const resourceMap = new Map<string, ScopeWorkspace["items"][number]["resources"]>();
    for (const { assignment } of resourceRows) {
      const phase = assignment.phaseId && assignment.phaseRevisionId ? effective(assignment.phaseId, assignment.phaseRevisionId) : null;
      const resources = resourceMap.get(assignment.scopeItemRevisionId) ?? [];
      resources.push({ resourceTypeId: assignment.resourceTypeId, name: vocabularyResources.get(assignment.resourceTypeId)!.name, lifecycleState: vocabularyResources.get(assignment.resourceTypeId)!.lifecycleState, assignmentUnits: assignment.assignmentUnits,
        savedPhaseRevisionId: assignment.phaseRevisionId, phase, resourceDemandHours: phaseDemandHours(assignment.assignmentUnits, phase) });
      resourceMap.set(assignment.scopeItemRevisionId, resources);
    }
    const allocationMap = new Map<string, WorkspaceAllocation[]>();
    for (const { allocation } of allocationRows) {
      const allocations = allocationMap.get(allocation.estimateRevisionId) ?? [];
      allocations.push({ target: allocation.allocationTargetKey, hours: allocation.resolvedHours, savedPhaseRevisionId: allocation.phaseRevisionId, phase: effective(allocation.phaseId, allocation.phaseRevisionId) });
      allocationMap.set(allocation.estimateRevisionId, allocations);
    }
    const items = hierarchy.items.map(item => {
      const estimate = estimateMap.get(item.scopeItemId);
      const latestChange = estimate && estimate.projectSequence > item.projectSequence ? estimate : { ...scopeMap.get(item.revisionId)!, projectSequence: item.projectSequence };
      return {
        id: item.scopeItemId, revisionId: item.revisionId, revisionNumber: item.revisionNumber, projectSequence: item.projectSequence,
        nodeType: item.nodeType, parentId: item.parentScopeItemId, sortOrder: item.sortOrder, code: item.outlineCode,
        title: item.title, description: item.description,
        departmentId: item.departmentId, discipline: item.departmentId ? vocabularyDepartments.get(item.departmentId)?.name ?? null : null, actualEffortHours: item.actualEffortHours, completionPercent: item.completionPercent, contractType: item.contractType, status: item.statusCode,
        billingPackageId: item.billingPackageId, billingPackage: billingPackageOf(item.scopeItemId),
        tags: item.tagIds.map(id => tagMap.get(id)!), dimensions: item.dimensionValues.map(value => dimensionMap.get(value.valueId)!),
        resources: (resourceMap.get(item.revisionId) ?? []).sort((a, b) => a.name.localeCompare(b.name)),
        estimate: estimate ? { id: estimate.estimateId, revisionId: estimate.id, revisionNumber: estimate.revisionNumber,
          projectSequence: estimate.projectSequence, modelName: estimate.modelName, modelVersion: estimate.modelVersion,
          modelFamilyKey: estimate.modelFamilyKey, review: { inputs: estimate.inputs, trace: estimate.trace,
            components: (componentsByRevision.get(estimate.id) ?? []).map(({ key, label, hours }) => ({ key, label, hours })),
            lookups: (lookupsByRevision.get(estimate.id) ?? []).map(({ id, name, version }) => ({ id, name, version })) },
          expectedEffortHours: estimate.expectedEffortHours, contingencyHours: estimate.contingencyHours,
          commercialBufferHours: estimate.commercialBufferHours, quotedEffortHours: estimate.quotedEffortHours,
          warnings: warnings(estimate.warningsJson), overrideSummary: estimate.overrideSummary,
          allocations: allocationMap.get(estimate.id) ?? [] } : null,
        lastChange: { ...changes.get(latestChange.changeSetId)!, sequence: latestChange.projectSequence, actorName: actors.get(latestChange.createdBy)!, at: latestChange.createdAt.toISOString() },
      };
    });
    return { project: { ...projectRows[0]!, changeSequence: sequence }, sequence, items,
      ...(requestedSequence !== undefined ? { historicalPhaseNotice: "Historical working demand is re-resolved using phase context at this sequence and may differ from what appeared before the phase-resolution upgrade. Baselines remain the formal historical record." } : {}) };
  }

  async detail(projectId: string, itemId: string, sequence: number): Promise<ScopeItemDetail> {
    const snapshot = await this.snapshot(projectId, sequence);
    const item = snapshot.items.find(item => item.id === itemId);
    if (!item) throw new NotFoundError("Scope item was not found in this project snapshot.");
    const [history, selectedEstimates, baselineRows] = await Promise.all([
      scopeHistory(this.database, projectId, itemId, sequence),
      item.estimate ? this.database.select().from(estimateRevisions)
        .where(and(eq(estimateRevisions.projectId, projectId), eq(estimateRevisions.id, item.estimate.revisionId),
          eq(estimateRevisions.scopeItemId, itemId), lte(estimateRevisions.projectSequence, sequence))) : Promise.resolve([]),
      this.database.select({ baseline: baselines, revisionId: baselineScopeItemRevisions.scopeItemRevisionId }).from(baselineScopeItemRevisions)
        .innerJoin(baselines, and(eq(baselines.projectId, baselineScopeItemRevisions.projectId), eq(baselines.id, baselineScopeItemRevisions.baselineId)))
        .where(and(eq(baselineScopeItemRevisions.projectId, projectId), eq(baselineScopeItemRevisions.scopeItemId, itemId), lte(baselines.snapshotSequence, sequence)))
        .orderBy(desc(baselines.snapshotSequence)).limit(HISTORY_LIMITS.baselines + 1),
    ]);
    let calculation: ScopeItemDetail["calculation"] = null;
    const selectedEstimate = selectedEstimates[0];
    if (selectedEstimate) {
      const revisionId = selectedEstimate.id;
      const [components, lookups, models] = await Promise.all([
        this.database.select().from(estimateComponents).where(and(eq(estimateComponents.projectId, projectId), eq(estimateComponents.estimateRevisionId, revisionId))).orderBy(estimateComponents.sortOrder),
        this.database.select({ id: lookupSetVersions.id, name: lookupSets.name, version: lookupSetVersions.version })
          .from(estimateRevisionLookupVersions).innerJoin(lookupSetVersions, eq(lookupSetVersions.id, estimateRevisionLookupVersions.lookupSetVersionId))
          .innerJoin(lookupSets, eq(lookupSets.id, lookupSetVersions.lookupSetId))
          .where(and(eq(estimateRevisionLookupVersions.projectId, projectId), eq(estimateRevisionLookupVersions.estimateRevisionId, revisionId))),
        this.database.select({ rounding: calculationModelVersions.roundingManifestJson }).from(calculationModelVersions).where(eq(calculationModelVersions.id, selectedEstimate.modelVersionId)),
      ]);
      calculation = { inputs: selectedEstimate.inputsJson, trace: selectedEstimate.calculationTraceJson,
        rounding: models[0]!.rounding, lookups, components: components.map(row => ({ key: row.componentKey,
          label: row.label, category: row.metricCategory, hours: row.hours, source: row.sourceKind,
          overrideReason: row.overrideReason, trace: row.traceJson })) };
    }
    return { projectId, sequence, item, calculation,
      ...history,
      baselinesWindow: { limit: HISTORY_LIMITS.baselines, hasMore: baselineRows.length > HISTORY_LIMITS.baselines },
      baselines: baselineRows.slice(0, HISTORY_LIMITS.baselines).map(({ baseline, revisionId }) => ({ id: baseline.id, name: baseline.name,
        versionLabel: baseline.versionLabel, sequence: baseline.snapshotSequence, scopeRevisionId: revisionId })),
    };
  }
}
