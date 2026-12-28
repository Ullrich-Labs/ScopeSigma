import { lockProjectForPreflight, lockProjectForWrite, mutationAccess, type Access } from "./project-access";
import { actorSchema } from "@/application/project-command-schemas";
import { resolvePhase } from "@/domain/phases/resolution";
import { phaseDto } from "@/application/phase-resolution-queries";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import {
  ConflictError,
  NotFoundError,
  postgresErrorCode,
  ProjectLockTimeoutError,
  ValidationError,
} from "@/application/errors";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import {
  baselineEstimateRevisions,
  baselinePhaseRevisions,
  baselines,
  baselineScopeItemRevisions,
  calculationModelVersions,
  estimateComponents,
  estimateRevisionLookupVersions,
  estimateRevisions,
  estimates,
  phaseAllocations,
  phaseRevisions,
  phases,
  projectDimensionValues,
  scopeItemRevisionDimensionValues,
  scopeItemRevisionResourceAssignments,
  scopeItemRevisions,
  scopeItemRevisionTags,
  scopeItems,
} from "@/db/schema";
import {
  EstimateValidationError,
  validateEstimateValues,
} from "@/domain/estimation/validate-estimate";
import { newUuidV7 } from "@/shared/uuid";
import type { LifecycleState, ScopeNodeType } from "@/shared/enumerations";

const createBaselineSchema = z.object({
  projectId: z.string().uuid(),
  name: z.string().trim().min(1).max(300),
  versionLabel: z.string().trim().min(1).max(100).nullable().optional(),
  observedSequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  actor: actorSchema,
});

interface BaselinePreflightIssue {
  code: string;
  message: string;
  subjectId?: string;
}

export interface BaselinePreflightResult {
  projectId: string;
  snapshotSequence: number;
  scopeRevisionIds: string[];
  estimateRevisionIds: string[];
  phaseRevisionIds: string[];
  issues: BaselinePreflightIssue[];
  valid: boolean;
}

interface BaselineCandidateState {
  snapshotSequence: number;
  scopes: Array<{
    scopeItemId: string;
    revisionId: string;
    nodeType: ScopeNodeType;
    outlineCode: string | null;
    title: string;
    parentScopeItemId: string | null;
    lifecycleState: LifecycleState;
  }>;
  estimates: Array<{
    estimateId: string;
    scopeItemId: string;
    revisionId: string;
    modelVersionId: string;
    expectedEffortHours: string;
    contingencyHours: string;
    commercialBufferHours: string;
    quotedEffortHours: string;
  }>;
  phaseRows: Array<{ phaseId: string; revisionId: string }>;
  issues: BaselinePreflightIssue[];
}

export class BaselineService {
  readonly lockTimeoutMs: number;
  readonly afterProjectLock?: () => Promise<void>;

  constructor(
    readonly database: ScopeSigmaDatabase,
    options?: { lockTimeoutMs?: number; afterProjectLock?: () => Promise<void> },
  ) {
    this.lockTimeoutMs = options?.lockTimeoutMs ?? 2_000;
    this.afterProjectLock = options?.afterProjectLock;
  }

  async preflight(projectId: string): Promise<BaselinePreflightResult> {
    try {
      return await this.database.transaction(
        async (tx) => {
          await tx.execute(
            sql`select set_config('lock_timeout', ${`${this.lockTimeoutMs}ms`}, true)`,
          );
          const project = await lockProjectForPreflight(tx, projectId);
          const state = await this.loadAndValidateCandidate(tx, projectId, project.changeSequence);
          const [existing] = await tx.select({ id: baselines.id }).from(baselines).where(and(
            eq(baselines.projectId, projectId), eq(baselines.snapshotSequence, project.changeSequence),
          ));
          if (existing) state.issues.push({ code: "BASELINE_ALREADY_EXISTS",
            message: "A baseline already captures this project sequence. Make a project change before creating another.",
            subjectId: existing.id });
          return this.toPreflight(projectId, state);
        },
        { isolationLevel: "read committed", accessMode: "read write" },
      );
    } catch (error) {
      if (postgresErrorCode(error) === "55P03") {
        throw new ProjectLockTimeoutError(projectId);
      }
      throw error;
    }
  }

