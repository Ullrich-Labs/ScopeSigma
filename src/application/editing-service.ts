import { assertNewLegacyInput } from "@/application/legacy-input-guard";
import { VocabularyService } from "@/application/vocabulary-service";
import { BillingPackageService } from "@/application/billing-package-service";
import { and, eq, inArray } from "drizzle-orm";
import { phaseRevisions, projects as projectRows } from "@/db/schema";
import { EditingQueries } from "@/application/editing-queries";
import { parseEditingCommand, type ParsedEditingCommand } from "@/application/editing-command-schemas";
import { ApplicationError, ConflictError, NotFoundError, ValidationError } from "@/application/errors";
import { calculateMaintainedEstimate, estimateValuesFromCalculation } from "@/application/managed-calculation";
import { ensureBuiltInDefinitions, requireManagedModel } from "@/application/legacy-definitions";
import { PlanningService } from "@/application/planning-service";
import type { ProjectMutationOptions } from "@/application/project-lock-timeout";
import { ProjectSetupService } from "@/application/project-setup-service";
import { ProjectService } from "@/application/project-service";
import type { Actor } from "@/application/project-command-schemas";
import type { EditingAllocation, EditingPreview, EditingResult } from "@/contracts/editing";
import type { ScopeSigmaDatabase } from "@/db/client";
import { decimal } from "@/domain/decimal";
import { EstimateValidationError, summarizeAllocations, validateEstimateValues } from "@/domain/estimation/validate-estimate";

function allocationValues(allocations: EditingAllocation[]) {
  return allocations.map(({ hours, ...row }) => ({ ...row, basisType: "HOURS" as const, basisValue: hours, resolvedHours: hours }));
}

export class EditingService {
  constructor(readonly database: ScopeSigmaDatabase, private readonly lockOptions?: ProjectMutationOptions) {}

  async execute(projectId: string, input: unknown, actor: Actor): Promise<EditingResult> {
    const command = parseEditingCommand(input);
    try { return await this.dispatch(projectId, command, actor); }
    catch (error) {
      if (error instanceof ApplicationError && error.code === "STALE_REVISION") {
        const currentSnapshot = await new EditingQueries(this.database).snapshot(projectId);
        throw new ConflictError(error.message, { ...error.details, proposed: command, currentSnapshot });
      }
      throw error;
    }
  }

  private async dispatch(projectId: string, command: ParsedEditingCommand, actor: Actor): Promise<EditingResult> {
    const projects = new ProjectService(this.database, this.lockOptions);
    const planning = new PlanningService(this.database, this.lockOptions);
    const base = "changeSetId" in command ? { projectId, actor, changeSetId: command.changeSetId, requestId: command.requestId } : null;
    switch (command.action) {
      case "calculators.ensureBuiltIns": {
        const [project] = await this.database.select({ id: projectRows.id }).from(projectRows).where(eq(projectRows.id, projectId));
        if (!project) throw new NotFoundError("Project was not found.", { projectId });
        await ensureBuiltInDefinitions(this.database, actor, this.lockOptions);
        return new EditingQueries(this.database).snapshot(projectId);
      }
      case "vocabulary.rename": case "vocabulary.retire": return new VocabularyService(this.database, this.lockOptions).execute({ ...command, projectId, actor });
      case "projectSetup.add": return new ProjectSetupService(this.database, this.lockOptions).add({ ...base!, values: command.values, returnCreatedChoice: command.returnCreatedChoice });
      case "staffingSetting.set": return projects.setProductiveHours({ ...base!, baseRevisionId: command.baseRevisionId, productiveHoursPerDay: command.productiveHoursPerDay });
      case "billingPackage.create": return new BillingPackageService(this.database, this.lockOptions).create({ ...base!, code: command.code, name: command.name, modul: command.modul });
      case "billingPackage.revise": return new BillingPackageService(this.database, this.lockOptions).revise({ ...base!, billingPackageId: command.billingPackageId,
        baseRevisionId: command.baseRevisionId, code: command.code, name: command.name, modul: command.modul });
      case "billingPackage.retire": return new BillingPackageService(this.database, this.lockOptions).retire({ ...base!, billingPackageId: command.billingPackageId, baseRevisionId: command.baseRevisionId });
      case "weeklyHoursSetting.set": return projects.setWeeklyHoursSetting({ ...base!, baseRevisionId: command.baseRevisionId, enabled: command.enabled });
      case "weeklyHours.closeWeek": return projects.closeWeeklyHoursWeek({ projectId, actor, requestId: command.requestId, weekStart: command.weekStart,
        expectedLatestImportedWeek: command.expectedLatestImportedWeek, ...(command.timeZone === undefined ? {} : { timeZone: command.timeZone }) });
      case "changeSet.create": return projects.createChangeSet({ projectId, actor, requestId: command.requestId,
        code: command.code, reasonCode: command.reasonCode, internalReason: command.internalReason,
        customerExplanation: command.customerExplanation, sourceType: "MANUAL" });
      case "scope.create": return projects.createScopeItem({ ...base!, ...command.values }, { requireDepartment: true, requireContractType: true });
      case "scope.revise": return projects.reviseScopeItem({ ...base!, scopeItemId: command.scopeItemId, baseRevisionId: command.baseRevisionId, patch: command.patch }, { requireDepartment: true, requireContractType: true });
      case "phase.create": return planning.createPhase({ ...base!, ...command.values });
      case "phase.revise": return planning.revisePhase({ ...base!, phaseId: command.phaseId, baseRevisionId: command.baseRevisionId, patch: command.patch });
      case "phase.retire": return planning.retirePhase({ ...base!, phaseId: command.phaseId, baseRevisionId: command.baseRevisionId, childBaseRevisionIds: command.childBaseRevisionIds });
      case "estimate.create": return planning.createCalculatedEstimate({ ...base!, scopeItemId: command.scopeItemId,
        ...command.values, allocations: allocationValues(command.values.allocations) });
      case "estimate.revise": {
        const { allocations, ...patch } = command.patch;
        return planning.reviseEstimate({ ...base!, estimateId: command.estimateId, baseRevisionId: command.baseRevisionId,
          patch: { ...patch, ...(allocations === undefined ? {} : { allocations: allocationValues(allocations) }) } });
      }
      case "estimate.preview": return this.preview(projectId, command);
      case "retirement.preview": return new EditingQueries(this.database).retirementPreview(projectId, command.rootScopeItemId);
      case "scope.retire": return projects.retireScopeSubtree({ ...base!, rootScopeItemId: command.rootScopeItemId,
        baseRevisionIds: command.baseRevisionIds, baseEstimateRevisionIds: command.baseEstimateRevisionIds, retiredReason: command.retiredReason });
    }
  }

