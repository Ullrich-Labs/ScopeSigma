import { authorizeProject, localAccess, mutationAccess, visibleProjectsWhere, type Access } from "./project-access";
import { transferDepartmentName, transferDepartments } from "@/domain/project-transfer/departments";
import { runProjectBootstrap } from "./project-write-protocol";
import { normalizeControlledName } from "@/domain/project-vocabulary";
import { MAX_TRANSFER_ISSUES, transferIssueCollector } from "@/domain/project-transfer/issues";
import { writeVocabularyRevision } from "@/application/vocabulary-service";
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { ApplicationError, IdempotencyConflictError, postgresErrorCode, ValidationError } from "@/application/errors";
import { createApprovedLegacyDefinitions, requireManagedLookup, requireManagedModel } from "@/application/legacy-definitions";
import { actorSchema } from "@/application/project-command-schemas";
import { canonicalJson, projectCreateBusy, requireUnusedProjectCode } from "@/application/project-creation-lock";
import { transferReasonCodes } from "@/contracts/project-transfer";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import * as tables from "@/db/schema";
import { managedLookups, managedModels } from "@/domain/calculators/registry";
import { analyzeProjectTransfer, type TransferAnalysis, type TransferPreview } from "@/domain/project-transfer/analyze";
import { storedTagName } from "@/domain/project-vocabulary";
import { newUuidV7 } from "@/shared/uuid";

export const importPreviewSchema = z.strictObject({ content: z.string(), code: z.string().optional(), name: z.string().optional() });
export const importCommitSchema = z.strictObject({ requestId: z.uuid(), code: z.string(), name: z.string(), content: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  acknowledgedWarningIds: z.array(z.string()), changeSet: z.strictObject({ reasonCode: z.enum(transferReasonCodes), internalReason: z.string().trim().min(1).max(2000), customerExplanation: z.string().trim().min(1).nullable().optional() }) });
export type ImportCommitInput = z.input<typeof importCommitSchema> & { actor: z.input<typeof actorSchema> };
export interface ImportProjectResult { projectId: string; changeSetId: string; committedSequence: number; replayed: boolean }
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const ids = (values: string[]) => [...new Set(values)].sort();
export function transferFingerprint(analysis: TransferAnalysis) {
  return sha(canonicalJson({ models: managedModels, lookups: managedLookups, project: analysis.project,
    calculations: analysis.plan?.items.filter(i => i.estimate).map(i => ({ ref: i.data.ref, totals: i.estimate!.totals, allocations: i.estimate!.allocations })),
    issues: [...analysis.errors, ...analysis.warnings].map(i => i.id).sort() }));
}
function importConflict(code: string, message: string) { return new ApplicationError({ code, message, httpStatus: 409 }); }

