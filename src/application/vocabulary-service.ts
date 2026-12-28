import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { actorSchema } from "@/application/project-command-schemas";
import { vocabularyRenameSchema, vocabularyRetireSchema } from "@/application/vocabulary-command-schemas";
import { ApplicationError, ConflictError, NotFoundError, ValidationError } from "@/application/errors";
import { ProjectService } from "@/application/project-service";
import type { ProjectMutationOptions } from "@/application/project-lock-timeout";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import { departments, departmentRevisions, tags, tagRevisions, projectDimensionValues, projectDimensionValueRevisions, resourceTypes, resourceTypeRevisions } from "@/db/schema";
import type { VocabularyKind } from "@/contracts/editing";
import { normalizeControlledName, storedTagName } from "@/domain/project-vocabulary";
import { newUuidV7 } from "@/shared/uuid";
import type { LifecycleState } from "@/shared/enumerations";

const context = { projectId: z.uuid(), actor: actorSchema };
const inputSchema = z.discriminatedUnion("action", [vocabularyRenameSchema.extend(context), vocabularyRetireSchema.extend(context)]);

/** Also used by transfer import, after inserting the active definition. */
export async function writeVocabularyRevision(tx: ScopeSigmaTransaction, input: {
  projectId: string; changeSetId: string; actor: z.output<typeof actorSchema>;
  kind: VocabularyKind; id: string; baseRevisionId: string | null;
  name: string; normalizedName?: string; lifecycleState: LifecycleState;
}, sequence: number) {
  const revisionId = newUuidV7();
  const common = { id: revisionId, projectId: input.projectId, entryId: input.id, changeSequence: sequence,
    changeSetId: input.changeSetId, lifecycleState: input.lifecycleState, createdBy: input.actor.userId, actorAssurance: input.actor.assurance };
  const table = input.kind === "TAG" ? tags : input.kind === "DIMENSION_VALUE" ? projectDimensionValues : input.kind === "DEPARTMENT" ? departments : resourceTypes;
  const name = input.kind === "DIMENSION_VALUE" ? { label: input.name } : { name: input.name };
  if (input.kind === "TAG" && input.lifecycleState === "RETIRED" && input.normalizedName === undefined) throw new Error("Tag retirement must carry its stored matching form.");
  const normalizedName = input.kind === "TAG" && input.lifecycleState === "RETIRED" ? input.normalizedName! : storedTagName(input.name);
  const normalized = input.kind === "TAG" ? { normalizedName } : {};
  if (input.kind === "TAG") await tx.insert(tagRevisions).values({ ...common, name: input.name, normalizedName });
  else if (input.kind === "DIMENSION_VALUE") await tx.insert(projectDimensionValueRevisions).values({ ...common, label: input.name });
  else if (input.kind === "DEPARTMENT") await tx.insert(departmentRevisions).values({ ...common, name: input.name });
  else await tx.insert(resourceTypeRevisions).values({ ...common, name: input.name });
  const updated = await tx.update(table).set({ ...name, ...normalized, lifecycleState: input.lifecycleState, currentRevisionId: revisionId })
    .where(and(eq(table.projectId, input.projectId), eq(table.id, input.id), eq(table.lifecycleState, "ACTIVE"),
      input.baseRevisionId === null ? isNull(table.currentRevisionId) : eq(table.currentRevisionId, input.baseRevisionId))).returning({ id: table.id });
  if (!updated.length) throw new ConflictError("This choice changed since it was loaded.");
  return revisionId;
}

export class VocabularyService {
  constructor(readonly database: ScopeSigmaDatabase, private readonly lockOptions?: ProjectMutationOptions) {}
  async execute(input: z.input<typeof inputSchema>) {
    const parsed = inputSchema.parse(input), service = new ProjectService(this.database, this.lockOptions);
    return service.runProjectMutation(parsed, parsed.action === "vocabulary.rename" ? "RENAME_VOCABULARY" : "RETIRE_VOCABULARY", async (tx, sequence) => {
      const { projectId, changeSetId, kind, id, actor } = parsed;
      await service.assertOpenChangeSet(tx, projectId, changeSetId);
      const rows = kind === "TAG" ? await tx.select().from(tags).where(eq(tags.projectId, projectId))
        : kind === "DIMENSION_VALUE" ? await tx.select().from(projectDimensionValues).where(eq(projectDimensionValues.projectId, projectId))
        : kind === "DEPARTMENT" ? await tx.select().from(departments).where(eq(departments.projectId, projectId))
        : await tx.select().from(resourceTypes).where(eq(resourceTypes.projectId, projectId));
      const current = rows.find(row => row.id === id);
      if (!current) throw new NotFoundError("This choice was not found in this project.");
      if (current.currentRevisionId !== parsed.baseRevisionId) throw new ConflictError("This choice changed since it was loaded.");
      if (current.lifecycleState === "RETIRED") throw new ApplicationError({ code: "VOCABULARY_RETIRED", httpStatus: 409, message: "This choice is retired. Retirement cannot be undone." });
      const value = (row: typeof current) => "label" in row ? row.label : row.name;
      const oldName = value(current), name = parsed.action === "vocabulary.rename" ? parsed.name : oldName;
      if (parsed.action === "vocabulary.rename") {
        const collision = rows.some(row => row.id !== id && normalizeControlledName(value(row)) === normalizeControlledName(name)
          && (!("category" in current) || "category" in row && normalizeControlledName(row.category) === normalizeControlledName(current.category))
          && (!("dimensionId" in current) || "dimensionId" in row && row.dimensionId === current.dimensionId));
        if (name === oldName || collision) throw new ValidationError("Check the new name. Nothing was saved.", { issues: [{ path: ["name"], message: collision ? "This name already exists, including retired choices." : "Enter a different name." }] });
      }
      const revisionId = await writeVocabularyRevision(tx, { ...parsed, name, ...(parsed.action === "vocabulary.retire" && "normalizedName" in current ? { normalizedName: current.normalizedName } : {}), lifecycleState: parsed.action === "vocabulary.retire" ? "RETIRED" : "ACTIVE" }, sequence);
      await service.recordAuditEvent(tx, { projectId, changeSetId, projectSequence: sequence, actor,
        eventType: parsed.action === "vocabulary.rename" ? "VOCABULARY_RENAMED" : "VOCABULARY_RETIRED", subjectType: kind,
        subjectId: id, subjectRevisionId: revisionId, summaryJson: { kind, id, oldValue: oldName, newValue: name } });
      return { entityType: kind, entityId: id };
    });
  }
}
