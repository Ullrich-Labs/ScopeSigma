import { and, eq, lte, max } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/application/errors";
import type { ProjectPlan } from "@/contracts/project-plan";
import type { ScopeSigmaDatabase } from "@/db/client";
import { phaseRevisions, projects } from "@/db/schema";

export class ProjectPlanQueries {
  constructor(readonly database: ScopeSigmaDatabase, readonly afterSequencePinned?: (sequence: number) => Promise<void>) {}

  async snapshot(projectId: string, requestedSequence?: number): Promise<ProjectPlan> {
    const [project] = await this.database.select({ id: projects.id, code: projects.code, name: projects.name, hidden: projects.hidden,
      status: projects.status, changeSequence: projects.changeSequence }).from(projects).where(eq(projects.id, projectId));
    if (!project) throw new NotFoundError("Project was not found.", { projectId });
    const sequence = requestedSequence ?? project.changeSequence;
    if (!Number.isInteger(sequence) || sequence < 0 || sequence > project.changeSequence) {
      throw new ValidationError("Requested project sequence is outside the committed range.");
    }
    await this.afterSequencePinned?.(sequence);
    // Like the editing snapshot, pin first and read the latest immutable revision
    // at that sequence. A concurrent pointer change cannot mix phase versions.
    const latest = this.database.select({ projectId: phaseRevisions.projectId, phaseId: phaseRevisions.phaseId,
      sequence: max(phaseRevisions.projectSequence).mapWith(Number).as("latest_sequence") })
      .from(phaseRevisions).where(and(eq(phaseRevisions.projectId, projectId), lte(phaseRevisions.projectSequence, sequence)))
      .groupBy(phaseRevisions.projectId, phaseRevisions.phaseId).as("plan_phase");
    const phases = await this.database.select({ id: phaseRevisions.phaseId, revisionId: phaseRevisions.id,
      revisionNumber: phaseRevisions.revisionNumber, parentPhaseId: phaseRevisions.parentPhaseId,
      code: phaseRevisions.phaseCode, name: phaseRevisions.name, sortOrder: phaseRevisions.sortOrder,
      startDate: phaseRevisions.startDate, finishDate: phaseRevisions.finishDate,
      workingDurationMinutes: phaseRevisions.workingDurationMinutes, calendarName: phaseRevisions.calendarName })
      .from(phaseRevisions).innerJoin(latest, and(eq(phaseRevisions.projectId, latest.projectId),
        eq(phaseRevisions.phaseId, latest.phaseId), eq(phaseRevisions.projectSequence, latest.sequence)))
      .where(and(eq(phaseRevisions.projectId, projectId), eq(phaseRevisions.lifecycleState, "ACTIVE"))).orderBy(phaseRevisions.sortOrder, phaseRevisions.name, phaseRevisions.phaseId);
    return { project, sequence, phases };
  }
}
