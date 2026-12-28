import { decimal } from "@/domain/decimal";
import { readProductiveHoursSetting } from "@/application/staffing-setting-service";
import { readWeeklyHoursSetting } from "@/application/weekly-hours-service";
import { readBillingPackages } from "@/application/billing-package-queries";
import { eligibleForManualEdits } from "@/application/manual-change-set";
import { and, desc, eq, inArray, lte } from "drizzle-orm";
import { ScopeWorkspaceQueries } from "@/application/scope-workspace-queries";
import { admittedManagedLookups, managedModelAdmission } from "@/application/legacy-definitions";
import { NotFoundError } from "@/application/errors";
import type { EditingPhase, EditingRetirementPreview, EditingSnapshot } from "@/contracts/editing";
import type { ScopeSigmaDatabase } from "@/db/client";
import {
  calculationModelFamilies, calculationModelVersions, changeReasonCodes, changeSets,
  estimateRevisions, lookupSets, lookupSetVersions, phaseAllocations, phaseRevisions,
  departments, projectDimensions, projectDimensionValues, resourceTypes, scopeItemRevisionResourceAssignments, tags,
} from "@/db/schema";

/** Immutable revisions and revision-owned children all follow one pinned sequence. */
export class EditingQueries {
  constructor(readonly database: ScopeSigmaDatabase, readonly afterSequencePinned?: (sequence: number) => Promise<void>) {}

