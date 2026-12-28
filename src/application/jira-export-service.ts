import { z } from "zod";
import { ValidationError } from "@/application/errors";
import type { JiraExportResponse } from "@/contracts/jira-export";
import { jsonResponse } from "@/application/http-error-envelope";
import { readProjectExportSnapshot } from "@/application/project-export-service";
import { allocationsWithMetric, phasesInDisplayOrder } from "@/application/current-allocations";
import type { ScopeSigmaDatabase } from "@/db/client";
import { buildJiraExport, JIRA_EXPORT_MODES, JIRA_ISSUE_TYPES, JIRA_KEY_MAX, jiraExportGroupTree, type JiraExportScopeItem } from "@/domain/jira-export/jira-export";
import { PRODUCT_FILE_PREFIX, PRODUCT_NAME_ASCII } from "@/shared/product-name";

/**
 * Request body: the group ids ticked Export and, optionally, Epic, at most 1,000 each (a POST body carries large selections a URL cannot), the mode,
 * the work type of work packages and, for mode "existing-epics", the typed epic key per ticked group (#745).
 */
export const jiraExportRequest = z.strictObject({
  groups: z.array(z.uuid()).max(1_000),
  // The groups ticked Epic (#1040, D-224); left out, the outermost ticked groups are the epics.
  epics: z.array(z.uuid()).max(1_000).optional(),
  mode: z.enum(JIRA_EXPORT_MODES).default("epics-and-tasks"),
  issueType: z.enum(JIRA_ISSUE_TYPES).default("Task"),
  // One character over the key limit, so the dialog can send a too-long key and get the field refusal "malformed".
  epicKeys: z.record(z.uuid(), z.string().max(JIRA_KEY_MAX + 1)).refine(keys => Object.keys(keys).length <= 1_000, "At most 1,000 epic keys.").default({}),
});
export type JiraExportRequest = z.infer<typeof jiraExportRequest>;


/**
 * Download names, ASCII only: the Rovo instructions `<prefix>-jira-<project code>-<UTC stamp>.md` and the importer
 * files `…-epics.csv` and `…-tasks.csv` (#757).
 */
export function jiraExportFilenames(code: string, exportedAt: Date) {
  const safe = code.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[.-]+/, "") || "project";
  const stamp = exportedAt.toISOString().slice(0, 19).replace(/[-:]/g, "") + "Z";
  const base = `${PRODUCT_FILE_PREFIX}-jira-${safe}-${stamp}`;
  return { instructions: `${base}.md`, importerEpics: `${base}-epics.csv`, importerTasks: `${base}-tasks.csv` };
}

/**
 * Jira export (D-198 / ADR-103, #744). Reads the current working state in one read-only snapshot and maps it
 * with the pure domain module. It writes nothing: no revision, change set, audit event or export record.
 */
export class JiraExportService {
  constructor(readonly database: ScopeSigmaDatabase, private readonly clock: () => Date = () => new Date()) {}

  async export(projectId: string, request: Pick<JiraExportRequest, "groups"> & Partial<JiraExportRequest>): Promise<JiraExportResponse> {
    const { groups: selectedGroupIds, epics: epicGroupIds, mode, issueType, epicKeys } = request;
    const { snapshot, allocationsByEstimate } = await this.database.transaction(async tx => {
      const snapshot = await readProjectExportSnapshot(tx, projectId);
      return { snapshot, allocationsByEstimate: await allocationsWithMetric(tx, projectId, snapshot.estimates.map(estimate => estimate.id)) };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
    const tagName = new Map(snapshot.tags.map(tag => [tag.id, tag.name]));
    const departmentName = new Map((snapshot.departments ?? []).map(row => [row.id, row.name]));
    const estimateByItem = new Map(snapshot.estimates.map(estimate => [estimate.scopeItemId, estimate]));
    // The snapshot holds active items only (retired items are never exported).
    const items: JiraExportScopeItem[] = snapshot.scope.filter(item => item.lifecycleState === "ACTIVE").map(item => {
      const estimate = item.nodeType === "WORK_PACKAGE" ? estimateByItem.get(item.scopeItemId) : undefined;
      return {
        id: item.scopeItemId, parentId: item.parentScopeItemId, sortOrder: item.sortOrder,
        nodeType: item.nodeType, title: item.title, description: item.description,
        discipline: item.departmentId ? departmentName.get(item.departmentId) ?? null : null, tags: item.tagIds.flatMap(id => tagName.get(id) ?? []),
        expectedEffortHours: estimate?.expectedEffortHours ?? null,
        allocations: estimate ? (allocationsByEstimate.get(estimate.id) ?? []).map(({ phaseId, hours, metric }) => ({ phaseId, hours, metric })) : [],
      };
    });
    const tree = jiraExportGroupTree(items);
    const groupIds = new Set(tree.groups.map(group => group.id));
    const unknown = [...new Set([...selectedGroupIds, ...(epicGroupIds ?? [])])].filter(id => !groupIds.has(id));
    if (unknown.length) throw new ValidationError("Only active groups of this project can be exported. Reload the dialog and tick the groups again.", { groups: unknown });
    const exportedAt = this.clock();
    const result = buildJiraExport({ items, phases: phasesInDisplayOrder(snapshot.phases).map(phase => ({ id: phase.phaseId, name: phase.name })), selectedGroupIds, epicGroupIds, brand: PRODUCT_NAME_ASCII, exportedAt, mode, issueType, epicKeys });
    const { rows, ...selection } = result;
    void rows; // The rows are the CSV block inside the instructions; the response carries the instructions only.
    return {
      project: { id: projectId, code: snapshot.project.code, name: snapshot.project.name },
      sequence: snapshot.project.changeSequence,
      ...tree,
      selection,
      files: jiraExportFilenames(snapshot.project.code, exportedAt),
    };
  }
}

export function jiraExportResponse(action: () => Promise<unknown>): Promise<Response> {
  return jsonResponse(action, {
    invalid: "Tick valid groups of this project, then try again.",
    unavailable: { code: "JIRA_EXPORT_UNAVAILABLE", message: "The Jira export could not be prepared. Check the connection and try again." },
  });
}
