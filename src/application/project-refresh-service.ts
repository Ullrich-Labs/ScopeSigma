import { lockProjectForWrite, mutationAccess, type Access } from "./project-access";
import { projectLockTimeoutSql, type ProjectMutationOptions } from "./project-lock-timeout";
import type { ProjectTransferDocument } from "@/contracts/project-transfer";
import { PROJECT_TRANSFER_LIMITS, PROJECT_TRANSFER_VERSION } from "@/contracts/project-transfer";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { ApplicationError, IdempotencyConflictError, NotFoundError, postgresErrorCode, ProjectLockTimeoutError, ValidationError } from "./errors";
import { actorSchema } from "./project-command-schemas";
import { importCommitSchema } from "./project-import-service";
import { canonicalJson } from "./project-creation-lock";
import { ProjectService } from "./project-service";
import { readProjectExportSnapshot } from "./project-export-service";
import { mapProjectExport, ProjectExportError } from "./project-export-mapping";
import { readRefreshIdentity } from "./project-refresh-queries";
import { refreshPresentationNames } from "./project-refresh-presentation";
import { createApprovedLegacyDefinitions } from "./legacy-definitions";
import { writeProjectRefresh } from "./project-refresh-write";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import * as t from "@/db/schema";
import { managedLookups, managedModels } from "@/domain/calculators/registry";
import { analyzeProjectTransfer } from "@/domain/project-transfer/analyze";
import { transferIssueCollector } from "@/domain/project-transfer/issues";
import { checkBase } from "@/domain/project-refresh/identity";
import { planProjectRefresh, refreshIssueLimit, type RefreshAnalysis, type RefreshNames, type RefreshPreview, type Resolutions } from "@/domain/project-refresh";