  async snapshot(projectId: string): Promise<EditingSnapshot> {
    const workspace = await new ScopeWorkspaceQueries(this.database).snapshot(projectId);
    await this.afterSequencePinned?.(workspace.sequence);
    const scopeIds = workspace.items.map(item => item.revisionId);
    const estimateIds = workspace.items.flatMap(item => item.estimate ? [item.estimate.revisionId] : []);
    const [resourceRows, estimateRows, allocationRows, phaseRows, tagRows, dimensionRows, valueRows, resourceChoices, departmentRows, changes, modelRows, lookupRows] = await Promise.all([
      scopeIds.length ? this.database.select().from(scopeItemRevisionResourceAssignments)
        .where(and(eq(scopeItemRevisionResourceAssignments.projectId, projectId), inArray(scopeItemRevisionResourceAssignments.scopeItemRevisionId, scopeIds)))
        .orderBy(scopeItemRevisionResourceAssignments.sortOrder) : Promise.resolve([]),
      estimateIds.length ? this.database.select().from(estimateRevisions)
        .where(and(eq(estimateRevisions.projectId, projectId), inArray(estimateRevisions.id, estimateIds))) : Promise.resolve([]),
      estimateIds.length ? this.database.select().from(phaseAllocations)
        .where(and(eq(phaseAllocations.projectId, projectId), inArray(phaseAllocations.estimateRevisionId, estimateIds)))
        .orderBy(phaseAllocations.sortOrder) : Promise.resolve([]),
      this.database.select().from(phaseRevisions).where(and(eq(phaseRevisions.projectId, projectId), lte(phaseRevisions.projectSequence, workspace.sequence)))
        .orderBy(desc(phaseRevisions.projectSequence)),
      this.database.select({ id: tags.id, category: tags.category, name: tags.name, lifecycleState: tags.lifecycleState, currentRevisionId: tags.currentRevisionId }).from(tags).where(eq(tags.projectId, projectId)).orderBy(tags.category, tags.name),
      this.database.select().from(projectDimensions).where(eq(projectDimensions.projectId, projectId)).orderBy(projectDimensions.name),
      this.database.select().from(projectDimensionValues).where(eq(projectDimensionValues.projectId, projectId)).orderBy(projectDimensionValues.sortOrder),
      this.database.select({ id: resourceTypes.id, key: resourceTypes.key, name: resourceTypes.name, sortOrder: resourceTypes.sortOrder, lifecycleState: resourceTypes.lifecycleState, currentRevisionId: resourceTypes.currentRevisionId })
        .from(resourceTypes).where(eq(resourceTypes.projectId, projectId)).orderBy(resourceTypes.sortOrder),
      this.database.select({ id: departments.id, name: departments.name, sortOrder: departments.sortOrder, lifecycleState: departments.lifecycleState, currentRevisionId: departments.currentRevisionId })
        .from(departments).where(eq(departments.projectId, projectId)).orderBy(departments.sortOrder, departments.id),
      this.database.select({ id: changeSets.id, code: changeSets.code, reasonCode: changeSets.reasonCode, internalReason: changeSets.internalReason })
        .from(changeSets).where(and(eq(changeSets.projectId, projectId), lte(changeSets.createdSequence, workspace.sequence), eligibleForManualEdits()))
        .orderBy(desc(changeSets.createdSequence)),
      this.database.select({ model: calculationModelVersions, family: calculationModelFamilies }).from(calculationModelVersions)
        .innerJoin(calculationModelFamilies, eq(calculationModelFamilies.id, calculationModelVersions.familyId))
        .where(inArray(calculationModelVersions.status, ["PUBLISHED", "RETIRED"])).orderBy(calculationModelFamilies.name, calculationModelVersions.version),
      this.database.select({ id: lookupSetVersions.id, key: lookupSets.key, name: lookupSets.name, version: lookupSetVersions.version })
        .from(lookupSetVersions).innerJoin(lookupSets, eq(lookupSets.id, lookupSetVersions.lookupSetId))
        .where(eq(lookupSetVersions.status, "PUBLISHED")).orderBy(lookupSets.key, lookupSetVersions.version),
    ]);
    const lookups = await admittedManagedLookups(this.database, lookupRows);
    const staffing = await readProductiveHoursSetting(this.database, projectId, workspace.sequence);
    const weekly = await readWeeklyHoursSetting(this.database, projectId, workspace.sequence);
    const pinnedModels = new Set(estimateRows.map(row => row.modelVersionId));
    const models: EditingSnapshot["models"] = [];
    for (const { model, family } of modelRows) {
      const admission = await managedModelAdmission(this.database, model.id, family.key, lookups);
      const editable = admission.offered;
      if (!admission.maintained && !pinnedModels.has(model.id)) continue;
      const lookupSetVersionIds = family.key === "legacy_psp" ? lookups.map(row => row.id) : [];
      models.push({ configuredDefinition: model.configuredDefinitionJson ?? undefined, id: model.id, familyKey: family.key, name: model.configuredDefinitionJson?.name ?? family.name, version: model.version, editable,
        inputSchema: model.inputSchemaJson, allocationTargets: model.componentManifestJson.allocationTargets, lookupSetVersionIds });
    }
    const latestPhase = new Map<string, string>();
    for (const phase of phaseRows) if (!latestPhase.has(phase.phaseId)) latestPhase.set(phase.phaseId, phase.id);
    const pinnedPhaseIds = new Set([...resourceRows.flatMap(row => row.phaseRevisionId ? [row.phaseRevisionId] : []), ...allocationRows.map(row => row.phaseRevisionId)]);
    const effectiveRevision = (id: string) => { const revision = latestPhase.get(id); if (!revision) throw new Error("Phase resolution integrity error: missing observed phase."); return revision; };
    const isCurrent = (row: typeof phaseRevisions.$inferSelect) => row.lifecycleState === "ACTIVE" && latestPhase.get(row.phaseId) === row.id;
    const phases: EditingPhase[] = phaseRows.filter(row => isCurrent(row) || pinnedPhaseIds.has(row.id)).map(row => ({
      id: row.phaseId, revisionId: row.id, revisionNumber: row.revisionNumber, isCurrent: isCurrent(row),
      values: { parentPhaseId: row.parentPhaseId, phaseCode: row.phaseCode, name: row.name, sortOrder: row.sortOrder,
        startDate: row.startDate, finishDate: row.finishDate, workingDurationMinutes: row.workingDurationMinutes,
        calendarName: row.calendarName, notes: row.notes, endsWithMilestone: row.endsWithMilestone, milestoneLabel: row.milestoneLabel },
    })).sort((a, b) => a.values.sortOrder - b.values.sortOrder || b.revisionNumber - a.revisionNumber);
    const estimates = new Map(estimateRows.map(row => [row.id, row]));
    return {
      project: workspace.project, sequence: workspace.sequence, phases, models, lookups, tags: tagRows,
      dimensions: dimensionRows.map(row => ({ id: row.id, key: row.key, name: row.name, isMultiValue: row.isMultiValue,
        values: valueRows.filter(value => value.dimensionId === row.id).map(value => ({ id: value.id, key: value.key, label: value.label, sortOrder: value.sortOrder, lifecycleState: value.lifecycleState, currentRevisionId: value.currentRevisionId })) })),
      resourceTypes: resourceChoices, departments: departmentRows, billingPackages: await readBillingPackages(this.database, projectId), changeSets: changes, reasonCodes: [...changeReasonCodes],
      staffingSetting: { productiveHoursPerDay: staffing.value, revisionId: staffing.revisionId },
      weeklyHoursSetting: { enabled: weekly.enabled, revisionId: weekly.revisionId },
      items: workspace.items.map(item => {
        const estimate = item.estimate ? estimates.get(item.estimate.revisionId)! : null;
        return { id: item.id, revisionId: item.revisionId, revisionNumber: item.revisionNumber,
          values: { nodeType: item.nodeType, parentScopeItemId: item.parentId, sortOrder: item.sortOrder,
            outlineCode: item.code, title: item.title, description: item.description, departmentId: item.departmentId, billingPackageId: item.billingPackageId, contractType: item.contractType,
            actualEffortHours: item.actualEffortHours === null ? null : decimal(item.actualEffortHours).toFixed(), completionPercent: item.completionPercent === null ? null : decimal(item.completionPercent).toFixed(), statusCode: item.status, tagIds: item.tags.map(tag => tag.id), dimensionValueIds: item.dimensions.map(value => value.valueId),
            resourceAssignments: resourceRows.filter(row => row.scopeItemRevisionId === item.revisionId).map(row => ({ resourceTypeId: row.resourceTypeId,
              phaseId: row.phaseId, savedPhaseRevisionId: row.phaseRevisionId, phaseRevisionId: row.phaseId ? effectiveRevision(row.phaseId) : null, assignmentUnits: row.assignmentUnits, sortOrder: row.sortOrder })) },
          estimate: estimate ? { projectSequence: estimate.projectSequence, id: estimate.estimateId, revisionId: estimate.id, revisionNumber: estimate.revisionNumber,
            expectedEffortHours: estimate.expectedEffortHours, contingencyHours: estimate.contingencyHours,
            commercialBufferHours: estimate.commercialBufferHours, quotedEffortHours: estimate.quotedEffortHours,
            values: { modelVersionId: estimate.modelVersionId, inputsJson: estimate.inputsJson,
              lookupSetVersionIds: item.estimate!.review.lookups.map(row => row.id),
              allocations: allocationRows.filter(row => row.estimateRevisionId === estimate.id).map(row => ({ allocationTargetKey: row.allocationTargetKey,
                phaseId: row.phaseId, savedPhaseRevisionId: row.phaseRevisionId, phaseRevisionId: effectiveRevision(row.phaseId), hours: row.resolvedHours, sortOrder: row.sortOrder })) } } : null };
      }),
    };
  }

  async retirementPreview(projectId: string, rootScopeItemId: string): Promise<EditingRetirementPreview> {
    const snapshot = await this.snapshot(projectId);
    if (!snapshot.items.some(item => item.id === rootScopeItemId)) throw new NotFoundError("The active scope item was not found in this project.");
    const descendants = new Set([rootScopeItemId]);
    let added = true;
    while (added) {
      added = false;
      for (const item of snapshot.items) if (item.values.parentScopeItemId && descendants.has(item.values.parentScopeItemId) && !descendants.has(item.id)) {
        descendants.add(item.id); added = true;
      }
    }
    const items = snapshot.items.filter(item => descendants.has(item.id));
    return { kind: "retirement.preview", sequence: snapshot.sequence, rootScopeItemId,
      items: items.map(item => ({ id: item.id, title: item.values.title, nodeType: item.values.nodeType, estimateId: item.estimate?.id ?? null })),
      baseRevisionIds: Object.fromEntries(items.map(item => [item.id, item.revisionId])),
      baseEstimateRevisionIds: Object.fromEntries(items.flatMap(item => item.estimate ? [[item.estimate.id, item.estimate.revisionId]] : [])),
    };
  }
}
