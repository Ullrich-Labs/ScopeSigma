import { and, desc, eq, lte } from "drizzle-orm";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import { phaseRevisions } from "@/db/schema";
import type { WorkspacePhase } from "@/contracts/scope-workspace";

export function phaseDto(row: typeof phaseRevisions.$inferSelect): WorkspacePhase {
  return { id: row.phaseId, revisionId: row.id, revisionNumber: row.revisionNumber,
    name: row.name, code: row.phaseCode, workingDurationMinutes: row.workingDurationMinutes,
    startDate: row.startDate, finishDate: row.finishDate, calendarName: row.calendarName,
    lifecycleState: row.lifecycleState, endsWithMilestone: row.endsWithMilestone, milestoneLabel: row.milestoneLabel };
}

/** One indexed, set-based phase context at S. Never join today's current pointer. */
export async function phasesAtSequence(database: ScopeSigmaDatabase | ScopeSigmaTransaction, projectId: string, sequence: number, options?: { includeRetired?: boolean }) {
  const latest = await database.selectDistinctOn([phaseRevisions.phaseId]).from(phaseRevisions)
    .where(and(eq(phaseRevisions.projectId, projectId), lte(phaseRevisions.projectSequence, sequence)))
    .orderBy(phaseRevisions.phaseId, desc(phaseRevisions.projectSequence));
  // Filter after resolving the latest revision so a retirement cannot reveal its predecessor.
  return options?.includeRetired ? latest : latest.filter(phase => phase.lifecycleState === "ACTIVE");
}
