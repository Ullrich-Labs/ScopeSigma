import { and, eq } from "drizzle-orm";
import type { JiraEffortPreview } from "@/contracts/jira-logged-effort";
import type { ScopeSigmaDatabase } from "@/db/client";
import { projects, scopeItemRevisions, scopeItems } from "@/db/schema";
import { analyzeJiraEffort } from "@/domain/jira-logged-effort/analyze";
import { NotFoundError, ValidationError } from "./errors";
import { readLoggedEffortUpload } from "./jira-logged-effort-file";
import { authorizeProject, type Access } from "./project-access";
import { readWeeklyImportWeeks, serverToday } from "./weekly-hours-service";

export async function previewJiraEffort(db: ScopeSigmaDatabase, access: Access, projectId: string, content: string, timeZone = "UTC"): Promise<JiraEffortPreview> {
  const { rows, fileDigest } = readLoggedEffortUpload(content);
  const { observedSequence, scope, weeklyImport } = await db.transaction(async tx => {
    await authorizeProject(tx, access, projectId, "write");
    const [project] = await tx.select({ sequence: projects.changeSequence, status: projects.status })
      .from(projects).where(eq(projects.id, projectId));
    if (!project) throw new NotFoundError("Project was not found.", { projectId });
    if (project.status !== "ACTIVE") throw new ValidationError("Archived projects cannot be mutated.");
    const scope = await tx.select({
      id: scopeItems.id, title: scopeItemRevisions.title, outlineCode: scopeItemRevisions.outlineCode,
      nodeType: scopeItemRevisions.nodeType, lifecycleState: scopeItemRevisions.lifecycleState,
      recordedHours: scopeItemRevisions.actualEffortHours,
    }).from(scopeItems).innerJoin(scopeItemRevisions, and(
      eq(scopeItemRevisions.projectId, scopeItems.projectId),
      eq(scopeItemRevisions.id, scopeItems.currentRevisionId),
    )).where(eq(scopeItems.projectId, projectId));
    const weeklyImport = await readWeeklyImportWeeks(tx, projectId, serverToday(timeZone));
    return { observedSequence: project.sequence, scope, weeklyImport };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
  return { observedSequence, fileDigest, weeklyImport, ...analyzeJiraEffort(rows, scope) };
}
