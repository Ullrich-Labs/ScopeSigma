import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { TemplateProject } from "@/contracts/project-template";
import type { ScopeSigmaDatabase } from "@/db/client";
import { changeSets, projects, projectTemplateRevisions, scopeItems, scopeItemRevisions } from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";
import { ConflictError } from "./errors";
import { visibleTemplateProject, type Access } from "./project-access";
import { actorSchema } from "./project-command-schemas";
import { ProjectService } from "./project-service";

export const templateSettingRequest = z.strictObject({ requestId: z.uuid(), baseRevisionId: z.uuid().nullable(), isTemplate: z.boolean() });
const settingCommand = templateSettingRequest.extend({ projectId: z.uuid(), actor: actorSchema });

export async function setProjectTemplate(database: ScopeSigmaDatabase, access: Access, input: z.input<typeof settingCommand>) {
  const parsed = settingCommand.parse(input);
  const { projectId, actor, isTemplate } = parsed;
  const service = new ProjectService(database, { access });
  return service.runProjectMutation(parsed, "SET_PROJECT_TEMPLATE", async (tx, sequence) => {
    const [current] = await tx.select({ id: projectTemplateRevisions.id, isTemplate: projectTemplateRevisions.isTemplate })
      .from(projectTemplateRevisions).where(eq(projectTemplateRevisions.projectId, projectId))
      .orderBy(desc(projectTemplateRevisions.projectSequence)).limit(1);
    if ((current?.id ?? null) !== parsed.baseRevisionId || (current?.isTemplate ?? false) === isTemplate) {
      throw new ConflictError("The template setting changed or this request makes no change. Reload the project.");
    }
    const changeSetId = newUuidV7(), revisionId = newUuidV7();
    await tx.insert(changeSets).values({
      id: changeSetId, projectId, createdSequence: sequence, reasonCode: "OTHER", sourceType: "SYSTEM",
      internalReason: isTemplate ? "Mark project as a template" : "Remove project from templates",
      createdBy: actor.userId, actorAssurance: actor.assurance,
      createdAt: sql`transaction_timestamp()`, closedAt: sql`transaction_timestamp()`,
    });
    await tx.insert(projectTemplateRevisions).values({
      id: revisionId, projectId, projectSequence: sequence, isTemplate, changeSetId,
      createdBy: actor.userId, actorAssurance: actor.assurance,
    });
    await service.recordAuditEvent(tx, {
      projectId, projectSequence: sequence, changeSetId, eventType: "PROJECT_TEMPLATE_CHANGED",
      subjectType: "PROJECT", subjectId: projectId, subjectRevisionId: revisionId,
      summaryJson: { from: !isTemplate, to: isTemplate }, actor,
    });
    return { entityType: "PROJECT", entityId: projectId };
  }, { capability: "share" });
}

export async function readTemplateLibrary(db: ScopeSigmaDatabase): Promise<TemplateProject[]> {
  const roots = alias(scopeItems, "template_roots");
  const rootRevisions = alias(scopeItemRevisions, "template_root_revisions");
  // The library offers the active groups directly beneath the project's single root.
  // One statement pins visibility and the current tree together.
  const topLevelGroups = db.select({
    projectId: scopeItems.projectId, id: scopeItems.id, title: scopeItemRevisions.title, sortOrder: scopeItemRevisions.sortOrder,
  }).from(scopeItems)
    .innerJoin(scopeItemRevisions, and(eq(scopeItemRevisions.projectId, scopeItems.projectId), eq(scopeItemRevisions.id, scopeItems.currentRevisionId)))
    .innerJoin(roots, and(eq(roots.projectId, scopeItems.projectId), eq(roots.id, scopeItemRevisions.parentScopeItemId), eq(roots.lifecycleState, "ACTIVE")))
    .innerJoin(rootRevisions, and(eq(rootRevisions.projectId, roots.projectId), eq(rootRevisions.id, roots.currentRevisionId), isNull(rootRevisions.parentScopeItemId)))
    .where(and(eq(scopeItems.lifecycleState, "ACTIVE"), eq(scopeItemRevisions.nodeType, "GROUP"))).as("template_top_level_groups");
  const rows = await db.select({
    id: projects.id, code: projects.code, name: projects.name, itemId: topLevelGroups.id, title: topLevelGroups.title,
  }).from(projects).leftJoin(topLevelGroups, eq(topLevelGroups.projectId, projects.id))
    .where(visibleTemplateProject()).orderBy(projects.code, projects.id, topLevelGroups.sortOrder, topLevelGroups.id);
  const library = new Map<string, TemplateProject>();
  for (const { id, code, name, itemId, title } of rows) {
    if (!library.has(id)) library.set(id, { id, code, name, groups: [] });
    if (itemId !== null && title !== null) library.get(id)!.groups.push({ id: itemId, title });
  }
  return [...library.values()];
}
