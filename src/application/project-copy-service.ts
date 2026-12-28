import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { CopyDestination, CopyPreview, CopyResult } from "@/contracts/project-copy";
import { PROJECT_TRANSFER_LIMITS } from "@/contracts/project-transfer";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import { auditEvents } from "@/db/schema";
import { planCopy } from "@/domain/project-copy/plan";
import { planCopyVocabulary } from "@/domain/project-copy/vocabulary";
import { ApplicationError, ValidationError } from "./errors";
import { authorizeProject, localAccess, type Access, type AuthorizedCopySource } from "./project-access";
import { actorSchema, type Actor } from "./project-command-schemas";
import { assertCopyAccess } from "./project-copy-access";
import { readCopyProject, readCopyRootId, readCopySource, readCopyTarget } from "./project-copy-queries";
import { writeProjectCopy } from "./project-copy-write";
import { canonicalJson } from "./project-creation-lock";
import { ProjectService } from "./project-service";

export const copyId = z.uuid().transform(value => value.toLowerCase());
const choices = z.record(copyId, copyId.nullable()).refine(value => Object.keys(value).length <= PROJECT_TRANSFER_LIMITS.maxScopeItems);
const sequence = z.number().int().nonnegative();
export const copyPreviewSchema = z.strictObject({
  sourceProjectId: copyId,
  fromTemplateLibrary: z.literal(true).optional(),
  sourceItemId: copyId,
  targetParentId: copyId.nullable(),
  sourceSequence: sequence.optional(),
  phaseChoices: choices.default({}),
  resourceChoices: choices.default({}),
  departmentChoices: choices.default({}),
});
export const copyCommitSchema = copyPreviewSchema.extend({
  requestId: copyId,
  sourceSequence: sequence,
  targetSequence: sequence,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  acknowledgedWarningIds: z.array(z.string().max(120)).max(10),
});

const sortedIds = (ids: string[]) => [...new Set(ids)].sort();
const stale = () => new ApplicationError({ code: "COPY_PREVIEW_STALE", message: "The source or target changed. Preview again.", httpStatus: 409 });

export class ProjectCopyService {
  constructor(readonly database: ScopeSigmaDatabase, readonly access: Access = localAccess) {}

  async preview(tx: ScopeSigmaTransaction, projectId: string, input: z.input<typeof copyPreviewSchema>): Promise<CopyPreview> {
    const parsed = copyPreviewSchema.parse(input);
    const source = await assertCopyAccess(tx, this.access, parsed.sourceProjectId, parsed.fromTemplateLibrary);
    return (await analyzeCopy(tx, copyId.parse(projectId), parsed, source)).preview;
  }

  async commit(projectId: string, input: z.input<typeof copyCommitSchema>, actor: Actor): Promise<CopyResult> {
    const parsed = copyCommitSchema.parse(input);
    projectId = copyId.parse(projectId);
    const payload = { ...parsed, projectId, actor: actorSchema.parse(actor), acknowledgedWarningIds: sortedIds(parsed.acknowledgedWarningIds) };
    let sourceProject: AuthorizedCopySource | undefined;
    const authorize = async (tx: ScopeSigmaTransaction) => {
      sourceProject = await assertCopyAccess(tx, this.access, parsed.sourceProjectId, parsed.fromTemplateLibrary);
    };
    const service = new ProjectService(this.database, { access: this.access });
    const result = await service.runProjectMutation(payload, "COPY_SCOPE", async (tx, sequence) => {
      if (sequence - 1 !== parsed.targetSequence) throw stale();
      const { preview, ...analysis } = await analyzeCopy(tx, projectId, parsed, sourceProject);
      if (preview.fingerprint !== parsed.fingerprint) throw stale();
      if (canonicalJson(payload.acknowledgedWarningIds) !== canonicalJson(sortedIds(preview.warnings.map(warning => warning.id)))) {
        throw new ApplicationError({ code: "COPY_WARNINGS_CHANGED", message: "Acknowledge the warnings in the current preview.", httpStatus: 409 });
      }
      if (!preview.canCommit) throw new ValidationError("Resolve the copy issues and preview again.", { issues: preview.errors });
      const written = await writeProjectCopy(tx, { ...analysis, projectId, sequence, actor: payload.actor, acknowledgedWarningIds: payload.acknowledgedWarningIds });
      return { entityType: "CHANGE_SET", entityId: written.changeSetId };
    }, { authorize });
    const [audit] = await this.database.select({ rootId: auditEvents.subjectId, summary: auditEvents.summaryJson }).from(auditEvents)
      .where(and(eq(auditEvents.projectId, projectId), eq(auditEvents.changeSetId, result.entityId), eq(auditEvents.eventType, "SCOPE_COPIED")));
    if (!audit) throw new Error("Copy receipt has no copy audit event.");
    return { projectId, scopeItemId: audit.rootId, changeSetId: result.entityId, itemCount: audit.summary.itemCount as number,
      committedSequence: result.committedSequence, replayed: result.replayed };
  }
}

