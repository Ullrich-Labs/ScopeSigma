import type { WeeklyImportWeeks } from "@/contracts/weekly-hours";

export interface JiraEffortItem {
  id: string;
  title: string;
  outlineCode: string | null;
  recordedHours: string | null;
}

export interface JiraEffortTotal extends JiraEffortItem {
  fileHours: string;
  issueCount: number;
  change: "same" | "lower" | "replace";
}

export interface JiraEffortAnalysis {
  epicRowsWithLoggedTime: number;
  totals: JiraEffortTotal[];
  unchanged: (JiraEffortItem & { reason: string })[];
  problems: { row: number; issueKey: string; summary: string; reason: string }[];
}

export interface JiraEffortPreview extends JiraEffortAnalysis {
  observedSequence: number;
  fileDigest: string;
  /** The Weekly hours import setting and the weeks this import may cover (D-219 / ADR-116 decision 2). */
  weeklyImport: WeeklyImportWeeks;
}

export interface JiraEffortCommit {
  content: string;
  observedSequence: number;
  fileDigest: string;
  changeSetId: string;
  selectedIds: string[];
  /** Required while the Weekly hours import setting is on, refused while it is off: the Monday of the covered week. */
  coveredWeek?: string;
  /** The user's time zone; the server checks the covered week against its own clock in this zone. */
  timeZone?: string;
}

/** D-219 review: a file with no total for this project's work packages cannot be saved or confirm a week. */
export const jiraEffortNoTotals = "This file has no hours for this project's work packages.";