  private async preview(projectId: string, command: Extract<ParsedEditingCommand, { action: "estimate.preview" }>): Promise<EditingPreview> {
    const snapshot = await new EditingQueries(this.database).snapshot(projectId);
    const item = snapshot.items.find(item => item.id === command.scopeItemId);
    if (!item) throw new NotFoundError("The active work package was not found in this project.");
    if (item.values.nodeType !== "WORK_PACKAGE") throw new ValidationError("Only work packages may own an estimate.");
    if (command.estimateId !== undefined && (item.estimate?.id !== command.estimateId || item.estimate.revisionId !== command.baseRevisionId)) {
      throw new ConflictError("The estimate changed since it was loaded.", { baseRevisionId: command.baseRevisionId, currentRevisionId: item.estimate?.revisionId });
    }
    if (command.estimateId === undefined && (command.baseRevisionId !== undefined || item.estimate)) {
      throw new ConflictError("This work package already has an estimate. Load its current revision before editing.");
    }
    const model = await requireManagedModel(this.database, command.values.modelVersionId);
    assertNewLegacyInput(model.key, command.values.inputsJson);
    const calculation = await calculateMaintainedEstimate(this.database, command.values);
    const allocations = command.values.allocations ?? item.estimate?.values.allocations ?? [];
    const revisionIds = [...new Set(allocations.map(row => row.phaseRevisionId))];
    const referenceRows = revisionIds.length ? await this.database.select().from(phaseRevisions)
      .where(and(eq(phaseRevisions.projectId, projectId), inArray(phaseRevisions.id, revisionIds))) : [];
    const references = new Map(referenceRows.map(row => [row.id, row]));
    const currentPhases = new Map(snapshot.phases.filter(row => row.isCurrent).map(row => [row.id, row]));
    const issues: EditingPreview["issues"] = [];
    for (const allocation of allocations) {
      const phase = references.get(allocation.phaseRevisionId);
      const preserved = item.estimate?.values.allocations.some(prior => prior.allocationTargetKey === allocation.allocationTargetKey
        && prior.phaseId === allocation.phaseId && decimal(prior.hours).equals(allocation.hours));
      if (!phase || phase.phaseId !== allocation.phaseId) {
        throw new ValidationError("Phase allocation must reference a matching project phase revision.");
      }
      if (command.values.allocations !== undefined && !preserved && currentPhases.get(allocation.phaseId)?.revisionId !== allocation.phaseRevisionId) {
        throw new ConflictError("The phase context changed. Reload before changing this allocation.", { phaseId: allocation.phaseId, phaseRevisionId: allocation.phaseRevisionId });
      }
    }
    const values = estimateValuesFromCalculation(calculation);
    const totals = { expectedEffortHours: values.expectedEffortHours, contingencyHours: values.contingencyHours,
      commercialBufferHours: values.commercialBufferHours, quotedEffortHours: values.quotedEffortHours };
    try {
      validateEstimateValues({ totals, components: values.components,
        allocationTargets: model.model.componentManifestJson.allocationTargets, allocations: allocationValues(allocations) });
    } catch (error) {
      if (error instanceof EstimateValidationError) issues.push({ code: error.code, message: error.message });
      else throw error;
    }
    const allocationSummary = summarizeAllocations(totals, model.model.componentManifestJson.allocationTargets, allocationValues(allocations));
    return { kind: "estimate.preview", sequence: snapshot.sequence, calculation, valid: issues.length === 0, issues, allocations, allocationSummary };
  }
}
