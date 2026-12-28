// Plain-language vocabulary for Project history (#760, ADR-066 decision 1). Pure: shared by the
// read-only query module and the client pane. A new audit event type written anywhere in src/ must
// be added here; project-history-events.test.ts scans the source and fails otherwise.

import { plainFieldValue } from "./plain-language";

export const historyKinds = ["items", "estimates", "phases", "vocabulary", "project", "baselines", "sharing"] as const;
export type HistoryKind = typeof historyKinds[number];

export const historyKindLabels: Record<HistoryKind, string> = {
  items: "Items", estimates: "Estimates", phases: "Phases", vocabulary: "Vocabulary",
  project: "Project setup, import, copy and refresh", baselines: "Baselines", sharing: "Sharing",
};

interface EventTypeInfo {
  /** Row label in an expanded Change Set. */
  label: string;
  /** Filter group; null for bookkeeping events that never match a kind filter. */
  kind: HistoryKind | null;
  /** Summary phrase parts: "3 items revised". Null leaves the event out of the summary. */
  noun: readonly [singular: string, plural: string] | null;
  verb: string;
}

const info = (label: string, kind: HistoryKind | null, noun: EventTypeInfo["noun"], verb: string): EventTypeInfo => ({ label, kind, noun, verb });

/** Ordered: the summary lists event groups in this order. */
export const auditEventTypes = {
  SCOPE_ITEM_CREATED: info("Item created", "items", ["item", "items"], "created"),
  SCOPE_ITEM_REVISED: info("Item revised", "items", ["item", "items"], "revised"),
  SCOPE_ITEM_RETIRED: info("Item retired", "items", ["item", "items"], "retired"),
  SCOPE_COPIED: info("Scope copied in from another project", "project", ["copy", "copies"], "inserted"),
  ESTIMATE_CREATED: info("Estimate created", "estimates", ["estimate", "estimates"], "created"),
  ESTIMATE_REVISED: info("Estimate revised", "estimates", ["estimate", "estimates"], "revised"),
  ESTIMATE_RETIRED: info("Estimate retired", "estimates", ["estimate", "estimates"], "retired"),
  PHASE_CREATED: info("Phase created", "phases", ["phase", "phases"], "created"),
  PHASE_REVISED: info("Phase revised", "phases", ["phase", "phases"], "revised"),
  PHASE_RETIRED: info("Phase removed", "phases", ["phase", "phases"], "retired"),
  TAG_CREATED: info("Tag created", "vocabulary", ["tag", "tags"], "created"),
  DIMENSION_CREATED: info("Dimension created", "vocabulary", ["dimension", "dimensions"], "created"),
  DIMENSION_VALUE_CREATED: info("Dimension value created", "vocabulary", ["dimension value", "dimension values"], "created"),
  RESOURCE_TYPE_CREATED: info("Resource type created", "vocabulary", ["resource type", "resource types"], "created"),
  DEPARTMENT_CREATED: info("Department/Expertise created", "vocabulary", ["department", "departments"], "created"),
  BILLING_PACKAGE_CREATED: info("Billing package added", "vocabulary", ["billing package", "billing packages"], "added"),
  BILLING_PACKAGE_CHANGED: info("Billing package changed", "vocabulary", ["billing package", "billing packages"], "changed"),
  BILLING_PACKAGE_RETIRED: info("Billing package retired", "vocabulary", ["billing package", "billing packages"], "retired"),
  VOCABULARY_RENAMED: info("Vocabulary entry renamed", "vocabulary", ["vocabulary entry", "vocabulary entries"], "renamed"),
  VOCABULARY_RETIRED: info("Vocabulary entry retired", "vocabulary", ["vocabulary entry", "vocabulary entries"], "retired"),
  PROJECT_CREATED: info("Project created", "project", ["project", "projects"], "created"),
  PROJECT_IMPORTED: info("Project imported from a transfer file", "project", ["project import", "project imports"], "committed"),
  PROJECT_REFRESHED: info("Project refreshed from a transfer file", "project", ["project refresh", "project refreshes"], "committed"),
  LEGACY_IMPORT_COMMITTED: info("Spreadsheet import committed", "project", ["spreadsheet import", "spreadsheet imports"], "committed"),
  PROJECT_TEMPLATE_CHANGED: info("Template setting changed", "project", ["template setting", "template settings"], "changed"),
  PROJECT_STAFFING_SETTING_CHANGED: info("Staffing setting changed", "project", ["staffing setting", "staffing settings"], "changed"),
  PROJECT_WEEKLY_HOURS_SETTING_CHANGED: info("Weekly hours import setting changed", "project", ["weekly hours setting", "weekly hours settings"], "changed"),
  WEEKLY_HOURS_IMPORT_CONFIRMED: info("Weekly hours import confirmed", "project", ["weekly import", "weekly imports"], "confirmed"),
  WEEKLY_HOURS_WEEK_CLOSED: info("Week closed with hours entered by hand", "project", ["week closed by hand", "weeks closed by hand"], "closed"),
  PROJECT_VISIBILITY_CHANGED: info("Project hidden or shown", "project", ["visibility change", "visibility changes"], "recorded"),
  CHANGE_SET_CREATED: info("Change Set created", null, null, "created"),
} as const satisfies Record<string, EventTypeInfo>;

