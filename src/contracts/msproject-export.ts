import type { MsProjectExportResult, MsProjectGroupEntry } from "@/domain/msproject-export/msproject-export";

/**
 * POST /api/projects/[projectId]/export/msproject with body `{ groups: <ids>, format?: "summary" | "xlsx" }`; read-only
 * (D-215 / ADR-113, #937). `format: "summary"` answers this JSON; `format: "xlsx"` (the default) answers the workbook.
 */
export interface MsProjectExportSummary {
  project: { id: string; code: string; name: string };
  sequence: number;
  groups: MsProjectGroupEntry[];
  ungroupedWorkPackages: number;
  totals: MsProjectExportResult["totals"];
  /** Download name of the workbook. */
  file: string;
}
