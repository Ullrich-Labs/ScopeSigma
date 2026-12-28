import type { JiraExportResult, JiraGroupTreeEntry } from "@/domain/jira-export/jira-export";

/** POST /api/projects/[projectId]/export/jira with body `{ groups: <ids>, epics?: <ids>, mode?, issueType?, epicKeys? }`; read-only (D-198 / ADR-103, #744, #745, #757, #1040). */
export interface JiraExportResponse {
  project: { id: string; code: string; name: string };
  sequence: number;
  groups: JiraGroupTreeEntry[];
  ungroupedWorkPackages: number;
  selection: Omit<JiraExportResult, "rows">;
  /** Download names of the Rovo instructions and the two importer files (#757). */
  files: { instructions: string; importerEpics: string; importerTasks: string };
}