async function analyzeCopy(tx: ScopeSigmaTransaction, projectId: string, input: CopyDestination & { sourceSequence?: number }, authorizedSource: AuthorizedCopySource | undefined) {
  const { sourceProjectId, sourceItemId, targetParentId, phaseChoices, resourceChoices } = input;
  const departmentChoices = input.departmentChoices ?? {};
  if (sourceProjectId === projectId) throw new ValidationError("Choose another project to receive the copy.");
  const sourceAtAuthorization = authorizedSource ?? await authorizeProject(tx, localAccess, sourceProjectId, "read", { visibleOnly: true });
  const sourceProject = { ...sourceAtAuthorization };
  const targetProject = await readCopyProject(tx, projectId);
  if (targetProject.status !== "ACTIVE") throw new ValidationError("Choose an active target project.");
  if (input.sourceSequence !== undefined) {
    if (sourceProject.isTemplate && input.sourceSequence !== sourceProject.sequence) throw stale();
    if (input.sourceSequence > sourceProject.sequence) throw new ValidationError("The source snapshot is no longer available.");
    sourceProject.sequence = input.sourceSequence;
  }
  const source = await readCopySource(tx, sourceProjectId, sourceItemId, sourceProject.sequence);
  if (input.fromTemplateLibrary) {
    const item = source.items.find(row => row.id === sourceItemId);
    const rootId = await readCopyRootId(tx, sourceProjectId, sourceProject.sequence);
    if (!rootId || item?.nodeType !== "GROUP" || item.parentId !== rootId) {
      throw new ValidationError("Choose a current top-level group from the template library.");
    }
  }
  const target = await readCopyTarget(tx, projectId, targetParentId, targetProject.sequence);
  const targetPhases = target.phaseChoices;
  const plan = planCopy({
    items: source.items, sourceItemId, targetParentId, appendSortOrder: target.appendSortOrder,
    sourcePhases: source.phases, sourceResourceTypes: source.resourceTypes, targetPhases,
    targetResourceTypes: target.resourceTypes, phaseChoices, resourceChoices,
    sourceDepartments: source.departments, targetDepartments: target.departments, targetDepartmentNames: target.departmentNames, departmentChoices,
  });
  const vocabulary = planCopyVocabulary({ tags: source.tagLinks, dimensions: source.dimensionLinks }, target);
  const errors = [...plan.errors, ...vocabulary.errors];
  const fingerprint = createHash("sha256").update(canonicalJson({
    projectId, targetSequence: targetProject.sequence, sourceProject, sourceItemId, targetParentId, phaseChoices, resourceChoices, departmentChoices,
    issues: [...errors, ...plan.warnings].map(issue => issue.id).sort(),
    plan, vocabulary, source, phaseRevisions: target.phases.map(row => [row.phaseId, row.id]),
  }), "utf8").digest("hex");
  const dimensionNames = new Map([...target.dimensions, ...vocabulary.dimensions].map(dimension => [dimension.key, dimension.name]));
  const preview: CopyPreview = {
    sourceSequence: sourceProject.sequence, targetSequence: targetProject.sequence, fingerprint,
    canCommit: !plan.unresolved && errors.length === 0,
    itemCount: plan.items.length, estimateCount: source.estimates.length,
    phaseMappings: plan.phaseMappings, resourceMappings: plan.resourceMappings, departmentMappings: plan.departmentMappings,
    targetPhases, targetResourceTypes: target.resourceTypes.map(({ id, name, label }) => ({ id, name, label })),
    targetDepartments: target.departments,
    additions: [
      ...vocabulary.tags.map(row => `Tag · ${row.category}: ${row.name}`),
      ...vocabulary.dimensions.map(row => `Dimension · ${row.name}`),
      ...vocabulary.values.map(row => `Dimension value · ${dimensionNames.get(row.dimensionKey)}: ${row.label}`),
      ...plan.departmentMappings.flatMap(row => row.outcome === "added" ? [`Department/Expertise · ${row.source.name}`] : []),
    ],
    warnings: plan.warnings, errors,
  };
  return { preview, sourceProject, source, target, plan, vocabulary };
}
