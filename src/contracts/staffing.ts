import type { StaffingMatrix } from "@/domain/staffing/staffing-matrix";

/** GET /api/projects/[projectId]/staffing (D-209 / ADR-110): the calculated matrix of the current working state. */
export interface StaffingResponse {
  sequence: number;
  matrix: StaffingMatrix;
  /** Current productive-hours setting revision; null while the project uses the default. */
  settingRevisionId: string | null;
}
