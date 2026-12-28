import type { JiraEffortAnalysis, JiraEffortItem } from "@/contracts/jira-logged-effort";
import { actualEffortSchema } from "@/contracts/actual-effort";
import { decimal } from "@/domain/decimal";
import { JIRA_LABEL_PREFIX } from "@/domain/jira-export/jira-export";
import type { LifecycleState, ScopeNodeType } from "@/shared/enumerations";
import type { JiraIssueRow } from "./csv";
import { parseJiraIssueCsv } from "./csv";

export interface JiraEffortScopeItem extends JiraEffortItem {
  nodeType: ScopeNodeType;
  lifecycleState: LifecycleState;
}

export function readJiraIssueFile(content: string) {
  return parseJiraIssueCsv(content, JIRA_LABEL_PREFIX);
}

export function analyzeJiraEffort(rows: readonly JiraIssueRow[], scope: readonly JiraEffortScopeItem[]): JiraEffortAnalysis {
  const items = new Map(scope.map(item => [item.id, item]));
  const counts = new Map<string, number>();
  for (const { issueKey } of rows) {
    if (issueKey) counts.set(issueKey, (counts.get(issueKey) ?? 0) + 1);
  }
  const byItem = new Map<string, { item: JiraEffortItem; seconds: ReturnType<typeof decimal> | null; issueCount: number; problem?: string }>();
  const result: JiraEffortAnalysis = { epicRowsWithLoggedTime: 0, totals: [], unchanged: [], problems: [] };

  for (const { row, issueKey, summary, workPackageIds, groupIds, seconds } of rows) {
    const item = items.get(workPackageIds[0] ?? "");
    const significantSeconds = seconds.replace(/^0+/, "");
    let reason: string | undefined;
    if (issueKey && counts.get(issueKey)! > 1) reason = "Issue key is repeated in this file.";
    else if (!issueKey) reason = "Issue key is empty.";
    else if (!workPackageIds.length && groupIds.length === 1 && groupIds[0]) {
      if (/^[1-9]\d*$/.test(significantSeconds)) result.epicRowsWithLoggedTime++;
      continue;
    }
    else if (!workPackageIds.length) reason = "No work-package label.";
    else if (workPackageIds.length > 1) reason = "More than one work-package label.";
    else if (!item) reason = "The label names no work package in this project.";
    else if (item.nodeType === "GROUP") reason = "The label names a group.";
    else if (item.lifecycleState === "RETIRED") reason = "The work package is retired.";
    else if (seconds && !/^\d+$/.test(seconds)) reason = "Time Spent must be a whole number of seconds, zero or above.";
    else if (significantSeconds.length > 16) reason = "Time Spent is too large to record.";

    if (reason) result.problems.push({ row, issueKey, summary, reason });
    for (const id of new Set(workPackageIds)) {
      const named = items.get(id);
      if (named?.nodeType !== "WORK_PACKAGE" || named.lifecycleState !== "ACTIVE") continue;
      let group = byItem.get(id);
      if (!group) {
        const { title, outlineCode, recordedHours } = named;
        group = { item: { id, title, outlineCode, recordedHours }, seconds: null, issueCount: 0 };
        byItem.set(id, group);
      }
      if (reason) group.problem ??= reason;
      else {
        group.issueCount++;
        if (seconds) group.seconds = (group.seconds ?? decimal("0")).plus(significantSeconds || "0");
      }
    }
  }

  for (const { item, seconds, issueCount, problem } of byItem.values()) {
    if (problem || seconds === null) {
      result.unchanged.push({ ...item, reason: problem ?? "No time logged in the file" });
      continue;
    }
    const fileHours = seconds.div(3600).toFixed(6);
    if (!actualEffortSchema.safeParse(fileHours).success) {
      result.unchanged.push({ ...item, reason: "The file total is too large to record." });
      continue;
    }
    const comparison = item.recordedHours === null ? 1 : decimal(fileHours).cmp(item.recordedHours);
    result.totals.push({ ...item, fileHours, issueCount, change: comparison === 0 ? "same" : comparison < 0 ? "lower" : "replace" });
  }
  return result;
}
