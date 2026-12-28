import { runProjectWrite } from "./project-write-protocol";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { actorSchema } from "@/application/project-command-schemas";
import { ConflictError } from "@/application/errors";
import type { ProjectMutationOptions } from "@/application/project-lock-timeout";
import { ProjectService } from "@/application/project-service";
import type { ScopeSigmaDatabase } from "@/db/client";
import { auditEvents, changeSets, projects, users } from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";

export const visibilityRequestSchema = z.strictObject({ requestId: z.uuid(), hidden: z.boolean(), expectedHidden: z.boolean() });
const schema = visibilityRequestSchema.extend({ projectId: z.uuid(), actor: actorSchema });
export async function setProjectHidden(database: ScopeSigmaDatabase, input: z.input<typeof schema>, options?: ProjectMutationOptions) {
  const parsed = schema.parse(input);
  // Owners only; archived projects may still be hidden or shown. ADR-049: `hidden` changes
  // only in the protocol's sequence UPDATE, guarded by the expected value.
  return runProjectWrite(database, options, { projectId: parsed.projectId, requestId: parsed.requestId, actor: parsed.actor,
    commandType: "PROJECT_SET_HIDDEN", payload: parsed, capability: "share", requireActive: false }, async (tx, sequence, project) => {
    if (project.hidden !== parsed.expectedHidden || project.hidden === parsed.hidden) throw new ConflictError("Project visibility changed or this request makes no change. Reload the project.");
    const changeSetId = newUuidV7();
    await tx.insert(changeSets).values({ id: changeSetId, projectId: project.id, createdSequence: sequence, sourceType: "SYSTEM", reasonCode: "OTHER",
      internalReason: parsed.hidden ? "Project hidden from the project list" : "Project shown in the project list", createdBy: parsed.actor.userId, actorAssurance: parsed.actor.assurance,
      createdAt: sql`transaction_timestamp()`, closedAt: sql`transaction_timestamp()` });
    await new ProjectService(database).recordAuditEvent(tx, { projectId: project.id, projectSequence: sequence, changeSetId, eventType: "PROJECT_VISIBILITY_CHANGED",
      subjectType: "PROJECT", subjectId: project.id, subjectRevisionId: null, summaryJson: { from: project.hidden, to: parsed.hidden }, actor: parsed.actor });
    return { entityType: "PROJECT", entityId: project.id, projectUpdate: { set: { hidden: parsed.hidden }, where: eq(projects.hidden, parsed.expectedHidden),
      conflict: () => new ConflictError("Project visibility changed. Reload the project.") } };
  });
}

export async function readProjectVisibilityHistory(database: ScopeSigmaDatabase, projectId: string) {
  const rows = await database.select({ id: auditEvents.id, summary: auditEvents.summaryJson, sequence: auditEvents.projectSequence, name: users.name, at: auditEvents.createdAt })
    .from(auditEvents).innerJoin(users, eq(users.id, auditEvents.createdBy)).where(and(eq(auditEvents.projectId, projectId), eq(auditEvents.eventType, "PROJECT_VISIBILITY_CHANGED")))
    .orderBy(desc(auditEvents.projectSequence)).limit(50);
  return rows.map(row => ({ id: row.id, sequence: row.sequence, hidden: row.summary.to === true, name: row.name, at: row.at.toISOString() }));
}