export type KnownAuditEventType = keyof typeof auditEventTypes;

function known(type: string): EventTypeInfo | undefined {
  return Object.hasOwn(auditEventTypes, type) ? auditEventTypes[type as KnownAuditEventType] : undefined;
}

/** An unknown type shows its stored name instead of being hidden. */
export function auditEventLabel(type: string): string {
  return known(type)?.label ?? type;
}

export function auditEventKind(type: string): HistoryKind | null {
  return known(type)?.kind ?? null;
}

/** Event types whose Change Sets match the given kinds (baselines and sharing are not events). */
export function eventTypesForKinds(kinds: readonly HistoryKind[]): string[] {
  return Object.entries(auditEventTypes).filter(([, value]) => value.kind !== null && kinds.includes(value.kind)).map(([type]) => type);
}

export const emptyChangeSetHistory = "No changes are saved in this Change Set yet.";

/** "3 items revised, 1 estimate created, 1 phase revised". Unknown types keep their stored name. */
export function summarizeEventCounts(counts: Readonly<Record<string, number>>): string {
  const parts: string[] = [];
  for (const [type, value] of Object.entries(auditEventTypes)) {
    const count = counts[type] ?? 0;
    if (!count || !value.noun) continue;
    parts.push(`${count} ${count === 1 ? value.noun[0] : value.noun[1]} ${value.verb}`);
  }
  for (const type of Object.keys(counts).filter(type => !known(type)).sort()) {
    if (counts[type]) parts.push(`${counts[type]} × ${type}`);
  }
  return parts.length ? parts.join(", ") : emptyChangeSetHistory;
}

const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value : null;
const record = (value: unknown): Readonly<Record<string, unknown>> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
/** D-222: "AP-001 · Mechanics · Modul CDR2". */
const billingPackageText = (summary: Readonly<Record<string, unknown>>): string | null => {
  const code = text(summary.code), name = text(summary.name), modul = text(summary.modul);
  return code ? [code, name, modul ? `Modul ${modul}` : null].filter(Boolean).join(" · ") : null;
};
const count = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;

/**
 * A short plain-language detail from the stored audit summary, or null. Only named, display-safe
 * fields are read; the summary is never shown raw and is not a complete before/after record.
 */