  async createBaseline(input: z.input<typeof createBaselineSchema>, requestAccess?: Access) {
    const parsed = createBaselineSchema.parse(input);
    const access = mutationAccess(parsed.actor, requestAccess);
    try {
      return await this.database.transaction(
        async (tx) => {
          await tx.execute(
            sql`select set_config('lock_timeout', ${`${this.lockTimeoutMs}ms`}, true)`,
          );
          const project = await lockProjectForWrite(tx, access, parsed.projectId, "write");
          if (this.afterProjectLock) {
            await this.afterProjectLock();
          }
          if (parsed.observedSequence !== undefined && parsed.observedSequence !== project.changeSequence) {
            throw new ConflictError("The project changed after preflight. Run preflight again before creating a baseline.", {
              observedSequence: parsed.observedSequence, currentSequence: project.changeSequence,
            });
          }
          const [existing] = await tx
            .select({ id: baselines.id })
            .from(baselines)
            .where(
              and(
                eq(baselines.projectId, parsed.projectId),
                eq(baselines.snapshotSequence, project.changeSequence),
              ),
            );
          if (existing) {
            throw new ConflictError("A baseline already exists for the current project sequence.", {
              baselineId: existing.id,
              snapshotSequence: project.changeSequence,
            });
          }

          const state = await this.loadAndValidateCandidate(
            tx,
            parsed.projectId,
            project.changeSequence,
          );
          if (state.issues.length > 0) {
            throw new ValidationError("Project state is not valid for a whole-project baseline.", {
              snapshotSequence: state.snapshotSequence,
              issues: state.issues,
            });
          }

          const baselineId = newUuidV7();
          await tx.insert(baselines).values({
            id: baselineId,
            projectId: parsed.projectId,
            name: parsed.name,
            versionLabel: parsed.versionLabel ?? null,
            snapshotSequence: state.snapshotSequence,
            phaseResolutionMode: "CAPTURED_PHASE",
            createdBy: parsed.actor.userId,
            actorAssurance: parsed.actor.assurance,
          });
          if (state.scopes.length > 0) {
            await tx.insert(baselineScopeItemRevisions).values(
              state.scopes.map((scope) => ({
                projectId: parsed.projectId,
                baselineId,
                scopeItemId: scope.scopeItemId,
                scopeItemRevisionId: scope.revisionId,
              })),
            );
          }
          if (state.estimates.length > 0) {
            await tx.insert(baselineEstimateRevisions).values(
              state.estimates.map((estimate) => ({
                projectId: parsed.projectId,
                baselineId,
                estimateId: estimate.estimateId,
                estimateRevisionId: estimate.revisionId,
              })),
            );
          }
          if (state.phaseRows.length > 0) {
            await tx.insert(baselinePhaseRevisions).values(
              state.phaseRows.map((phase) => ({
                projectId: parsed.projectId,
                baselineId,
                phaseId: phase.phaseId,
                phaseRevisionId: phase.revisionId,
              })),
            );
          }
          return {
            baselineId,
            phaseResolutionMode: "CAPTURED_PHASE" as const,
            projectId: parsed.projectId,
            snapshotSequence: state.snapshotSequence,
            scopeCount: state.scopes.length,
            estimateCount: state.estimates.length,
            phaseCount: state.phaseRows.length,
          };
        },
        { isolationLevel: "read committed", accessMode: "read write" },
      );
    } catch (error) {
      if (postgresErrorCode(error) === "55P03") {
        throw new ProjectLockTimeoutError(parsed.projectId);
      }
      throw error;
    }
  }