export class ProjectImportService {
  constructor(readonly database: ScopeSigmaDatabase, readonly options: { lockTimeoutMs?: number } = {}) {}
  async preview(input: z.input<typeof importPreviewSchema>, access: Access = localAccess): Promise<TransferPreview> {
    const parsed = importPreviewSchema.parse(input);
    const analysis = analyzeProjectTransfer(parsed.content, sha(parsed.content), parsed);
    if (analysis.errors.some(issue => issue.id === "E13:/budget")) throw new ValidationError("File exceeds its transfer size limits.", { issues: analysis.errors });
    const query = this.database.select({ code: tables.projects.code }).from(tables.projects);
    const codes = await (access.mode === "entra" ? query.where(visibleProjectsWhere(access)) : query);
    if (analysis.sourceFormatVersion && codes.some(c => normalizeControlledName(c.code) === normalizeControlledName(analysis.project?.code ?? ""))) {
      // Keep the editable project-code error visible even when the analysis has
      // already filled its presentation allowance (including the E13 marker).
      // The collector reserves its last slot for the truncation marker, so make room at 499.
      if (analysis.errors.length + analysis.warnings.length >= MAX_TRANSFER_ISSUES - 1) {
        if (analysis.warnings.length) {
          analysis.warnings.pop();
          analysis.truncatedIssueCount++;
        } else {
          let lastError = analysis.errors.length - 1;
          while (lastError >= 0 && analysis.errors[lastError]!.id === "E13:/issues") lastError--;
          if (lastError !== -1) {
            analysis.errors.splice(lastError, 1);
            analysis.truncatedIssueCount++;
          }
        }
      }
      transferIssueCollector(analysis)("E2", "/project/code", "Project code already exists."); analysis.plan = null;
    }
    const preview = { ...analysis, fingerprint: transferFingerprint(analysis) };
    const { plan, ...response } = preview;
    void plan;
    return response;
  }
  private async replay(requestId: string, payload: Record<string, unknown>, access: Access, reader: ScopeSigmaDatabase | ScopeSigmaTransaction = this.database): Promise<ImportProjectResult | null> {
    const [receipt] = await reader.select().from(tables.projectMutationRequests).where(eq(tables.projectMutationRequests.requestId, requestId)).limit(1);
    if (!receipt) return null;
    await authorizeProject(reader, access, receipt.projectId, "read");
    if (receipt.commandType !== "IMPORT_PROJECT" || canonicalJson(receipt.requestPayloadJson) !== canonicalJson(payload)) throw new IdempotencyConflictError({ requestId });
    const [changeSet] = await reader.select({ id: tables.changeSets.id }).from(tables.changeSets).where(and(eq(tables.changeSets.projectId, receipt.projectId), eq(tables.changeSets.createdSequence, receipt.committedSequence), eq(tables.changeSets.code, "IMPORT")));
    if (!changeSet) throw new Error("Import receipt has no import change set.");
    return { projectId: receipt.projectId, changeSetId: changeSet.id, committedSequence: receipt.committedSequence, replayed: true };
  }
  async commit(input: ImportCommitInput, requestAccess?: Access): Promise<ImportProjectResult> {
    const { actor, ...body } = input;
    const parsed = importCommitSchema.parse(body), attribution = actorSchema.parse(actor);
    const access = mutationAccess(attribution, requestAccess);
    const actualSha = sha(parsed.content);
    const payload = { actor: attribution, sha256: parsed.sha256, fingerprint: parsed.fingerprint, acknowledgedWarningIds: ids(parsed.acknowledgedWarningIds), code: parsed.code, name: parsed.name, changeSet: parsed.changeSet };
    // Replay precedes analysis, definition bootstrap and duplicate-code checks.
    const replay = await this.replay(parsed.requestId, payload, access);
    if (replay) {
      if (actualSha !== parsed.sha256) throw new IdempotencyConflictError({ requestId: parsed.requestId });
      return replay;
    }
    if (actualSha !== parsed.sha256) throw importConflict("IMPORT_PREVIEW_STALE", "The file or preview changed. Preview it again.");
    const analysis = analyzeProjectTransfer(parsed.content, actualSha, parsed);
    if (transferFingerprint(analysis) !== parsed.fingerprint) throw importConflict("IMPORT_PREVIEW_STALE", "The file or preview changed. Preview it again.");
    if (canonicalJson(ids(parsed.acknowledgedWarningIds)) !== canonicalJson(ids(analysis.warnings.map(w => w.id)))) throw importConflict("IMPORT_WARNINGS_CHANGED", "Acknowledge exactly the warnings in the current preview.");
    if (!analysis.plan || analysis.errors.length) throw new ValidationError("Correct the import errors before committing.", {
      issues: analysis.errors.map(issue => ({ ...issue,
        path: (issue.rule === "E2" ? issue.path.replace(/^\/project/, "") : issue.path).slice(1).split("/").map(part => part.replaceAll("~1", "/").replaceAll("~0", "~")),
      })), truncatedIssueCount: analysis.truncatedIssueCount,
    });
    const plan = analysis.plan;
    const project = analysis.project!;
    try {
      // Advisory only: reject an existing code before global definition writes.
      // The transaction still repeats this check under the shared code lock.
      try { await requireUnusedProjectCode(this.database, project.code); }
      catch (error) {
        if (!(error instanceof ApplicationError) || error.code !== "PROJECT_CODE_EXISTS") throw error;
        // A concurrent same-request commit may have created that code since the
        // first receipt lookup. Preserve replay precedence over duplicate refusal.
        const retry = await this.replay(parsed.requestId, payload, access);
        if (retry) return retry;
        throw error;
      }
      const definitions = await createApprovedLegacyDefinitions(this.database, attribution);
      return await runProjectBootstrap(this.database, {
        code: project.code, name: project.name, actor: attribution, access, requestId: parsed.requestId, commandType: "IMPORT_PROJECT", payload,
        lockTimeoutMs: this.options.lockTimeoutMs ?? 2000, replay: reader => this.replay(parsed.requestId, payload, access, reader),
      }, async (tx, { projectId, sequence }) => {
        const models = { legacy_psp: definitions.modelVersionIds.legacyPsp, direct_hours: definitions.modelVersionIds.directHours, pert: definitions.modelVersionIds.pert,
          service: definitions.modelVersionIds.service, admin_duration: definitions.modelVersionIds.adminDuration };
        for (const key of Object.keys(models) as (keyof typeof models)[]) await requireManagedModel(tx, models[key], key);
        await requireManagedLookup(tx, definitions.lookupVersionIds.baseHours, "base-hours");
        await requireManagedLookup(tx, definitions.lookupVersionIds.planningHours, "planning-hours");
        const changeSetId = newUuidV7();
        const stamp = { projectId, projectSequence: sequence, revisionNumber: 1, changeSetId, createdBy: attribution.userId, actorAssurance: attribution.assurance };
        await tx.insert(tables.changeSets).values({ id: changeSetId, projectId, createdSequence: sequence, code: "IMPORT", ...parsed.changeSet, createdAt: sql`transaction_timestamp()`, closedAt: sql`transaction_timestamp()`, sourceType: "MANUAL", sourceReference: `project-transfer:sha256:${actualSha}`, createdBy: attribution.userId, actorAssurance: attribution.assurance });
        // Generate vocabulary ids sequentially in file order (tags/dimensions have no sort column).
        const resourceRows = (plan.document.resourceTypes ?? []).map((r, sortOrder) => ({ id: newUuidV7(), projectId, ...r, originalName: r.name, sortOrder }));
        const departmentRows = transferDepartments(plan.document).map((d, sortOrder) => ({ id: newUuidV7(), projectId, name: d.name, originalName: d.name, sortOrder, retired: d.retired }));
        const departmentIds = new Map(departmentRows.map(row => [row.name, row.id]));
        const tagRows = (plan.document.tags ?? []).map(t => ({ id: newUuidV7(), projectId, ...t, originalName: t.name, normalizedName: storedTagName(t.name) }));
        const dimensionRows = (plan.document.dimensions ?? []).map(d => ({ id: newUuidV7(), projectId, key: d.key, name: d.name, isMultiValue: d.isMultiValue, valueType: "CONTROLLED" as const }));
        const valueRows = (plan.document.dimensions ?? []).map((d, i) => d.values.map((v, sortOrder) => ({ id: newUuidV7(), projectId, dimensionId: dimensionRows[i]!.id, ...v, originalLabel: v.label, sortOrder })));
        const phaseIds = plan.phases.map(() => ({ id: newUuidV7(), revision: newUuidV7() }));
        const itemIds = plan.items.map(() => ({ id: newUuidV7(), revision: newUuidV7() }));
        // Every statement stays below 250 rows and all writes share this transaction.
        const insert = async <T>(rows: T[], write: (batch: T[]) => PromiseLike<unknown>) => { for (let i = 0; i < rows.length; i += 250) await write(rows.slice(i, i + 250)); };
        await insert(resourceRows, rows => tx.insert(tables.resourceTypes).values(rows));
        await insert(departmentRows.map(({ retired, ...row }) => { void retired; return row; }), rows => tx.insert(tables.departments).values(rows));
        await insert(tagRows, rows => tx.insert(tables.tags).values(rows));
        await insert(dimensionRows, rows => tx.insert(tables.projectDimensions).values(rows));
        await insert(valueRows.flat(), rows => tx.insert(tables.projectDimensionValues).values(rows));
        const vocabularyAudits = [
          ...tagRows.map(row => ({ id: row.id, eventType: "TAG_CREATED", subjectType: "TAG", summaryJson: { category: row.category, name: row.name } })),
          ...valueRows.flat().map(row => ({ id: row.id, eventType: "DIMENSION_VALUE_CREATED", subjectType: "PROJECT_DIMENSION_VALUE", summaryJson: { dimensionId: row.dimensionId, key: row.key, label: row.label } })),
          ...resourceRows.map(row => ({ id: row.id, eventType: "RESOURCE_TYPE_CREATED", subjectType: "RESOURCE_TYPE", summaryJson: { key: row.key, name: row.name } })),
          ...departmentRows.map(row => ({ id: row.id, eventType: "DEPARTMENT_CREATED", subjectType: "DEPARTMENT", summaryJson: { name: row.name } })),
        ].map(row => ({ id: newUuidV7(), projectId, projectSequence: sequence, changeSetId, eventType: row.eventType, subjectType: row.subjectType,
          subjectId: row.id, subjectRevisionId: null, summaryJson: row.summaryJson, createdBy: attribution.userId, actorAssurance: attribution.assurance }));
        await insert(vocabularyAudits, rows => tx.insert(tables.auditEvents).values(rows));
        for (const [kind, rows] of [["TAG", tagRows], ["DIMENSION_VALUE", valueRows.flat()], ["RESOURCE_TYPE", resourceRows], ["DEPARTMENT", departmentRows]] as const) {
          for (const row of rows) if (row.retired) await writeVocabularyRevision(tx, { projectId, changeSetId, actor: attribution, kind, id: row.id,
            baseRevisionId: null, name: "label" in row ? row.label : row.name, ...("normalizedName" in row ? { normalizedName: row.normalizedName } : {}), lifecycleState: "RETIRED" }, sequence);
        }
        await insert(phaseIds.map(p => ({ id: p.id, projectId, currentRevisionId: p.revision })), rows => tx.insert(tables.phases).values(rows));
        await insert(plan.phases.map((p, i) => { const { children, ref, ...fields } = p.data; void children; void ref; return { ...stamp, ...fields, id: phaseIds[i]!.revision, phaseId: phaseIds[i]!.id, parentPhaseId: p.parent === null ? null : phaseIds[p.parent]!.id, sortOrder: p.sortOrder }; }), rows => tx.insert(tables.phaseRevisions).values(rows));
        await insert(itemIds.map(p => ({ id: p.id, projectId, currentRevisionId: p.revision, lifecycleState: "ACTIVE" as const })), rows => tx.insert(tables.scopeItems).values(rows));
        await insert(plan.items.map((p, i) => ({ ...stamp, id: itemIds[i]!.revision, scopeItemId: itemIds[i]!.id, nodeType: p.data.type, parentScopeItemId: p.parent === null ? null : itemIds[p.parent]!.id, sortOrder: p.sortOrder, title: p.data.title, outlineCode: p.data.outlineCode, description: p.data.description,
          // D-208: a work package references its department; a group keeps any legacy text unchanged.
          discipline: p.data.type === "GROUP" ? p.data.discipline : null, departmentId: departmentIds.get(transferDepartmentName(p.data) ?? "") ?? null, actualEffortHours: p.data.type === "WORK_PACKAGE" ? p.data.actualEffortHours ?? null : null, contractType: p.data.type === "WORK_PACKAGE" ? p.data.contractType ?? null : null, completionPercent: p.data.type === "WORK_PACKAGE" ? p.data.completionPercent ?? null : null, statusCode: p.data.statusCode, lifecycleState: "ACTIVE" as const })), rows => tx.insert(tables.scopeItemRevisions).values(rows));
        await insert(plan.items.flatMap((p, i) => p.tags.map(t => ({ projectId, scopeItemRevisionId: itemIds[i]!.revision, tagId: tagRows[t]!.id }))), rows => tx.insert(tables.scopeItemRevisionTags).values(rows));
        await insert(plan.items.flatMap((p, i) => p.values.map(v => ({ projectId, scopeItemRevisionId: itemIds[i]!.revision, dimensionId: dimensionRows[v.dimension]!.id, valueId: valueRows[v.dimension]![v.value]!.id }))), rows => tx.insert(tables.scopeItemRevisionDimensionValues).values(rows));
        await insert(plan.items.flatMap((p, i) => p.resources.map(r => ({ id: newUuidV7(), projectId, scopeItemRevisionId: itemIds[i]!.revision, resourceTypeId: resourceRows[r.resourceType]!.id, phaseId: r.phase === null ? null : phaseIds[r.phase]!.id, phaseRevisionId: r.phase === null ? null : phaseIds[r.phase]!.revision, assignmentUnits: r.assignmentUnits, sortOrder: r.sortOrder }))), rows => tx.insert(tables.scopeItemRevisionResourceAssignments).values(rows));
        const estimateRows: (typeof tables.estimates.$inferInsert)[] = [], revisions: (typeof tables.estimateRevisions.$inferInsert)[] = [], components: (typeof tables.estimateComponents.$inferInsert)[] = [], allocations: (typeof tables.phaseAllocations.$inferInsert)[] = [], lookups: (typeof tables.estimateRevisionLookupVersions.$inferInsert)[] = [];
        for (const [i, p] of plan.items.entries()) {
          if (!p.estimate) continue;
          const e = p.estimate, c = e.calculator, id = newUuidV7(), revision = newUuidV7();
          estimateRows.push({ id, projectId, scopeItemId: itemIds[i]!.id, currentRevisionId: revision, lifecycleState: "ACTIVE" });
          revisions.push({ ...stamp, id: revision, estimateId: id, scopeItemId: itemIds[i]!.id, modelVersionId: models[c.calculatorFamily], inputsJson: c.inputs, ...e.totals, calculationTraceJson: c.trace, warningsJson: c.warnings, overrideSummary: c.overrideSummary, lifecycleState: "ACTIVE" });
          components.push(...c.components.map(component => ({ id: newUuidV7(), projectId, estimateRevisionId: revision, ...component })));
          allocations.push(...e.allocations.map((a, sortOrder) => ({ id: newUuidV7(), projectId, estimateRevisionId: revision, allocationTargetKey: e.target, phaseId: phaseIds[a.phase]!.id, phaseRevisionId: phaseIds[a.phase]!.revision, basisType: "HOURS" as const, basisValue: a.hours, resolvedHours: a.hours, sortOrder })));
          if (c.calculatorFamily === "legacy_psp") lookups.push(...Object.values(definitions.lookupVersionIds).map(lookupSetVersionId => ({ projectId, estimateRevisionId: revision, lookupSetVersionId })));
        }
        await insert(estimateRows, rows => tx.insert(tables.estimates).values(rows));
        await insert(revisions, rows => tx.insert(tables.estimateRevisions).values(rows));
        await insert(components, rows => tx.insert(tables.estimateComponents).values(rows));
        await insert(allocations, rows => tx.insert(tables.phaseAllocations).values(rows));
        await insert(lookups, rows => tx.insert(tables.estimateRevisionLookupVersions).values(rows));
        await tx.insert(tables.auditEvents).values({ id: newUuidV7(), projectId, projectSequence: sequence, changeSetId, eventType: "PROJECT_IMPORTED", subjectType: "PROJECT", subjectId: projectId,
          summaryJson: { source: plan.document.source ?? null, sourceFormatVersion: analysis.sourceFormatVersion, counts: analysis.counts, recalculationCount: analysis.calculationDifferences.length, acknowledgedWarningIds: payload.acknowledgedWarningIds }, createdBy: attribution.userId, actorAssurance: attribution.assurance });
        return { projectId, changeSetId, committedSequence: sequence, replayed: false };
      });
    } catch (error) {
      // The definition bootstrap above shares the creation lock-timeout contract.
      if (postgresErrorCode(error) === "55P03") throw projectCreateBusy();
      throw error;
    }
  }
}