export function auditEventDetail(type: string, summary: Readonly<Record<string, unknown>>): string | null {
  switch (type) {
    case "VOCABULARY_RENAMED": {
      const from = text(summary.oldValue), to = text(summary.newValue);
      return from && to ? `${from} → ${to}` : to;
    }
    case "VOCABULARY_RETIRED":
      return text(summary.newValue) ?? text(summary.oldValue);
    case "TAG_CREATED": case "RESOURCE_TYPE_CREATED": case "DEPARTMENT_CREATED": case "DIMENSION_CREATED":
      return text(summary.name);
    case "DIMENSION_VALUE_CREATED":
      return text(summary.label);
    case "BILLING_PACKAGE_CREATED":
      return billingPackageText(summary);
    case "BILLING_PACKAGE_CHANGED": case "BILLING_PACKAGE_RETIRED": {
      const from = billingPackageText(record(summary.from)), to = billingPackageText(record(summary.to));
      return type === "BILLING_PACKAGE_RETIRED" || from === to ? to : from && to ? `${from} → ${to}` : to;
    }
    case "PHASE_RETIRED":
    case "PHASE_CREATED":
      return [text(summary.phaseCode), text(summary.name)].filter(Boolean).join(" · ") || null;
    case "PROJECT_CREATED":
      return [text(summary.code), text(summary.name)].filter(Boolean).join(" · ") || null;
    case "PROJECT_VISIBILITY_CHANGED":
      return summary.to === true ? "Hidden from the project list" : summary.to === false ? "Shown in the project list" : null;
    case "PROJECT_TEMPLATE_CHANGED":
      return summary.to === true ? "Marked as a template" : summary.to === false ? "Removed from templates" : null;
    case "PROJECT_STAFFING_SETTING_CHANGED": {
      const from = text(summary.from), to = text(summary.to);
      return to ? `Productive hours per FTE day: ${from ? `${from} h → ` : ""}${to} h` : null;
    }
    case "PROJECT_WEEKLY_HOURS_SETTING_CHANGED":
      return summary.to === true ? "Weekly hours import switched on" : summary.to === false ? "Weekly hours import switched off" : null;
    case "WEEKLY_HOURS_IMPORT_CONFIRMED":
      return text(summary.week) ? `Covers week ${text(summary.week)} (Jira import)` : null;
    case "WEEKLY_HOURS_WEEK_CLOSED":
      return text(summary.week) ? `Closes week ${text(summary.week)} with the hours entered by hand, no Jira file` : null;
    case "SCOPE_ITEM_RETIRED": case "ESTIMATE_RETIRED": {
      const reason = text(summary.retiredReason);
      return reason ? `Reason: ${plainFieldValue("retiredReason", reason)}` : null;
    }
    case "SCOPE_COPIED": {
      const items = count(summary.itemCount), estimates = count(summary.estimateCount);
      return items === null ? null : `${items} ${items === 1 ? "item" : "items"}${estimates === null ? "" : `, ${estimates} ${estimates === 1 ? "estimate" : "estimates"}`}`;
    }
    case "PROJECT_IMPORTED": case "PROJECT_REFRESHED":
      return text(summary.source);
    case "LEGACY_IMPORT_COMMITTED":
      return text(summary.sourceFilename);
    case "CHANGE_SET_CREATED":
      return null;
    default:
      return null;
  }
}

/**
 * Event types whose detail is the entry's own recorded name (a phase, project or vocabulary entry),
 * not a description of the change. Such a detail names the subject; it never also fills Details.
 */
const nameDetailTypes: ReadonlySet<string> = new Set([
  "VOCABULARY_RENAMED", "VOCABULARY_RETIRED", "TAG_CREATED", "RESOURCE_TYPE_CREATED", "DEPARTMENT_CREATED", "DIMENSION_CREATED",
  "DIMENSION_VALUE_CREATED", "PHASE_CREATED", "PHASE_RETIRED", "PROJECT_CREATED",
]);

export function auditDetailIsName(type: string): boolean {
  return nameDetailTypes.has(type);
}

/** Field names the audit summary records as changed, when it records them. */
export function auditChangedFields(summary: Readonly<Record<string, unknown>>): string[] {
  const fields = summary.changedFields;
  return Array.isArray(fields) ? fields.filter((field): field is string => typeof field === "string") : [];
}

export const sharingChangeLabels = {
  granted: "Access granted", changed: "Role changed", activated: "Invitation accepted",
  cutover: "Access recorded at sign-in setup", removed: "Access removed", superseded: "Invitation replaced",
} as const;
export type SharingChange = keyof typeof sharingChangeLabels;

export const projectRoleLabels: Record<string, string> = { OWNER: "Owner", EDITOR: "Editor", VIEWER: "Viewer" };
