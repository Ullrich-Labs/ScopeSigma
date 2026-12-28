import type { JiraImporterEpic, JiraImporterKeyProblem } from "@/domain/jira-export/jira-export";

/** The message at a key field of a new epic (importer route, #757 and #785). */
export const JIRA_KEY_MESSAGE: Record<JiraImporterKeyProblem, string> = {
  missing: "Enter the key of the Jira epic, for example ABC-123.",
  malformed: "Not a Jira key. Use the space key (at least 2 characters), a hyphen and a number, like ABC-123.",
  duplicate: "You already used this key for another epic. Enter a separate Jira key for each epic.",
};

/**
 * The label of an epic's key field. Epics with the same name are told apart by their row in the epics file, so
 * their fields never look alike and a key cannot be typed into the wrong one unnoticed (#785).
 */
export function jiraImporterKeyLabel(epic: Pick<JiraImporterEpic, "summary" | "row" | "sameName">): string {
  return epic.sameName.length ? `Key of ${epic.summary} (row ${epic.row} of the epics file)` : `Key of ${epic.summary}`;
}

/** The hint under the key field of an epic that shares its name with another epic; null for a unique name (#785). */
export function jiraImporterSameNameHint(epic: Pick<JiraImporterEpic, "row" | "groupLabel" | "sameName">): string | null {
  if (!epic.sameName.length) return null;
  const others = epic.sameName.length === 1 ? `row ${epic.sameName[0]}` : `rows ${epic.sameName.join(", ")}`;
  return `Same name as the epic in ${others}. In Jira, copy the key of the epic labelled ${epic.groupLabel}.`;
}

/** Why the tasks file is held back by the typed keys, or null when every new epic has its own valid key. */
export function jiraImporterKeysReason(epics: Array<Pick<JiraImporterEpic, "problem">>): string | null {
  const missing = epics.filter(epic => epic.problem === "missing" || epic.problem === "malformed").length;
  const duplicate = epics.filter(epic => epic.problem === "duplicate").length;
  if (missing) return `Type the Jira key of every new epic to get the tasks file (${missing} missing).`;
  if (duplicate) return `Each new epic needs its own Jira key: ${duplicate} epics have the same key. Correct the keys to get the tasks file.`;
  return null;
}

/** What the live region says after the epics file download starts; typed keys are cleared at that moment (#785). */
export function jiraEpicsDownloadAnnouncement(name: string, typedKeys: Record<string, string>): string {
  const hadKeys = Object.values(typedKeys).some(value => value.trim() !== "");
  return hadKeys ? `${name} download started. Earlier epic keys were cleared; enter the keys of the new epics after importing them in Jira.` : `${name} download started.`;
}

/** The problem shown at an epic's key field: the epic's own problem (duplicate included), once the field was left or the tasks file was attempted. */
export function jiraImporterShownProblem(epic: Pick<JiraImporterEpic, "ref" | "problem">, state: { attempted: boolean; touched: ReadonlySet<string> }): JiraImporterKeyProblem | null {
  return epic.problem && (state.attempted || state.touched.has(epic.ref)) ? epic.problem : null;
}

/**
 * The key state after a new epics file download (#785): keys typed for an earlier file belong to other Jira epics, so
 * they, the left fields and the attempt are cleared; `cleared` says whether any key was typed.
 */
export function jiraImporterKeysAfterEpicsDownload(typedKeys: Record<string, string>): { keys: Record<string, string>; touched: Set<string>; attempted: false; cleared: boolean } {
  return { keys: {}, touched: new Set(), attempted: false, cleared: Object.values(typedKeys).some(value => value.trim() !== "") };
}

/** The status line and tasks-file reason when the ticks leave nothing to export but some work packages are listed as not exported (#1040). */
export const JIRA_NOTHING_TO_EXPORT = "Nothing to export. See the Not exported list for the reasons.";

/** True when the selection exports no row although some work packages were left out with a reason (#1040). */
export function jiraNothingExported(selection: { refused: boolean; totals: { epics: number; tasks: number }; notExported: unknown[] }): boolean {
  return !selection.refused && selection.totals.epics + selection.totals.tasks === 0 && selection.notExported.length > 0;
}

/** Why there is no tasks file when work packages lack an Epic group above; null leaves the "no expected effort" reason (#1040). */
export function jiraNoEpicTasksReason(notExported: Array<{ reason: string }>): string | null {
  return notExported.some(entry => entry.reason === "no-epic") ? JIRA_NOTHING_TO_EXPORT : null;
}

/** The dialog note with the review notes of #1040: what is left out, changed estimates and where the Jira space is chosen. */
export const JIRA_EXPORT_REVIEW_NOTE = "Work packages the export leaves out are listed under “Not exported”, with the reason. "
  + "A changed estimate is corrected in Jira by hand; hours already logged in Jira stay as they are. "
  + "The target space is chosen in Jira: Rovo asks for it, and Jira’s importer lets you pick it.";
