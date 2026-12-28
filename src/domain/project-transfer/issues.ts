export interface TransferIssue {
  id: string; rule: string; message: string; path: string; paths: string[];
  messages: string[]; truncatedMessageCount: number;
}
export const MAX_TRANSFER_ISSUES = 500;
const MAX_ISSUE_MESSAGES = 20;

interface IssueResult { errors: TransferIssue[]; warnings: TransferIssue[]; truncatedIssueCount: number; omittedIssueCountUnknown?: boolean }
const omissionMessage = "Additional errors or warnings were omitted. Correct the reported issues and preview again; import is blocked until every warning can be shown.";
/** Mark early-stopped validation without inventing a remaining issue count. */
export function markTransferIssuesTruncated(result: IssueResult) {
  result.omittedIssueCountUnknown = true;
  if (!result.errors.some(issue => issue.id === "E13:/issues")) result.errors.push({ id: "E13:/issues", rule: "E13", path: "/", paths: ["/"], messages: [], truncatedMessageCount: 0, message: omissionMessage });
}
/** Exact deduplication with bounded storage; unknown totals are labelled explicitly. */
export function transferIssueCollector(result: IssueResult, maxIssues = MAX_TRANSFER_ISSUES) {
  const byId = new Map([...result.errors, ...result.warnings].filter(issue => issue.id !== "E13:/issues").map(issue => [issue.id, { issue, messages: new Set(issue.messages), paths: new Set(issue.paths) }]));
  const omitted = new Set<string>();
  const priorOmissions = result.truncatedIssueCount > 0;
  let hasMarker = result.errors.some(issue => issue.id === "E13:/issues");
  return (rule: string, path: string, message: string, subject = path) => {
    const id = `${rule}:${subject}`;
    if (!byId.has(id)) {
      // Reserve one slot for the blocking truncation diagnostic. A truncated warning
      // list cannot be acknowledged completely and must never produce a commit plan.
      if (byId.size >= maxIssues - 1) {
        if (!omitted.has(id)) {
          if (priorOmissions || omitted.size >= MAX_TRANSFER_ISSUES) result.omittedIssueCountUnknown = true;
          else { omitted.add(id); result.truncatedIssueCount++; }
        }
        if (!hasMarker) {
          result.errors.push({ id: "E13:/issues", rule: "E13", path: "/", paths: ["/"], messages: [], truncatedMessageCount: 0, message: omissionMessage });
          hasMarker = true;
        }
        return;
      }
      const issue = { id, rule, path, paths: [], message: "", messages: [], truncatedMessageCount: 0 } as TransferIssue;
      byId.set(id, { issue, messages: new Set(), paths: new Set() });
      (rule.startsWith("W") ? result.warnings : result.errors).push(issue);
    }
    const entry = byId.get(id);
    if (!entry) return;
    if (entry.paths.size < MAX_ISSUE_MESSAGES && !entry.paths.has(path)) { entry.paths.add(path); entry.issue.paths.push(path); }
    if (!entry.messages.has(message)) {
      if (entry.issue.messages.length < MAX_ISSUE_MESSAGES) { entry.messages.add(message); entry.issue.messages.push(message); }
      else entry.issue.truncatedMessageCount++;
      entry.issue.message = entry.issue.messages.join(" ") + (entry.issue.truncatedMessageCount ? ` and ${entry.issue.truncatedMessageCount} more additional messages.` : "");
    }
  };
}

export function omittedTransferIssuesMessage(result: Pick<IssueResult, "truncatedIssueCount" | "omittedIssueCountUnknown">): string | null {
  if (result.omittedIssueCountUnknown) return "More issues were omitted.";
  const count = result.truncatedIssueCount;
  return count ? `${count} additional ${count === 1 ? "issue" : "issues"} omitted.` : null;
}
