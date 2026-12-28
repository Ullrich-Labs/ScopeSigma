/**
 * Weekly hours contract (D-219 / ADR-116). Hours travel as decimal strings; weeks are identified by their Monday
 * (`YYYY-MM-DD`, ISO week Monday–Sunday). `src/domain/progress/weekly-hours.ts` computes every figure; the Progress
 * tab and the CSV export only render it.
 */
import type { BillingPackageEntry } from "@/domain/billing-packages";
import type { ProgressByContract, ProgressContractType } from "@/contracts/progress";

/** Weekly figures are shown and exported with two decimals (Jira time is logged in seconds). */
export const weeklyHourDecimalPlaces = 2;
export const weeklyHoursMaxWeeks = 104;
export type WeeklyHoursLevel = 2 | 3;

/** One confirmed weekly import: the week it covers and the project sequence whose recorded totals it fixes. */
export interface WeeklyHoursSnapshotInput { weekStart: string; projectSequence: number }
/** One scope-item revision's recorded actual effort (blank = not recorded, counts as 0). */
export interface WeeklyHoursRevisionInput { scopeItemId: string; projectSequence: number; actualEffortHours: string | null }
/** One scope item in its current state (retired items included). `departmentName` is the Department/Expertise entry. */
export interface WeeklyHoursItemInput {
  scopeItemId: string; parentId: string | null; sortOrder: number; code: string | null; title: string;
  departmentName: string | null; contractType: ProgressContractType;
  billingPackageId?: string | null;
}

export interface WeeklyHoursInput {
  snapshots: WeeklyHoursSnapshotInput[];
  revisions: WeeklyHoursRevisionInput[];
  items: WeeklyHoursItemInput[];
  /** The viewer's calendar date; "last week" is the ISO week before the one containing it. */
  today: string;
  settingEnabled: boolean;
  fromWeek?: string;
  toWeek?: string;
  level: WeeklyHoursLevel;
  contractType?: ProgressContractType;
}

export type WeeklyHoursColumnStatus = "IMPORTED" | "OPENING" | "NO_IMPORT";
export interface WeeklyHoursColumn { weekStart: string; isoLabel: string; label: string; status: WeeklyHoursColumnStatus }
/** `null` = no import for that week (its hours appear in the next imported week). */
export type WeeklyHoursCell = { hours: string; correction: boolean } | null;
export interface WeeklyHoursRow {
  key: string; kind: "TOTAL" | "DEPARTMENT" | "ITEM"; code: string | null; label: string;
  cells: WeeklyHoursCell[]; periodHours: string; correction: boolean;
}
/** One CSV record: Department/Expertise × scope item × contract type. */
export interface WeeklyHoursExportRow {
  department: string; code: string | null; title: string; contractType: ProgressContractType; cells: WeeklyHoursCell[]; periodHours: string;
}
export interface WeeklyHoursWeek { weekStart: string; isoLabel: string; label: string }

/** Reportable hours per work package, in tree order. The opening balance is excluded. */
export interface WeeklyHoursWorkbookWork {
  id: string;
  code: string | null;
  title: string;
  scopeId: string;
  scopeTitle: string;
  department: string;
  billingPackageId: string | null;
  hoursByWeek: Record<string, string>;
}

export interface WeeklyHoursView {
  settingEnabled: boolean;
  lastWeek: WeeklyHoursWeek & { dueDate: string };
  latestImportedWeek: string | null;
  /** Weeks offered in the from/to selects, oldest first. */
  weekChoices: WeeklyHoursWeek[];
  fromWeek: string;
  toWeek: string;
  level: WeeklyHoursLevel;
  /** Set when the setting is on and last week has no import. */
  missingLastWeek: boolean;
  /** The chosen range includes the missing last week: no figures are returned. */
  blocked: boolean;
  columns: WeeklyHoursColumn[];
  /** Period totals per contract type, independent of the contract filter. */
  contractTotals: ProgressByContract<string>;
  /** Work packages with hours in the period and no contract type. */
  notSetCount: number;
  rows: WeeklyHoursRow[];
  exportRows: WeeklyHoursExportRow[];
  workbookWork: WeeklyHoursWorkbookWork[];
  /** Hours recorded since the latest import; they count in the next imported week. */
  sinceLatestImport: string;
  hasImports: boolean;
}

export type WorkbookBillingPackage = Pick<BillingPackageEntry, "id" | "code" | "modul" | "lifecycleState">;
export interface WeeklyHoursResponse extends WeeklyHoursView {
  workbookPackages: WorkbookBillingPackage[];
}

export interface WeeklyImportWeeks {
  enabled: boolean;
  lastWeek: string;
  latestImportedWeek: string | null;
  /** Allowed weeks for "This import covers week N", newest first; the first is the default. */
  choices: WeeklyHoursWeek[];
}
