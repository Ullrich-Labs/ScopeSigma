import type { ProjectMutationOptions } from "./project-lock-timeout";
import type { Actor } from "@/application/project-command-schemas";
import { assertNewLegacyInput } from "@/application/legacy-input-guard";
import { insertVocabulary } from "@/application/vocabulary-writes";
import { and, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { ConflictError, NotFoundError, ValidationError } from "@/application/errors";
import {
  createEstimateSchema,
  createPhaseSchema,
  createResourceTypeSchema,
  retireEstimateSchema,
  retirePhaseSchema,
  reviseEstimateSchema,
  revisePhaseSchema,
  type CreateEstimateInput,
  type CreatePhaseInput,
  type CreateResourceTypeInput,
  type RetireEstimateInput,
  type RetirePhaseInput,
  type ReviseEstimateInput,
  type RevisePhaseInput,
} from "@/application/planning-command-schemas";
import { ProjectService, type MutationResult } from "@/application/project-service";
import { PlanningQueries } from "@/application/planning-queries";
import { requireManagedModel } from "@/application/legacy-definitions";
import { assertCalculatedValues, calculateMaintainedEstimate, estimateValuesFromCalculation } from "@/application/managed-calculation";
import { decimal } from "@/domain/decimal";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import {
  estimateComponents,
  estimateRevisionLookupVersions,
  estimateRevisions,
  estimates,
  lookupSetVersions,
  phaseAllocations,
  phaseRevisions,
  phases,
  scopeItemRevisionResourceAssignments,
  scopeItemRevisions,
  scopeItems,
  type ComponentManifestJson,
} from "@/db/schema";
import {
  EstimateValidationError,
  validateEstimateValues,
  type EstimateComponentValue,
  type EstimateTotals,
  type PhaseAllocationValue,
} from "@/domain/estimation/validate-estimate";
import {
  PhaseHierarchyError,
  validatePhaseHierarchy,
} from "@/domain/phases/validate-phase-hierarchy";
import { newUuidV7 } from "@/shared/uuid";
import type { ComponentSourceKind, LifecycleState, MetricCategory, RetiredReason } from "@/shared/enumerations";

interface CurrentPhaseRecord {
  id: string;
  revisionId: string;
  revisionNumber: number;
  projectSequence: number;
  parentPhaseId: string | null;
  externalSource: string | null;
  externalId: string | null;
  phaseCode: string | null;
  name: string;
  sortOrder: number;
  startDate: string | null;
  finishDate: string | null;
  workingDurationMinutes: string | null;
  calendarName: string | null;
  notes: string | null;
  lifecycleState: LifecycleState;
  endsWithMilestone: boolean;
  milestoneLabel: string | null;
}

interface EstimateOwnedState {
  lookupSetVersionIds: string[];
  components: Array<typeof estimateComponents.$inferInsert>;
  allocations: Array<typeof phaseAllocations.$inferInsert>;
}

type EstimateCandidate = {
  modelVersionId: string;
  inputsJson: Record<string, unknown>;
  expectedEffortHours: string;
  contingencyHours: string;
  commercialBufferHours: string;
  quotedEffortHours: string;
  calculationTraceJson: Record<string, unknown>;
  warningsJson: unknown[];
  overrideSummary: string | null;
  lookupSetVersionIds: string[];
  components: Array<{
    componentKey: string;
    label: string;
    metricCategory: MetricCategory;
    hours: string;
    sourceKind: ComponentSourceKind;
    isOverridden: boolean;
    overrideReason: string | null;
    traceJson: Record<string, unknown> | null;
    sortOrder: number;
  }>;
  allocations: Array<{
    allocationTargetKey: string;
    phaseId: string;
    phaseRevisionId: string;
    basisType: "HOURS";
    basisValue: string;
    resolvedHours: string;
    sortOrder: number;
  }>;
};

export class PlanningService {
  readonly projectService: ProjectService;

  constructor(
    readonly database: ScopeSigmaDatabase,
    options?: ProjectMutationOptions,
  ) {
    this.projectService = new ProjectService(database, options);
  }

  async createResourceType(input: CreateResourceTypeInput): Promise<MutationResult> {
    const parsed = createResourceTypeSchema.parse(input);
    return this.projectService.runProjectMutation(
      parsed,
      "CREATE_RESOURCE_TYPE",
      async (tx, sequence) => {
        await this.projectService.assertOpenChangeSet(tx, parsed.projectId, parsed.changeSetId);
        const { id, eventType, subjectType, summaryJson } = await insertVocabulary(tx, parsed.projectId, {
          type: "RESOURCE_TYPE", values: { key: parsed.key, name: parsed.name, sortOrder: parsed.sortOrder },
        });
        await this.projectService.recordAuditEvent(tx, { projectId: parsed.projectId, projectSequence: sequence, changeSetId: parsed.changeSetId,
          eventType, subjectType, subjectId: id, subjectRevisionId: null, summaryJson, actor: parsed.actor });
        return { entityType: "RESOURCE_TYPE", entityId: id };
      },
    );
  }

  async createPhase(input: CreatePhaseInput): Promise<MutationResult> {
    const parsed = createPhaseSchema.parse(input);
    return this.projectService.runProjectMutation(parsed, "CREATE_PHASE", async (tx, sequence) => {
      await this.projectService.assertOpenChangeSet(tx, parsed.projectId, parsed.changeSetId);
      const current = await this.loadCurrentPhases(tx, parsed.projectId);
      const phaseId = newUuidV7();
      const revisionId = newUuidV7();
      const candidate: CurrentPhaseRecord = {
        id: phaseId,
        revisionId,
        revisionNumber: 1,
        projectSequence: sequence,
        parentPhaseId: parsed.parentPhaseId,
        externalSource: parsed.externalSource ?? null,
        externalId: parsed.externalId ?? null,
        phaseCode: parsed.phaseCode ?? null,
        name: parsed.name,
        sortOrder: parsed.sortOrder,
        startDate: parsed.startDate,
        finishDate: parsed.finishDate,
        workingDurationMinutes: parsed.workingDurationMinutes,
        calendarName: parsed.calendarName ?? null,
        notes: parsed.notes ?? null,
        lifecycleState: "ACTIVE",
        endsWithMilestone: parsed.endsWithMilestone ?? false,
        milestoneLabel: parsed.milestoneLabel ?? null,
      };
      this.validatePhases([...current, candidate]);

      await tx.insert(phases).values({ id: phaseId, projectId: parsed.projectId, currentRevisionId: revisionId });
      await this.insertPhaseRevision(tx, parsed.projectId, parsed.changeSetId, parsed.actor, candidate);
      await this.projectService.recordAuditEvent(tx, {
        projectId: parsed.projectId,
        projectSequence: sequence,
        changeSetId: parsed.changeSetId,
        eventType: "PHASE_CREATED",
        subjectType: "PHASE",
        subjectId: phaseId,
        subjectRevisionId: revisionId,
        summaryJson: { name: parsed.name, phaseCode: parsed.phaseCode ?? null },
        actor: parsed.actor,
      });
      return { entityType: "PHASE", entityId: phaseId };
    });
  }

  async revisePhase(input: RevisePhaseInput): Promise<MutationResult> {
    const parsed = revisePhaseSchema.parse(input);
    return this.projectService.runProjectMutation(parsed, "REVISE_PHASE", async (tx, sequence) => {
      await this.projectService.assertOpenChangeSet(tx, parsed.projectId, parsed.changeSetId);
      const current = await this.loadCurrentPhases(tx, parsed.projectId);
      const existing = this.assertPhaseBase(current, parsed);
      const candidate: CurrentPhaseRecord = {
        ...existing,
        revisionId: newUuidV7(),
        revisionNumber: existing.revisionNumber + 1,
        projectSequence: sequence,
        parentPhaseId:
          parsed.patch.parentPhaseId !== undefined
            ? parsed.patch.parentPhaseId
            : existing.parentPhaseId,
        externalSource:
          parsed.patch.externalSource !== undefined
            ? parsed.patch.externalSource
            : existing.externalSource,
        externalId:
          parsed.patch.externalId !== undefined ? parsed.patch.externalId : existing.externalId,
        phaseCode:
          parsed.patch.phaseCode !== undefined ? parsed.patch.phaseCode : existing.phaseCode,
        name: parsed.patch.name ?? existing.name,
        sortOrder: parsed.patch.sortOrder ?? existing.sortOrder,
        startDate:
          parsed.patch.startDate !== undefined ? parsed.patch.startDate : existing.startDate,
        finishDate:
          parsed.patch.finishDate !== undefined ? parsed.patch.finishDate : existing.finishDate,
        workingDurationMinutes:
          parsed.patch.workingDurationMinutes !== undefined
            ? parsed.patch.workingDurationMinutes
            : existing.workingDurationMinutes,
        calendarName:
          parsed.patch.calendarName !== undefined
            ? parsed.patch.calendarName
            : existing.calendarName,
        notes: parsed.patch.notes !== undefined ? parsed.patch.notes : existing.notes,
        endsWithMilestone: parsed.patch.endsWithMilestone ?? existing.endsWithMilestone,
        milestoneLabel: parsed.patch.milestoneLabel === undefined ? existing.milestoneLabel : parsed.patch.milestoneLabel,
      };
      this.assertPhaseFields(candidate);
      this.validatePhases(current.map((phase) => (phase.id === candidate.id ? candidate : phase)));
      await this.advancePhase(tx, parsed, existing, candidate);
      await this.projectService.recordAuditEvent(tx, {
        projectId: parsed.projectId,
        projectSequence: sequence,
        changeSetId: parsed.changeSetId,
        eventType: "PHASE_REVISED",
        subjectType: "PHASE",
        subjectId: parsed.phaseId,
        subjectRevisionId: candidate.revisionId,
        summaryJson: { baseRevisionId: parsed.baseRevisionId, changedFields: Object.keys(parsed.patch).sort() },
        actor: parsed.actor,
      });
      return { entityType: "PHASE", entityId: parsed.phaseId };
    });
  }

  async retirePhase(input: RetirePhaseInput): Promise<MutationResult> {
    const parsed = retirePhaseSchema.parse(input);
    return this.projectService.runProjectMutation(parsed, "RETIRE_PHASE", async (tx, sequence) => {
      await this.projectService.assertOpenChangeSet(tx, parsed.projectId, parsed.changeSetId);
      const current = await this.loadCurrentPhases(tx, parsed.projectId);
      const existing = this.assertPhaseBase(current, parsed);
      const children = current.filter(phase => phase.lifecycleState === "ACTIVE" && phase.parentPhaseId === existing.id);
      if (children.length !== Object.keys(parsed.childBaseRevisionIds).length
        || children.some(child => parsed.childBaseRevisionIds[child.id] !== child.revisionId)) {
        throw new ConflictError("The child phases changed. Reload and review the removal again.", { phaseId: existing.id });
      }

      await this.assertPhaseUnreferenced(tx, parsed.projectId, existing.id);
      const nextRevision = (phase: CurrentPhaseRecord) => ({
        ...phase, revisionId: newUuidV7(), revisionNumber: phase.revisionNumber + 1, projectSequence: sequence,
      });
      const retired: CurrentPhaseRecord = { ...nextRevision(existing), lifecycleState: "RETIRED" };
      const moved = new Map(children.map(child => [child.id, {
        ...nextRevision(child), parentPhaseId: existing.parentPhaseId,
      }]));
      this.validatePhases(current.map(phase => phase.id === retired.id ? retired : moved.get(phase.id) ?? phase));

      await this.advancePhase(tx, parsed, existing, retired);
      for (const child of children) {
        const revised = moved.get(child.id)!;
        await this.advancePhase(tx, parsed, child, revised);
        await this.projectService.recordAuditEvent(tx, {
          projectId: parsed.projectId, projectSequence: sequence, changeSetId: parsed.changeSetId,
          eventType: "PHASE_REVISED", subjectType: "PHASE", subjectId: child.id, subjectRevisionId: revised.revisionId,
          actor: parsed.actor, summaryJson: { baseRevisionId: child.revisionId, changedFields: ["parentPhaseId"] },
        });
      }
      await this.projectService.recordAuditEvent(tx, {
        projectId: parsed.projectId, projectSequence: sequence, changeSetId: parsed.changeSetId,
        eventType: "PHASE_RETIRED", subjectType: "PHASE", subjectId: retired.id, subjectRevisionId: retired.revisionId,
        actor: parsed.actor, summaryJson: { name: retired.name, phaseCode: retired.phaseCode, movedChildPhaseIds: [...moved.keys()] },
      });
      return { entityType: "PHASE", entityId: retired.id };
    });
  }

  private async assertPhaseUnreferenced(tx: ScopeSigmaTransaction, projectId: string, phaseId: string) {
    const [allocation] = await tx.select({ id: estimates.id }).from(estimates)
      .innerJoin(phaseAllocations, and(eq(phaseAllocations.projectId, estimates.projectId),
        eq(phaseAllocations.estimateRevisionId, estimates.currentRevisionId)))
      .where(and(eq(estimates.projectId, projectId), eq(estimates.lifecycleState, "ACTIVE"), eq(phaseAllocations.phaseId, phaseId)))
      .limit(1);
    if (allocation) throw new ValidationError("Remove or move the phase's current effort allocations before removing this phase.", { phaseId });

    const [assignment] = await tx.select({ id: scopeItems.id }).from(scopeItems)
      .innerJoin(scopeItemRevisionResourceAssignments, and(eq(scopeItemRevisionResourceAssignments.projectId, scopeItems.projectId),
        eq(scopeItemRevisionResourceAssignments.scopeItemRevisionId, scopeItems.currentRevisionId)))
      .where(and(eq(scopeItems.projectId, projectId), eq(scopeItems.lifecycleState, "ACTIVE"),
        eq(scopeItemRevisionResourceAssignments.phaseId, phaseId)))
      .limit(1);
    if (assignment) throw new ValidationError("Remove or move the phase's current resource assignments before removing this phase.", { phaseId });
  }

  private assertPhaseBase(current: readonly CurrentPhaseRecord[], input: { phaseId: string; baseRevisionId: string }) {
    const existing = current.find(phase => phase.id === input.phaseId);
    if (!existing) throw new NotFoundError("Phase was not found.", { phaseId: input.phaseId });
    if (existing.revisionId !== input.baseRevisionId || existing.lifecycleState === "RETIRED") {
      throw new ConflictError(existing.lifecycleState === "RETIRED" ? "This phase has already been removed." : "The phase changed since it was loaded.", {
        phaseId: input.phaseId, baseRevisionId: input.baseRevisionId, currentRevisionId: existing.revisionId,
      });
    }
    return existing;
  }

  private async advancePhase(
    tx: ScopeSigmaTransaction,
    context: { projectId: string; changeSetId: string; actor: Actor },
    previous: CurrentPhaseRecord,
    candidate: CurrentPhaseRecord,
  ) {
    const { projectId, changeSetId, actor } = context;
    await this.insertPhaseRevision(tx, projectId, changeSetId, actor, candidate);
    const [updated] = await tx.update(phases).set({ currentRevisionId: candidate.revisionId })
      .where(and(eq(phases.projectId, projectId), eq(phases.id, previous.id), eq(phases.currentRevisionId, previous.revisionId)))
      .returning({ id: phases.id });
    if (!updated) throw new ConflictError("The phase changed before the revision committed.", { phaseId: previous.id });
  }

  async createCalculatedEstimate(input: Pick<CreateEstimateInput,
    "projectId" | "requestId" | "changeSetId" | "actor" | "scopeItemId" | "modelVersionId" | "inputsJson" | "lookupSetVersionIds" | "allocations"
  >): Promise<MutationResult> {
    // Only global immutable definitions are read here. The delegated project
    // transaction still locks its project before any project-scoped read.
    const result = await calculateMaintainedEstimate(this.database, input);
    return this.createEstimate({ ...input, ...estimateValuesFromCalculation(result) });
  }

  async createEstimate(input: CreateEstimateInput): Promise<MutationResult> {
    const parsed = createEstimateSchema.parse(input);
    return this.projectService.runProjectMutation(parsed, "CREATE_ESTIMATE", async (tx, sequence) => {
      await this.projectService.assertOpenChangeSet(tx, parsed.projectId, parsed.changeSetId);
      await this.assertActiveWorkPackage(tx, parsed.projectId, parsed.scopeItemId);
      const [existingEstimate] = await tx
        .select({ id: estimates.id })
        .from(estimates)
        .where(
          and(
            eq(estimates.projectId, parsed.projectId),
            eq(estimates.scopeItemId, parsed.scopeItemId),
            eq(estimates.lifecycleState, "ACTIVE"),
          ),
        );
      if (existingEstimate) {
        throw new ValidationError("A work package may own at most one active estimate.", {
          scopeItemId: parsed.scopeItemId,
          estimateId: existingEstimate.id,
        });
      }
      const candidate = this.candidateFromParsed(parsed);
      const manifest = await this.requirePublishedModel(tx, candidate.modelVersionId);
      await this.validateEstimateCandidate(tx, parsed.projectId, candidate, manifest, true);

      const estimateId = newUuidV7();
      const revisionId = newUuidV7();
      await tx.insert(estimates).values({
        id: estimateId,
        projectId: parsed.projectId,
        scopeItemId: parsed.scopeItemId,
        currentRevisionId: revisionId,
        lifecycleState: "ACTIVE",
      });
      await this.insertEstimateRevision(tx, {
        projectId: parsed.projectId,
        estimateId,
        revisionId,
        scopeItemId: parsed.scopeItemId,
        revisionNumber: 1,
        projectSequence: sequence,
        changeSetId: parsed.changeSetId,
        actor: parsed.actor,
        lifecycleState: "ACTIVE",
        retiredReason: null,
        candidate,
      });
      await this.projectService.recordAuditEvent(tx, {
        projectId: parsed.projectId,
        projectSequence: sequence,
        changeSetId: parsed.changeSetId,
        eventType: "ESTIMATE_CREATED",
        subjectType: "ESTIMATE",
        subjectId: estimateId,
        subjectRevisionId: revisionId,
        summaryJson: { scopeItemId: parsed.scopeItemId, modelVersionId: candidate.modelVersionId },
        actor: parsed.actor,
      });
      return { entityType: "ESTIMATE", entityId: estimateId };
    });
  }

  async reviseEstimate(input: ReviseEstimateInput): Promise<MutationResult> {
    const parsed = reviseEstimateSchema.parse(input);
    return this.projectService.runProjectMutation(parsed, "REVISE_ESTIMATE", async (tx, sequence) => {
      await this.projectService.assertOpenChangeSet(tx, parsed.projectId, parsed.changeSetId);
      const current = await this.loadCurrentEstimate(tx, parsed.projectId, parsed.estimateId);
      if (!current) {
        throw new NotFoundError("Estimate was not found.", { estimateId: parsed.estimateId });
      }
      if (current.lifecycleState === "RETIRED") {
        throw new ValidationError("Estimate retirement is terminal in V0.", {
          estimateId: parsed.estimateId,
        });
      }
      if (current.revisionId !== parsed.baseRevisionId) {
        throw new ConflictError("The estimate changed since it was loaded.", {
          estimateId: parsed.estimateId,
          baseRevisionId: parsed.baseRevisionId,
          currentRevisionId: current.revisionId,
        });
      }
      await this.assertActiveWorkPackage(tx, parsed.projectId, current.scopeItemId);
      const owned = await this.loadEstimateOwnedState(tx, parsed.projectId, current.revisionId);
      const candidate: EstimateCandidate = {
        modelVersionId: parsed.patch.modelVersionId ?? current.modelVersionId,
        inputsJson: parsed.patch.inputsJson ?? current.inputsJson,
        expectedEffortHours:
          parsed.patch.expectedEffortHours ?? current.expectedEffortHours,
        contingencyHours: parsed.patch.contingencyHours ?? current.contingencyHours,
        commercialBufferHours:
          parsed.patch.commercialBufferHours ?? current.commercialBufferHours,
        quotedEffortHours: parsed.patch.quotedEffortHours ?? current.quotedEffortHours,
        calculationTraceJson:
          parsed.patch.calculationTraceJson ?? current.calculationTraceJson,
        warningsJson: parsed.patch.warningsJson ?? current.warningsJson,
        overrideSummary:
          parsed.patch.overrideSummary !== undefined
            ? parsed.patch.overrideSummary
            : current.overrideSummary,
        lookupSetVersionIds:
          parsed.patch.lookupSetVersionIds ?? owned.lookupSetVersionIds,
        components:
          parsed.patch.components ??
          owned.components.map((component) => ({
            componentKey: component.componentKey,
            label: component.label,
            metricCategory: component.metricCategory,
            hours: component.hours,
            sourceKind: component.sourceKind,
            isOverridden: component.isOverridden ?? false,
            overrideReason: component.overrideReason ?? null,
            traceJson: component.traceJson ?? null,
            sortOrder: component.sortOrder,
          })),
        allocations:
          parsed.patch.allocations ??
          owned.allocations.map((allocation) => ({
            allocationTargetKey: allocation.allocationTargetKey,
            phaseId: allocation.phaseId,
            phaseRevisionId: allocation.phaseRevisionId,
            basisType: allocation.basisType,
            basisValue: allocation.basisValue,
            resolvedHours: allocation.resolvedHours,
            sortOrder: allocation.sortOrder,
          })),
      };
      if (parsed.patch.inputsJson !== undefined || parsed.patch.modelVersionId !== undefined) {
        const calculated = estimateValuesFromCalculation(await calculateMaintainedEstimate(tx, candidate));
        candidate.inputsJson = calculated.inputsJson;
        candidate.expectedEffortHours = parsed.patch.expectedEffortHours ?? calculated.expectedEffortHours;
        candidate.contingencyHours = parsed.patch.contingencyHours ?? calculated.contingencyHours;
        candidate.commercialBufferHours = parsed.patch.commercialBufferHours ?? calculated.commercialBufferHours;
        candidate.quotedEffortHours = parsed.patch.quotedEffortHours ?? calculated.quotedEffortHours;
        candidate.calculationTraceJson = parsed.patch.calculationTraceJson ?? calculated.calculationTraceJson;
        candidate.warningsJson = parsed.patch.warningsJson ?? calculated.warningsJson;
        candidate.overrideSummary = parsed.patch.overrideSummary !== undefined ? parsed.patch.overrideSummary : calculated.overrideSummary;
        candidate.components = parsed.patch.components ?? calculated.components;
      }
      const manifest = await this.requirePublishedModel(tx, candidate.modelVersionId);
      await this.validateEstimateCandidate(
        tx,
        parsed.projectId,
        candidate,
        manifest,
        parsed.patch.allocations !== undefined,
        owned.allocations,
      );

      const revisionId = newUuidV7();
      await this.insertEstimateRevision(tx, {
        projectId: parsed.projectId,
        estimateId: parsed.estimateId,
        revisionId,
        scopeItemId: current.scopeItemId,
        revisionNumber: current.revisionNumber + 1,
        projectSequence: sequence,
        changeSetId: parsed.changeSetId,
        actor: parsed.actor,
        lifecycleState: "ACTIVE",
        retiredReason: null,
        candidate,
      });
      const updated = await tx
        .update(estimates)
        .set({ currentRevisionId: revisionId })
        .where(
          and(
            eq(estimates.projectId, parsed.projectId),
            eq(estimates.id, parsed.estimateId),
            eq(estimates.currentRevisionId, parsed.baseRevisionId),
          ),
        )
        .returning({ id: estimates.id });
      if (!updated[0]) {
        throw new ConflictError("The estimate changed before the revision committed.", {
          estimateId: parsed.estimateId,
        });
      }
      await this.projectService.recordAuditEvent(tx, {
        projectId: parsed.projectId,
        projectSequence: sequence,
        changeSetId: parsed.changeSetId,
        eventType: "ESTIMATE_REVISED",
        subjectType: "ESTIMATE",
        subjectId: parsed.estimateId,
        subjectRevisionId: revisionId,
        summaryJson: { baseRevisionId: parsed.baseRevisionId, changedFields: Object.keys(parsed.patch).sort() },
        actor: parsed.actor,
      });
      return { entityType: "ESTIMATE", entityId: parsed.estimateId };
    });
  }

  async retireEstimate(input: RetireEstimateInput): Promise<MutationResult> {
    const parsed = retireEstimateSchema.parse(input);
    return this.projectService.runProjectMutation(parsed, "RETIRE_ESTIMATE", async (tx, sequence) => {
      await this.projectService.assertOpenChangeSet(tx, parsed.projectId, parsed.changeSetId);
      const current = await this.loadCurrentEstimate(tx, parsed.projectId, parsed.estimateId);
      if (!current) {
        throw new NotFoundError("Estimate was not found.", { estimateId: parsed.estimateId });
      }
      if (current.lifecycleState === "RETIRED") {
        throw new ValidationError("Estimate retirement is terminal in V0.", {
          estimateId: parsed.estimateId,
        });
      }
      if (current.revisionId !== parsed.baseRevisionId) {
        throw new ConflictError("The estimate changed since it was loaded.", {
          estimateId: parsed.estimateId,
          baseRevisionId: parsed.baseRevisionId,
          currentRevisionId: current.revisionId,
        });
      }
      const owned = await this.loadEstimateOwnedState(tx, parsed.projectId, current.revisionId);
      const candidate: EstimateCandidate = {
        modelVersionId: current.modelVersionId,
        inputsJson: current.inputsJson,
        expectedEffortHours: current.expectedEffortHours,
        contingencyHours: current.contingencyHours,
        commercialBufferHours: current.commercialBufferHours,
        quotedEffortHours: current.quotedEffortHours,
        calculationTraceJson: current.calculationTraceJson,
        warningsJson: current.warningsJson,
        overrideSummary: current.overrideSummary,
        lookupSetVersionIds: owned.lookupSetVersionIds,
        components: owned.components.map((component) => ({
          componentKey: component.componentKey,
          label: component.label,
          metricCategory: component.metricCategory,
          hours: component.hours,
          sourceKind: component.sourceKind,
          isOverridden: component.isOverridden ?? false,
          overrideReason: component.overrideReason ?? null,
          traceJson: component.traceJson ?? null,
          sortOrder: component.sortOrder,
        })),
        allocations: owned.allocations.map((allocation) => ({
          allocationTargetKey: allocation.allocationTargetKey,
          phaseId: allocation.phaseId,
          phaseRevisionId: allocation.phaseRevisionId,
          basisType: allocation.basisType,
          basisValue: allocation.basisValue,
          resolvedHours: allocation.resolvedHours,
          sortOrder: allocation.sortOrder,
        })),
      };
      const revisionId = newUuidV7();
      await this.insertEstimateRevision(tx, {
        projectId: parsed.projectId,
        estimateId: parsed.estimateId,
        revisionId,
        scopeItemId: current.scopeItemId,
        revisionNumber: current.revisionNumber + 1,
        projectSequence: sequence,
        changeSetId: parsed.changeSetId,
        actor: parsed.actor,
        lifecycleState: "RETIRED",
        retiredReason: parsed.retiredReason,
        candidate,
      });
      const updated = await tx
        .update(estimates)
        .set({ currentRevisionId: revisionId, lifecycleState: "RETIRED" })
        .where(
          and(
            eq(estimates.projectId, parsed.projectId),
            eq(estimates.id, parsed.estimateId),
            eq(estimates.currentRevisionId, parsed.baseRevisionId),
          ),
        )
        .returning({ id: estimates.id });
      if (!updated[0]) {
        throw new ConflictError("The estimate changed before retirement committed.", {
          estimateId: parsed.estimateId,
        });
      }
      await this.projectService.recordAuditEvent(tx, {
        projectId: parsed.projectId,
        projectSequence: sequence,
        changeSetId: parsed.changeSetId,
        eventType: "ESTIMATE_RETIRED",
        subjectType: "ESTIMATE",
        subjectId: parsed.estimateId,
        subjectRevisionId: revisionId,
        summaryJson: { retiredReason: parsed.retiredReason },
        actor: parsed.actor,
      });
      return { entityType: "ESTIMATE", entityId: parsed.estimateId };
    });
  }

  async currentFteDemand(projectId: string) {
    return new PlanningQueries(this.database).fteDemand(projectId);
  }

  async currentRollups(projectId: string) {
    return new PlanningQueries(this.database).rollups(projectId);
  }

  private candidateFromParsed(parsed: ReturnType<typeof createEstimateSchema.parse>): EstimateCandidate {
    return {
      modelVersionId: parsed.modelVersionId,
      inputsJson: parsed.inputsJson,
      expectedEffortHours: parsed.expectedEffortHours,
      contingencyHours: parsed.contingencyHours,
      commercialBufferHours: parsed.commercialBufferHours,
      quotedEffortHours: parsed.quotedEffortHours,
      calculationTraceJson: parsed.calculationTraceJson,
      warningsJson: parsed.warningsJson,
      overrideSummary: parsed.overrideSummary ?? null,
      lookupSetVersionIds: parsed.lookupSetVersionIds,
      components: parsed.components,
      allocations: parsed.allocations,
    };
  }

  private async requirePublishedModel(
    tx: ScopeSigmaTransaction,
    modelVersionId: string,
  ): Promise<ComponentManifestJson> {
    return (await requireManagedModel(tx, modelVersionId)).model.componentManifestJson;
  }

  private async validateEstimateCandidate(
    tx: ScopeSigmaTransaction,
    projectId: string,
    candidate: EstimateCandidate,
    manifest: ComponentManifestJson,
    requireCurrentPhaseRevisions: boolean,
    priorAllocations: readonly { allocationTargetKey: string; phaseId: string; phaseRevisionId: string; basisType: string; basisValue: string; resolvedHours: string }[] = [],
  ): Promise<void> {
    // This callback runs only for a new revision, after request receipt replay.
    const model = await requireManagedModel(tx, candidate.modelVersionId);
    assertNewLegacyInput(model.key, candidate.inputsJson);
    const manifestComponents = new Map(manifest.components.map((component) => [component.key, component]));
    for (const component of candidate.components) {
      const definition = manifestComponents.get(component.componentKey);
      if (!definition || definition.metricCategory !== component.metricCategory) {
        throw new ValidationError("Estimate component is not declared by the model manifest.", {
          componentKey: component.componentKey,
          metricCategory: component.metricCategory,
        });
      }
      if (
        component.isOverridden !== (component.sourceKind === "MANUAL_OVERRIDE") ||
        (component.isOverridden && !component.overrideReason)
      ) {
        throw new ValidationError("Manual overrides require an explicit reason and source kind.", {
          componentKey: component.componentKey,
        });
      }
    }
    this.assertUniqueIds(candidate.lookupSetVersionIds, "lookup version");
    if (candidate.lookupSetVersionIds.length > 0) {
      const published = await tx
        .select({ id: lookupSetVersions.id })
        .from(lookupSetVersions)
        .where(
          and(
            inArray(lookupSetVersions.id, candidate.lookupSetVersionIds),
            eq(lookupSetVersions.status, "PUBLISHED"),
          ),
        );
      if (published.length !== candidate.lookupSetVersionIds.length) {
        throw new ValidationError("Every estimate lookup reference must be published.");
      }
    }
    await this.assertPhaseRevisionReferences(
      tx,
      projectId,
      candidate.allocations.map((allocation) => ({
        phaseId: allocation.phaseId,
        phaseRevisionId: allocation.phaseRevisionId,
        preserved: priorAllocations.some(prior => prior.allocationTargetKey === allocation.allocationTargetKey
          && prior.phaseId === allocation.phaseId
          && prior.basisType === allocation.basisType && decimal(prior.basisValue).equals(allocation.basisValue)
          && decimal(prior.resolvedHours).equals(allocation.resolvedHours)),
      })),
      requireCurrentPhaseRevisions,
    );

    // Preserve the immutable save-time pin for semantically unchanged rows, even
    // when the form observed a newer effective context. References were validated above.
    for (const allocation of candidate.allocations) {
      const prior = priorAllocations.find(prior => prior.allocationTargetKey === allocation.allocationTargetKey
        && prior.phaseId === allocation.phaseId && prior.basisType === allocation.basisType
        && decimal(prior.basisValue).equals(allocation.basisValue) && decimal(prior.resolvedHours).equals(allocation.resolvedHours));
      if (prior) allocation.phaseRevisionId = prior.phaseRevisionId;
    }
    try {
      validateEstimateValues({
        totals: {
          expectedEffortHours: candidate.expectedEffortHours,
          contingencyHours: candidate.contingencyHours,
          commercialBufferHours: candidate.commercialBufferHours,
          quotedEffortHours: candidate.quotedEffortHours,
        } satisfies EstimateTotals,
        components: candidate.components satisfies EstimateComponentValue[],
        allocationTargets: manifest.allocationTargets,
        allocations: candidate.allocations satisfies PhaseAllocationValue[],
      });
    } catch (error) {
      if (error instanceof EstimateValidationError) {
        throw new ValidationError(error.message, { validationCode: error.code, ...error.details });
      }
      throw error;
    }
    const calculated = await calculateMaintainedEstimate(tx, candidate);
    assertCalculatedValues({
      inputsJson: candidate.inputsJson,
      expectedEffortHours: candidate.expectedEffortHours,
      contingencyHours: candidate.contingencyHours,
      commercialBufferHours: candidate.commercialBufferHours,
      quotedEffortHours: candidate.quotedEffortHours,
      calculationTraceJson: candidate.calculationTraceJson,
      warningsJson: candidate.warningsJson,
      overrideSummary: candidate.overrideSummary,
      components: candidate.components,
    }, calculated);
    Object.assign(candidate, estimateValuesFromCalculation(calculated));
  }

  private async assertPhaseRevisionReferences(
    tx: ScopeSigmaTransaction,
    projectId: string,
    references: readonly { phaseId: string; phaseRevisionId: string; preserved?: boolean }[],
    requireCurrent: boolean,
  ): Promise<void> {
    const revisionIds = [...new Set(references.map((reference) => reference.phaseRevisionId))];
    if (revisionIds.length === 0) {
      return;
    }
    const currentPhase = alias(phaseRevisions, "allocation_current_phase");
    const rows = await tx
      .select({
        lifecycleState: currentPhase.lifecycleState,
        phaseId: phaseRevisions.phaseId,
        revisionId: phaseRevisions.id,
        currentRevisionId: phases.currentRevisionId,
      })
      .from(phaseRevisions)
      .innerJoin(
        phases,
        and(eq(phases.projectId, phaseRevisions.projectId), eq(phases.id, phaseRevisions.phaseId)),
      )
      .innerJoin(currentPhase, and(eq(currentPhase.projectId, phases.projectId), eq(currentPhase.id, phases.currentRevisionId)))
      .where(
        and(eq(phaseRevisions.projectId, projectId), inArray(phaseRevisions.id, revisionIds)),
      );
    const byRevision = new Map(rows.map((row) => [row.revisionId, row]));
    for (const reference of references) {
      const row = byRevision.get(reference.phaseRevisionId);
      if (
        !row ||
        row.phaseId !== reference.phaseId
      ) {
        throw new ValidationError("Phase allocation must pin the matching project phase revision.", {
          ...reference,
          requireCurrent,
        });
      }
      if (row.lifecycleState === "RETIRED" || (requireCurrent && !reference.preserved && row.currentRevisionId !== reference.phaseRevisionId)) {
        throw new ConflictError("The phase context changed. Reload before changing this allocation.", { ...reference, currentRevisionId: row.currentRevisionId });
      }
    }
  }

  private async assertActiveWorkPackage(
    tx: ScopeSigmaTransaction,
    projectId: string,
    scopeItemId: string,
  ): Promise<void> {
    const [scope] = await tx
      .select({ lifecycleState: scopeItems.lifecycleState, nodeType: scopeItemRevisions.nodeType })
      .from(scopeItems)
      .innerJoin(
        scopeItemRevisions,
        and(
          eq(scopeItemRevisions.projectId, scopeItems.projectId),
          eq(scopeItemRevisions.id, scopeItems.currentRevisionId),
        ),
      )
      .where(and(eq(scopeItems.projectId, projectId), eq(scopeItems.id, scopeItemId)));
    if (!scope || scope.lifecycleState !== "ACTIVE" || scope.nodeType !== "WORK_PACKAGE") {
      throw new ValidationError("Only an active WORK_PACKAGE can own an active estimate.", {
        scopeItemId,
      });
    }
  }

  private async loadCurrentEstimate(
    tx: ScopeSigmaTransaction,
    projectId: string,
    estimateId: string,
  ) {
    const [current] = await tx
      .select({
        scopeItemId: estimates.scopeItemId,
        lifecycleState: estimates.lifecycleState,
        revisionId: estimateRevisions.id,
        revisionNumber: estimateRevisions.revisionNumber,
        modelVersionId: estimateRevisions.modelVersionId,
        inputsJson: estimateRevisions.inputsJson,
        expectedEffortHours: estimateRevisions.expectedEffortHours,
        contingencyHours: estimateRevisions.contingencyHours,
        commercialBufferHours: estimateRevisions.commercialBufferHours,
        quotedEffortHours: estimateRevisions.quotedEffortHours,
        calculationTraceJson: estimateRevisions.calculationTraceJson,
        warningsJson: estimateRevisions.warningsJson,
        overrideSummary: estimateRevisions.overrideSummary,
      })
      .from(estimates)
      .innerJoin(
        estimateRevisions,
        and(
          eq(estimateRevisions.projectId, estimates.projectId),
          eq(estimateRevisions.id, estimates.currentRevisionId),
        ),
      )
      .where(and(eq(estimates.projectId, projectId), eq(estimates.id, estimateId)));
    return current;
  }

  private async loadEstimateOwnedState(
    tx: ScopeSigmaTransaction,
    projectId: string,
    revisionId: string,
  ): Promise<EstimateOwnedState> {
    const lookupRows = await tx
      .select({ id: estimateRevisionLookupVersions.lookupSetVersionId })
      .from(estimateRevisionLookupVersions)
      .where(
        and(
          eq(estimateRevisionLookupVersions.projectId, projectId),
          eq(estimateRevisionLookupVersions.estimateRevisionId, revisionId),
        ),
      );
    const componentRows = await tx
      .select()
      .from(estimateComponents)
      .where(
        and(
          eq(estimateComponents.projectId, projectId),
          eq(estimateComponents.estimateRevisionId, revisionId),
        ),
      );
    const allocationRows = await tx
      .select()
      .from(phaseAllocations)
      .where(
        and(
          eq(phaseAllocations.projectId, projectId),
          eq(phaseAllocations.estimateRevisionId, revisionId),
        ),
      );
    return {
      lookupSetVersionIds: lookupRows.map((row) => row.id).sort(),
      components: componentRows,
      allocations: allocationRows,
    };
  }

  private async insertEstimateRevision(
    tx: ScopeSigmaTransaction,
    input: {
      projectId: string;
      estimateId: string;
      revisionId: string;
      scopeItemId: string;
      revisionNumber: number;
      projectSequence: number;
      changeSetId: string;
      actor: Actor;
      lifecycleState: LifecycleState;
      retiredReason: RetiredReason | null;
      candidate: EstimateCandidate;
    },
  ): Promise<void> {
    await tx.insert(estimateRevisions).values({
      id: input.revisionId,
      projectId: input.projectId,
      estimateId: input.estimateId,
      scopeItemId: input.scopeItemId,
      revisionNumber: input.revisionNumber,
      projectSequence: input.projectSequence,
      modelVersionId: input.candidate.modelVersionId,
      inputsJson: input.candidate.inputsJson,
      expectedEffortHours: input.candidate.expectedEffortHours,
      contingencyHours: input.candidate.contingencyHours,
      commercialBufferHours: input.candidate.commercialBufferHours,
      quotedEffortHours: input.candidate.quotedEffortHours,
      calculationTraceJson: input.candidate.calculationTraceJson,
      warningsJson: input.candidate.warningsJson,
      overrideSummary: input.candidate.overrideSummary,
      lifecycleState: input.lifecycleState,
      retiredReason: input.retiredReason,
      changeSetId: input.changeSetId,
      createdBy: input.actor.userId,
      actorAssurance: input.actor.assurance,
    });
    if (input.candidate.lookupSetVersionIds.length > 0) {
      await tx.insert(estimateRevisionLookupVersions).values(
        input.candidate.lookupSetVersionIds.map((lookupSetVersionId) => ({
          projectId: input.projectId,
          estimateRevisionId: input.revisionId,
          lookupSetVersionId,
        })),
      );
    }
    if (input.candidate.components.length > 0) {
      await tx.insert(estimateComponents).values(
        input.candidate.components.map((component) => ({
          id: newUuidV7(),
          projectId: input.projectId,
          estimateRevisionId: input.revisionId,
          ...component,
        })),
      );
    }
    if (input.candidate.allocations.length > 0) {
      await tx.insert(phaseAllocations).values(
        input.candidate.allocations.map((allocation) => ({
          id: newUuidV7(),
          projectId: input.projectId,
          estimateRevisionId: input.revisionId,
          ...allocation,
        })),
      );
    }
  }

  private async loadCurrentPhases(
    tx: ScopeSigmaTransaction,
    projectId: string,
  ): Promise<CurrentPhaseRecord[]> {
    return tx
      .select({
        id: phases.id,
        revisionId: phaseRevisions.id,
        revisionNumber: phaseRevisions.revisionNumber,
        projectSequence: phaseRevisions.projectSequence,
        parentPhaseId: phaseRevisions.parentPhaseId,
        externalSource: phaseRevisions.externalSource,
        externalId: phaseRevisions.externalId,
        phaseCode: phaseRevisions.phaseCode,
        name: phaseRevisions.name,
        sortOrder: phaseRevisions.sortOrder,
        startDate: phaseRevisions.startDate,
        finishDate: phaseRevisions.finishDate,
        workingDurationMinutes: phaseRevisions.workingDurationMinutes,
        calendarName: phaseRevisions.calendarName,
        notes: phaseRevisions.notes,
        lifecycleState: phaseRevisions.lifecycleState,
        endsWithMilestone: phaseRevisions.endsWithMilestone,
        milestoneLabel: phaseRevisions.milestoneLabel,
      })
      .from(phases)
      .innerJoin(
        phaseRevisions,
        and(eq(phaseRevisions.projectId, phases.projectId), eq(phaseRevisions.id, phases.currentRevisionId)),
      )
      .where(eq(phases.projectId, projectId));
  }

  private validatePhases(phasesToValidate: readonly CurrentPhaseRecord[]): void {
    try {
      validatePhaseHierarchy(
        phasesToValidate.filter(phase => phase.lifecycleState === "ACTIVE").map((phase) => ({ id: phase.id, parentPhaseId: phase.parentPhaseId })),
      );
    } catch (error) {
      if (error instanceof PhaseHierarchyError) {
        throw new ValidationError(error.message, { phaseHierarchyCode: error.code });
      }
      throw error;
    }
  }

  private assertPhaseFields(phase: CurrentPhaseRecord): void {
    if ((phase.externalSource === null) !== (phase.externalId === null)) {
      throw new ValidationError("External source and external ID must both be set or both be null.");
    }
    if (phase.startDate && phase.finishDate && phase.finishDate < phase.startDate) {
      throw new ValidationError("Phase finish date cannot precede start date.");
    }
  }

  private async insertPhaseRevision(
    tx: ScopeSigmaTransaction,
    projectId: string,
    changeSetId: string,
    actor: Actor,
    phase: CurrentPhaseRecord,
  ): Promise<void> {
    await tx.insert(phaseRevisions).values({
      id: phase.revisionId,
      projectId,
      phaseId: phase.id,
      revisionNumber: phase.revisionNumber,
      projectSequence: phase.projectSequence,
      parentPhaseId: phase.parentPhaseId,
      externalSource: phase.externalSource,
      externalId: phase.externalId,
      phaseCode: phase.phaseCode,
      name: phase.name,
      sortOrder: phase.sortOrder,
      startDate: phase.startDate,
      finishDate: phase.finishDate,
      workingDurationMinutes: phase.workingDurationMinutes,
      calendarName: phase.calendarName,
      notes: phase.notes,
      lifecycleState: phase.lifecycleState,
      endsWithMilestone: phase.endsWithMilestone,
      milestoneLabel: phase.milestoneLabel,
      changeSetId,
      createdBy: actor.userId,
      actorAssurance: actor.assurance,
    });
  }

  private assertUniqueIds(values: readonly string[], label: string): void {
    if (new Set(values).size !== values.length) {
      throw new ValidationError(`Duplicate ${label} references are not allowed.`);
    }
  }
}
