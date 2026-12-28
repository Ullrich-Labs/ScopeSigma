import { countLabel } from "@/shared/display-text";
import { fieldLabel } from "@/shared/plain-language";
import type { HistoryField, HistoryValue, ScopeItemDetail } from "@/contracts/scope-workspace";

const fieldLabels: Record<string, string> = {
  nodeType: "Item type", parentScopeItemId: "Parent item ID", sortOrder: "Sort order",
  outlineCode: "Outline code", title: "Title", description: "Description", department: "Department/Expertise", departmentId: "Department/Expertise", billingPackageId: "Billing package", billingPackage: "Billing package", discipline: "Legacy discipline text",
  contractType: "Contract type", actualEffortHours: "Actual effort (h)", completionPercent: "Completion (%)", statusCode: "Status", lifecycleState: "Lifecycle", retiredReason: "Retirement reason",
  tags: "Tag IDs", dimensions: "Dimensions and value IDs", resourceAssignments: "Resource assignments",
  scopeItemId: "Scope item ID", modelVersionId: "Model version ID", inputs: "Validated inputs",
  expectedEffortHours: "Expected effort · h", contingencyHours: "Contingency · h",
  commercialBufferHours: "Commercial buffer · h", quotedEffortHours: "Quoted effort · h",
  trace: "Calculation trace", warnings: "Warnings", overrideSummary: "Override summary",
  lookupVersionIds: "Lookup version IDs", components: "Stored components", allocations: "Phase allocations",
  code: "Change Set code", reason: "Change Set reason", explanation: "Change Set explanation",
  sourceReference: "Source reference", actorName: "Actor name",
};

export function historyFieldLabel(field: string): string {
  return (Object.hasOwn(fieldLabels, field) ? fieldLabels[field] : undefined) ?? fieldLabel(field);
}

export const historyStatuses = {
  ADDED: { label: "Added", glyph: "+" },
  CHANGED: { label: "Changed", glyph: "↔" },
  UNCHANGED: { label: "Unchanged · carried forward", glyph: "=" },
  INCOMPLETE: { label: "Incomplete", glyph: "!" },
} satisfies Record<HistoryField["status"], { label: string; glyph: string }>;

/** Never parse previews or coerce decimal strings into numbers. */
export function formatHistoryValue(value: HistoryField["previous"] | HistoryValue): { text: string; kind: "stored" | "sentinel"; notices: string[] } {
  const notices: string[] = [];
  if (value.collectionTruncated) notices.push("Partial list: too many entries to compare them all.");
  if (!value.present) return { text: "No previous value", kind: "sentinel", notices };
  if (value.truncated) {
    notices.push("Shortened preview: the full text is not shown here.");
    return { text: value.preview ?? "Preview unavailable", kind: value.preview === null || value.preview === undefined ? "sentinel" : "stored", notices };
  }
  const stored = value.value;
  if (stored === null) return { text: "Empty", kind: "sentinel", notices };
  if (stored === undefined) return { text: "Value not included", kind: "sentinel", notices };
  if (stored === "") return { text: "Empty text", kind: "sentinel", notices };
  if (typeof stored === "string" && !stored.trim()) {
    return { text: `Whitespace only (${countLabel(stored.length, "character", "characters")})`, kind: "sentinel", notices };
  }
  return { text: typeof stored === "object" ? JSON.stringify(stored, null, 2) : String(stored), kind: "stored", notices };
}

/** Conservative, deterministic overflow cue for the details pane's 160px text boxes. */
export function historyTextNeedsFocus(text: string, truncated = false): boolean {
  return truncated || text.length > 400 || text.split("\n").length > 8;
}

export function formatHistoryTimestamp(at: string, locale?: string, timeZone?: string): string {
  const date = new Date(at);
  // Intl disallows timeZoneName together with dateStyle/timeStyle. Combine two
  // supported formatters so the localized medium date/time retains a short zone.
  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium", timeZone }).format(date);
  const zone = new Intl.DateTimeFormat(locale, { timeZoneName: "short", timeZone }).formatToParts(date)
    .find(part => part.type === "timeZoneName")?.value;
  return zone ? `${dateTime} ${zone}` : dateTime;
}

export function historyWindowNotice(window: ScopeItemDetail["historyWindow"]): string | null {
  if (!window.hasMore) return null;
  return `Showing only the newest ${window.limit} saved changes. Older changes are not shown here.`;
}

export function baselinesWindowNotice(window: ScopeItemDetail["baselinesWindow"]): string | null {
  return window.hasMore ? `Showing only the newest ${window.limit} baselines that include this item. Older baselines are not shown here.` : null;
}