const resolutionsSchema = z.record(z.string(), z.enum(["FILE", "LOCAL"]));
export const refreshPreviewSchema = z.strictObject({ content: z.string(), resolutions: resolutionsSchema.default({}) });
export const refreshCommitSchema = importCommitSchema.omit({ code: true, name: true }).extend({ observedSequence: z.number().int().nonnegative(), resolutions: resolutionsSchema });
export type RefreshCommitInput = z.input<typeof refreshCommitSchema> & { projectId: string; actor: z.input<typeof actorSchema> };
export interface RefreshProjectResult { projectId: string; changeSetId: string; committedSequence: number; replayed: boolean; counts: Record<string, number> }
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const ids = (values: string[]) => [...new Set(values)].sort();
const entries = (values: Resolutions) => Object.entries(values).sort(([a], [b]) => a.localeCompare(b));
function fail(code: string, message: string, httpStatus = 409) { return new ApplicationError({ code, message, httpStatus }); }
function refreshFingerprint(analysis: RefreshAnalysis, projectId: string) {
  return sha(canonicalJson({ projectId, S: analysis.baseSequence, C: analysis.observedSequence, managedModels, managedLookups,
    resolutions: entries(analysis.resolutions), issues: [...analysis.errors, ...analysis.warnings].map(i => i.id).sort(), conflicts: analysis.conflicts.map(c => c.id).sort(), plan: analysis.plan }));
}
export class ProjectRefreshService {
  constructor(readonly database: ScopeSigmaDatabase, readonly options: ProjectMutationOptions = {}) {}
  async analyze(projectId: string, content: string, resolutions: Resolutions): Promise<RefreshAnalysis & { names?: RefreshNames }> {
    // The bounded parser establishes S; no calculation or write occurs here.
    let raw: unknown;
    if (content.length <= PROJECT_TRANSFER_LIMITS.maxBytes) { try { raw = JSON.parse(content); } catch { /* The bounded analysis reports syntax failures. */ } }
    const file = analyzeProjectTransfer(content, sha(content), { estimates: "none", projectIdentity: "refresh", maxIssues: refreshIssueLimit(raw) });
    if (file.errors.some(issue => issue.rule === "E13" && issue.id !== "E13:/issues")) throw new ValidationError("File exceeds its transfer size limits.", { issues: file.errors });
    if (file.errors.some(issue => issue.id === "E13:/issues")) throw new ValidationError("The file has too many problems to list. Correct the reported issues and preview again.", { issues: file.errors });
    const source = file.plan?.document.source ?? (file.sourceFormatVersion && raw && typeof raw === "object" ? (raw as ProjectTransferDocument).source : undefined);
    return this.database.transaction(async tx => {
      const [project] = await tx.select().from(t.projects).where(eq(t.projects.id, projectId));
      if (!project) throw new NotFoundError("Project was not found.", { projectId });
      const sequence = source?.changeSequence, valid = sequence !== undefined && sequence >= 1 && sequence <= project.changeSequence;
      const safeSequence = valid ? sequence : project.changeSequence;
      const identity = await readRefreshIdentity(tx, projectId, safeSequence, project.changeSequence);
      const checks = { errors: [], warnings: [], truncatedIssueCount: 0 };
      checkBase(file.plan?.document ?? { format: "scopesigma.project-transfer", formatVersion: PROJECT_TRANSFER_VERSION, project: { code: project.code, name: project.name }, source }, project.changeSequence, identity, transferIssueCollector(checks));
      try {
        const local = mapProjectExport(await readProjectExportSnapshot(tx, projectId), { exportedAt: "1970-01-01T00:00:00.000Z" });
        // Both reads belong to this repeatable-read snapshot. At the current
        // sequence the base is exactly local, including its transfer ordering.
        const base = valid && !checks.errors.length && sequence !== project.changeSequence
          ? mapProjectExport(await readProjectExportSnapshot(tx, projectId, sequence), { exportedAt: "1970-01-01T00:00:00.000Z" }) : local;
        const result = planProjectRefresh({ file, base, local, identity, resolutions, source });
        // Raw labels are safe only after structural/schema validation completed.
        return { ...result, names: refreshPresentationNames(base, local, file.plan?.document ?? (file.sourceFormatVersion ? raw : undefined)) };
      } catch (error) {
        if (!(error instanceof ProjectExportError)) throw error;
        const empty = { format: "scopesigma.project-transfer", formatVersion: PROJECT_TRANSFER_VERSION, project: { code: project.code, name: project.name }, source: { kind: "EXPORT", changeSequence: project.changeSequence } } as const;
        const result = planProjectRefresh({ file: { ...file, plan: null }, base: empty, local: empty, identity, resolutions, source });
        transferIssueCollector(result)("E26", "/", error.message); return result;
      }
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }
  async preview(projectId: string, input: z.input<typeof refreshPreviewSchema>): Promise<RefreshPreview> {
    const parsed = refreshPreviewSchema.parse(input), analysis = await this.analyze(projectId, parsed.content, parsed.resolutions);
    const { plan, ...preview } = analysis; void plan;
    return { ...preview, fingerprint: refreshFingerprint(analysis, projectId) };
  }
  private async replay(input: RefreshCommitInput, actualSha: string, access: Access): Promise<RefreshProjectResult | null> {
    if (access.mode === "unprotected-local") return this.readReplay(this.database, input, actualSha);
    try {
      return await this.database.transaction(async tx => {
        await tx.execute(projectLockTimeoutSql(this.options.lockTimeoutMs));
        await lockProjectForWrite(tx, access, input.projectId, "write");
        return this.readReplay(tx, input, actualSha);
      }, { isolationLevel: "read committed" });
    } catch (error) {
      if (postgresErrorCode(error) === "55P03") throw new ProjectLockTimeoutError(input.projectId);
      throw error;
    }
  }
  private async readReplay(db: ScopeSigmaDatabase | ScopeSigmaTransaction, input: RefreshCommitInput, actualSha: string): Promise<RefreshProjectResult | null> {
    const [receipt] = await db.select().from(t.projectMutationRequests).where(eq(t.projectMutationRequests.requestId, input.requestId));
    if (!receipt) return null;
    if (receipt.projectId !== input.projectId || receipt.commandType !== "REFRESH_PROJECT" || actualSha !== input.sha256) throw new IdempotencyConflictError({ requestId: input.requestId });
    const [audit] = await db.select().from(t.auditEvents).where(and(eq(t.auditEvents.projectId, input.projectId), eq(t.auditEvents.projectSequence, receipt.committedSequence), eq(t.auditEvents.eventType, "PROJECT_REFRESHED")));
    if (!audit?.changeSetId) throw new Error("Refresh receipt has no refresh audit event.");
    const governors = (audit.summaryJson.governedConflicts ?? {}) as Record<string, string>;
    const effective = Object.fromEntries(Object.entries(input.resolutions).filter(([id]) => !(governors[id] && input.resolutions[governors[id]!] === "FILE")));
    const expected = this.payload(input, receipt.requestPayloadJson.baseSequence as number, effective);
    if (canonicalJson(receipt.requestPayloadJson) !== canonicalJson(expected)) throw new IdempotencyConflictError({ requestId: input.requestId });
    const [change] = await db.select().from(t.changeSets).where(and(eq(t.changeSets.projectId, input.projectId), eq(t.changeSets.id, audit.changeSetId), eq(t.changeSets.createdSequence, receipt.committedSequence), eq(t.changeSets.code, "REFRESH")));
    if (!change) throw new Error("Refresh receipt has no refresh change set.");
    return { projectId: input.projectId, changeSetId: change.id, committedSequence: receipt.committedSequence, replayed: true, counts: audit.summaryJson.counts as Record<string, number> };
  }
  private payload(input: RefreshCommitInput, baseSequence: number, resolutions: Resolutions) {
    return { requestId: input.requestId, actor: actorSchema.parse(input.actor), projectId: input.projectId, sha256: input.sha256, fingerprint: input.fingerprint, observedSequence: input.observedSequence,
      baseSequence, acknowledgedWarningIds: ids(input.acknowledgedWarningIds), resolutions: entries(resolutions), changeSet: input.changeSet };
  }
  async commit(input: RefreshCommitInput): Promise<RefreshProjectResult> {
    const { actor, projectId, ...body } = input, parsed = refreshCommitSchema.parse(body), attribution = actorSchema.parse(actor), normalized = { ...parsed, actor: attribution, projectId: z.uuid().parse(projectId) };
    const access = mutationAccess(attribution, this.options.access);
    const actualSha = sha(parsed.content), replay = await this.replay(normalized, actualSha, access); if (replay) return replay;
    const stale = async () => { const retry = await this.replay(normalized, actualSha, access); if (retry) return retry; throw fail("REFRESH_PREVIEW_STALE", "The project, file or preview changed. Preview it again."); };
    if (actualSha !== parsed.sha256) return stale();
    const analysis = await this.analyze(projectId, parsed.content, parsed.resolutions);
    if (analysis.observedSequence !== parsed.observedSequence || refreshFingerprint(analysis, projectId) !== parsed.fingerprint) return stale();
    if (canonicalJson(ids(parsed.acknowledgedWarningIds)) !== canonicalJson(ids(analysis.warnings.map(w => w.id)))) throw fail("REFRESH_WARNINGS_CHANGED", "Acknowledge exactly the warnings in the current preview.");
    const conflictIds = new Set(analysis.conflicts.map(c => c.id));
    if (analysis.conflicts.some(c => c.required && !analysis.resolutions[c.id]) || Object.keys(parsed.resolutions).some(id => !conflictIds.has(id))) throw fail("REFRESH_RESOLUTIONS_CHANGED", "Choose exactly the current required conflicts and update preview.");
    if (analysis.errors.length) throw new ValidationError("Correct the refresh errors before committing.", { issues: analysis.errors, truncatedIssueCount: analysis.truncatedIssueCount });
    if (analysis.noChanges) throw fail("REFRESH_NO_CHANGES", "The file makes no changes to the project.", 422);
    const payload = this.payload(normalized, analysis.baseSequence, analysis.resolutions);
    const definitions = await createApprovedLegacyDefinitions(this.database, attribution);
    try {
      const result = await new ProjectService(this.database, this.options).runProjectMutation(payload, "REFRESH_PROJECT", async (tx, sequence) => {
        if (sequence - 1 !== parsed.observedSequence) throw fail("REFRESH_PREVIEW_STALE", "The project changed. Preview the refresh again.");
        const changeSetId = await writeProjectRefresh(tx, { projectId, actor: attribution, sequence, analysis, definitions, changeSet: parsed.changeSet, acknowledgedWarningIds: payload.acknowledgedWarningIds });
        return { entityType: "CHANGE_SET", entityId: changeSetId };
      });
      if (result.replayed) { const retry = await this.replay(normalized, actualSha, access); if (retry) return retry; }
      return { projectId, changeSetId: result.entityId, committedSequence: result.committedSequence, replayed: result.replayed, counts: analysis.counts };
    } catch (error) {
      if (error instanceof ApplicationError && error.code === "REFRESH_PREVIEW_STALE") return stale();
      throw error;
    }
  }
}