  async reconstruct(baselineId: string) {
    const [baseline] = await this.database
      .select()
      .from(baselines)
      .where(eq(baselines.id, baselineId));
    if (!baseline) {
      throw new NotFoundError("Baseline was not found.", { baselineId });
    }
    const scopeRows = await this.database
      .select({
        scopeItemId: baselineScopeItemRevisions.scopeItemId,
        revisionId: scopeItemRevisions.id,
        revisionNumber: scopeItemRevisions.revisionNumber,
        parentScopeItemId: scopeItemRevisions.parentScopeItemId,
        nodeType: scopeItemRevisions.nodeType,
        outlineCode: scopeItemRevisions.outlineCode,
        title: scopeItemRevisions.title,
        lifecycleState: scopeItemRevisions.lifecycleState,
      })
      .from(baselineScopeItemRevisions)
      .innerJoin(
        scopeItemRevisions,
        and(
          eq(scopeItemRevisions.projectId, baselineScopeItemRevisions.projectId),
          eq(scopeItemRevisions.id, baselineScopeItemRevisions.scopeItemRevisionId),
        ),
      )
      .where(eq(baselineScopeItemRevisions.baselineId, baselineId));
    const estimateRows = await this.database
      .select({
        estimateId: baselineEstimateRevisions.estimateId,
        revisionId: estimateRevisions.id,
        scopeItemId: estimateRevisions.scopeItemId,
        revisionNumber: estimateRevisions.revisionNumber,
        modelVersionId: estimateRevisions.modelVersionId,
        expectedEffortHours: estimateRevisions.expectedEffortHours,
        contingencyHours: estimateRevisions.contingencyHours,
        commercialBufferHours: estimateRevisions.commercialBufferHours,
        quotedEffortHours: estimateRevisions.quotedEffortHours,
      })
      .from(baselineEstimateRevisions)
      .innerJoin(
        estimateRevisions,
        and(
          eq(estimateRevisions.projectId, baselineEstimateRevisions.projectId),
          eq(estimateRevisions.id, baselineEstimateRevisions.estimateRevisionId),
        ),
      )
      .where(eq(baselineEstimateRevisions.baselineId, baselineId));
    const phaseRows = await this.database
      .select({
        phaseId: baselinePhaseRevisions.phaseId,
        revisionId: phaseRevisions.id,
        revisionNumber: phaseRevisions.revisionNumber,
        parentPhaseId: phaseRevisions.parentPhaseId,
        phaseCode: phaseRevisions.phaseCode,
        name: phaseRevisions.name,
        lifecycleState: phaseRevisions.lifecycleState,
        endsWithMilestone: phaseRevisions.endsWithMilestone,
        milestoneLabel: phaseRevisions.milestoneLabel,
        workingDurationMinutes: phaseRevisions.workingDurationMinutes,
        startDate: phaseRevisions.startDate, finishDate: phaseRevisions.finishDate, calendarName: phaseRevisions.calendarName,
      })
      .from(baselinePhaseRevisions)
      .innerJoin(
        phaseRevisions,
        and(
          eq(phaseRevisions.projectId, baselinePhaseRevisions.projectId),
          eq(phaseRevisions.id, baselinePhaseRevisions.phaseRevisionId),
        ),
      )
      .where(eq(baselinePhaseRevisions.baselineId, baselineId));

    const scopeRevisionIds = scopeRows.map((row) => row.revisionId);
    const estimateRevisionIds = estimateRows.map((row) => row.revisionId);
    const tagRows =
      scopeRevisionIds.length === 0
        ? []
        : await this.database
            .select({
              revisionId: scopeItemRevisionTags.scopeItemRevisionId,
              tagId: scopeItemRevisionTags.tagId,
            })
            .from(scopeItemRevisionTags)
            .where(
              and(
                eq(scopeItemRevisionTags.projectId, baseline.projectId),
                inArray(scopeItemRevisionTags.scopeItemRevisionId, scopeRevisionIds),
              ),
            );
    const dimensionRows =
      scopeRevisionIds.length === 0
        ? []
        : await this.database
            .select({
              revisionId: scopeItemRevisionDimensionValues.scopeItemRevisionId,
              dimensionId: scopeItemRevisionDimensionValues.dimensionId,
              valueId: projectDimensionValues.id,
            })
            .from(scopeItemRevisionDimensionValues)
            .innerJoin(
              projectDimensionValues,
              and(
                eq(projectDimensionValues.projectId, scopeItemRevisionDimensionValues.projectId),
                eq(projectDimensionValues.id, scopeItemRevisionDimensionValues.valueId),
              ),
            )
            .where(
              and(
                eq(scopeItemRevisionDimensionValues.projectId, baseline.projectId),
                inArray(scopeItemRevisionDimensionValues.scopeItemRevisionId, scopeRevisionIds),
              ),
            );
    const resourceRows =
      scopeRevisionIds.length === 0
        ? []
        : await this.database
            .select()
            .from(scopeItemRevisionResourceAssignments)
            .where(
              and(
                eq(scopeItemRevisionResourceAssignments.projectId, baseline.projectId),
                inArray(
                  scopeItemRevisionResourceAssignments.scopeItemRevisionId,
                  scopeRevisionIds,
                ),
              ),
            );
    const componentRows =
      estimateRevisionIds.length === 0
        ? []
        : await this.database
            .select()
            .from(estimateComponents)
            .where(
              and(
                eq(estimateComponents.projectId, baseline.projectId),
                inArray(estimateComponents.estimateRevisionId, estimateRevisionIds),
              ),
            );
    const allocationRows =
      estimateRevisionIds.length === 0
        ? []
        : await this.database
            .select()
            .from(phaseAllocations)
            .where(
              and(
                eq(phaseAllocations.projectId, baseline.projectId),
                inArray(phaseAllocations.estimateRevisionId, estimateRevisionIds),
              ),
            );
    const lookupRows =
      estimateRevisionIds.length === 0
        ? []
        : await this.database
            .select()
            .from(estimateRevisionLookupVersions)
            .where(
              and(
                eq(estimateRevisionLookupVersions.projectId, baseline.projectId),
                inArray(estimateRevisionLookupVersions.estimateRevisionId, estimateRevisionIds),
              ),
            );

    const savedIds = [...new Set([...resourceRows.flatMap(row => row.phaseRevisionId ? [row.phaseRevisionId] : []), ...allocationRows.map(row => row.phaseRevisionId)])];
    const saved = baseline.phaseResolutionMode === "LEGACY_PINNED" && savedIds.length
      ? await this.database.select().from(phaseRevisions).where(and(eq(phaseRevisions.projectId, baseline.projectId), inArray(phaseRevisions.id, savedIds))) : [];
    const captured = new Map(phaseRows.map(row => [row.phaseId, { id: row.phaseId, revisionId: row.revisionId, revisionNumber: row.revisionNumber,
      code: row.phaseCode, name: row.name, lifecycleState: row.lifecycleState,
      endsWithMilestone: row.endsWithMilestone, milestoneLabel: row.milestoneLabel, workingDurationMinutes: row.workingDurationMinutes, startDate: row.startDate, finishDate: row.finishDate, calendarName: row.calendarName }]));
    const context = baseline.phaseResolutionMode === "CAPTURED_PHASE" ? { mode: "CAPTURED_PHASE" as const, phases: captured }
      : { mode: "LEGACY_PINNED" as const, revisions: new Map(saved.map(row => [row.id, phaseDto(row)])) };
    const effective = (phaseId: string, pin: string) => resolvePhase(context, phaseId, pin);
    return {
      baseline,
      scopes: scopeRows.map((scope) => ({
        ...scope,
        tagIds: tagRows
          .filter((row) => row.revisionId === scope.revisionId)
          .map((row) => row.tagId)
          .sort(),
        dimensionValues: dimensionRows
          .filter((row) => row.revisionId === scope.revisionId)
          .map((row) => ({ dimensionId: row.dimensionId, valueId: row.valueId })),
        resourceAssignments: resourceRows.filter(row => row.scopeItemRevisionId === scope.revisionId)
          .map(row => ({ ...row, savedPhaseRevisionId: row.phaseRevisionId,
            effectivePhase: row.phaseId && row.phaseRevisionId ? effective(row.phaseId, row.phaseRevisionId) : null })),
      })),
      estimates: estimateRows.map((estimate) => ({
        ...estimate,
        lookupSetVersionIds: lookupRows
          .filter((row) => row.estimateRevisionId === estimate.revisionId)
          .map((row) => row.lookupSetVersionId)
          .sort(),
        components: componentRows
          .filter((row) => row.estimateRevisionId === estimate.revisionId)
          .sort((left, right) => left.sortOrder - right.sortOrder),
        allocations: allocationRows
          .filter((row) => row.estimateRevisionId === estimate.revisionId)
          .sort((left, right) => left.sortOrder - right.sortOrder)
          .map(row => ({ ...row, savedPhaseRevisionId: row.phaseRevisionId, effectivePhase: effective(row.phaseId, row.phaseRevisionId) })),
      })),
      phases: phaseRows.sort((left, right) => left.name.localeCompare(right.name)),
    };
  }

