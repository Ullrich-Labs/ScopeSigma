import type { WorkspaceProject } from "@/contracts/scope-workspace";

export interface PlanPhase {
  id: string;
  revisionId: string;
  revisionNumber: number;
  parentPhaseId: string | null;
  code: string | null;
  name: string;
  sortOrder: number;
  startDate: string | null;
  finishDate: string | null;
  workingDurationMinutes: string | null;
  calendarName: string | null;
}

export interface ProjectPlan {
  project: WorkspaceProject;
  sequence: number;
  phases: PlanPhase[];
}