  private toPreflight(projectId: string, state: BaselineCandidateState): BaselinePreflightResult {
    return {
      projectId,
      snapshotSequence: state.snapshotSequence,
      scopeRevisionIds: state.scopes.map((scope) => scope.revisionId).sort(),
      estimateRevisionIds: state.estimates.map((estimate) => estimate.revisionId).sort(),
      phaseRevisionIds: state.phaseRows.map((phase) => phase.revisionId).sort(),
      issues: state.issues,
      valid: state.issues.length === 0,
    };
  }

  private async loadAndValidateCandidate(
    tx: ScopeSigmaTransaction,
    projectId: string,
    snapshotSequence: number,
  ): Promise<BaselineCandidateState> {
    const allScopes = await tx
      .select({
        scopeItemId: scopeItems.id,
        revisionId: scopeItemRevisions.id,
        nodeType: scopeItemRevisions.nodeType,
        outlineCode: scopeItemRevisions.outlineCode,
        title: scopeItemRevisions.title,
        parentScopeItemId: scopeItemRevisions.parentScopeItemId,
        lifecycleState: scopeItems.lifecycleState,
      })
      .from(scopeItems)
      .innerJoin(
        scopeItemRevisions,
        and(
          eq(scopeItemRevisions.projectId, scopeItems.projectId),
          eq(scopeItemRevisions.id, scopeItems.currentRevisionId),
        ),
      )
      .where(eq(scopeItems.projectId, projectId));
    const scopes = allScopes.filter((scope) => scope.lifecycleState === "ACTIVE");
    const currentEstimates = await tx
      .select({
        estimateId: estimates.id,
        scopeItemId: estimates.scopeItemId,
        revisionId: estimateRevisions.id,
        modelVersionId: estimateRevisions.modelVersionId,
        expectedEffortHours: estimateRevisions.expectedEffortHours,
        contingencyHours: estimateRevisions.contingencyHours,
        commercialBufferHours: estimateRevisions.commercialBufferHours,
        quotedEffortHours: estimateRevisions.quotedEffortHours,
      })
      .from(estimates)
      .innerJoin(
        estimateRevisions,
        and(
          eq(estimateRevisions.projectId, estimates.projectId),
          eq(estimateRevisions.id, estimates.currentRevisionId),
        ),
      )
      .where(and(eq(estimates.projectId, projectId), eq(estimates.lifecycleState, "ACTIVE")));
    const phaseRows = await tx
      .select({ phaseId: phases.id, revisionId: phaseRevisions.id })
      .from(phases)
      .innerJoin(
        phaseRevisions,
        and(eq(phaseRevisions.projectId, phases.projectId), eq(phaseRevisions.id, phases.currentRevisionId)),
      )
      .where(eq(phases.projectId, projectId));
    const issues: BaselinePreflightIssue[] = [];
    const scopeById = new Map(scopes.map((scope) => [scope.scopeItemId, scope]));
    const roots = scopes.filter((scope) => scope.parentScopeItemId === null);
    if (roots.length !== 1) {
      issues.push({
        code: "SCOPE_ROOT_COUNT",
        message: "A baseline requires exactly one active project root.",
      });
    }
    for (const scope of scopes) {
      if (scope.parentScopeItemId && !scopeById.has(scope.parentScopeItemId)) {
        issues.push({
          code: "HIERARCHY_NOT_CLOSED",
          message: "An active scope item is missing an active ancestor.",
          subjectId: scope.scopeItemId,
        });
      }
    }
    const activeWorkPackages = scopes.filter((scope) => scope.nodeType === "WORK_PACKAGE");
    const estimateByScopeId = new Map(
      currentEstimates.map((estimate) => [estimate.scopeItemId, estimate]),
    );
    for (const workPackage of activeWorkPackages) {
      if (!estimateByScopeId.has(workPackage.scopeItemId)) {
        issues.push({
          code: "WORK_PACKAGE_ESTIMATE_MISSING",
          message: `${workPackage.outlineCode ? `${workPackage.outlineCode} — ` : ""}${workPackage.title}: an active complete estimate is required.`,
          subjectId: workPackage.scopeItemId,
        });
      }
    }
    for (const estimate of currentEstimates) {
      const owner = scopeById.get(estimate.scopeItemId);
      if (!owner || owner.nodeType !== "WORK_PACKAGE") {
        issues.push({
          code: "ESTIMATE_OWNER_INVALID",
          message: "An active estimate is not owned by an active work package.",
          subjectId: estimate.estimateId,
        });
      }
    }

    const estimateRevisionIds = currentEstimates.map((estimate) => estimate.revisionId);
    const modelVersionIds = [...new Set(currentEstimates.map((estimate) => estimate.modelVersionId))];
    const models =
      modelVersionIds.length === 0
        ? []
        : await tx
            .select({
              id: calculationModelVersions.id,
              status: calculationModelVersions.status,
              manifest: calculationModelVersions.componentManifestJson,
            })
            .from(calculationModelVersions)
            .where(inArray(calculationModelVersions.id, modelVersionIds));
    const manifests = new Map(models.map((model) => [model.id, model]));
    const components =
      estimateRevisionIds.length === 0
        ? []
        : await tx
            .select()
            .from(estimateComponents)
            .where(
              and(
                eq(estimateComponents.projectId, projectId),
                inArray(estimateComponents.estimateRevisionId, estimateRevisionIds),
              ),
            );
    const allocations =
      estimateRevisionIds.length === 0
        ? []
        : await tx
            .select()
            .from(phaseAllocations)
            .where(
              and(
                eq(phaseAllocations.projectId, projectId),
                inArray(phaseAllocations.estimateRevisionId, estimateRevisionIds),
              ),
            );

    for (const estimate of currentEstimates) {
      const model = manifests.get(estimate.modelVersionId);
      if (!model || model.status === "DRAFT") {
        issues.push({
          code: "MODEL_NOT_PUBLISHED",
          message: "An active estimate does not pin a published immutable model.",
          subjectId: estimate.estimateId,
        });
        continue;
      }
      try {
        validateEstimateValues({
          totals: {
            expectedEffortHours: estimate.expectedEffortHours,
            contingencyHours: estimate.contingencyHours,
            commercialBufferHours: estimate.commercialBufferHours,
            quotedEffortHours: estimate.quotedEffortHours,
          },
          components: components.filter(
            (component) => component.estimateRevisionId === estimate.revisionId,
          ),
          allocationTargets: model.manifest.allocationTargets,
          allocations: allocations.filter(
            (allocation) => allocation.estimateRevisionId === estimate.revisionId,
          ),
        });
      } catch (error) {
        if (error instanceof EstimateValidationError) {
          issues.push({
            code: error.code,
            message: error.message,
            subjectId: estimate.estimateId,
          });
        } else {
          throw error;
        }
      }
    }

    return {
      snapshotSequence,
      scopes,
      estimates: currentEstimates,
      phaseRows,
      issues,
    };
  }
}
