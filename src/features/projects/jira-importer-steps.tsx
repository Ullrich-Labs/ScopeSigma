"use client";
import type { JiraExportMode, JiraExportRow, JiraImporterEpic, JiraImporterKeyProblem, JiraIssueType } from "@/domain/jira-export/jira-export";
import { formatExactHours } from "@/domain/workspace/project-view";
import { PRODUCT_NAME } from "@/shared/product-name";
import { jiraWorkItemWords } from "./jira-export-parts";
import { JIRA_KEY_MESSAGE, jiraImporterKeyLabel, jiraImporterSameNameHint } from "./jira-importer-keys";

/** Tasks shown with their hours before "All tasks" is opened. */
const FIRST_TASKS = 3;

/** Column of the files → field in Jira's CSV importer, as in the owner's test on 2026-11-28 (#757). */
const MAPPING: Array<[string, string, string]> = [
  ["Summary", "Summary", "both files"],
  ["Work type", "Issue Type", "both files"],
  ["Parent", "Parent", "tasks file"],
  ["Description", "Description", "both files"],
  ["Original Estimate", "Original Estimate", "tasks file"],
  ["Labels", "Labels", "both files"],
];

/**
 * The importer route of Export to Jira (#757): the step list, the field mapping and, for mode "epics and work
 * packages", one key field per epic created from the epics file. The keys stay in the dialog and are never stored. The
 * steps name the work items "task" or "story" after the chosen work type; the file keeps its name, the tasks file (#797).
 */
export function JiraImporterSteps({ idPrefix, mode, issueType, epics, keys, taskRows, onKey, shown, onLeave, tasksReasonId, tasksReason, hours, keysCleared }: {
  idPrefix: string; mode: JiraExportMode; issueType: JiraIssueType; epics: JiraImporterEpic[]; keys: Record<string, string>; taskRows: JiraExportRow[];
  onKey: (ref: string, value: string) => void; shown: (epic: JiraImporterEpic) => JiraImporterKeyProblem | null; onLeave: (ref: string) => void;
  tasksReasonId: string; tasksReason: string | null; hours: string | null; keysCleared: boolean;
}) {
  const twoSteps = mode === "epics-and-tasks";
  const { item, items } = jiraWorkItemWords(issueType);
  const stories = issueType === "Story" ? " with the stories" : "";
  return <section className="jira-importer" aria-labelledby={`${idPrefix}-importer`}>
    <h3 id={`${idPrefix}-importer`}>Jira importer: {twoSteps ? "two steps" : "one file"}</h3>
    <ol className="jira-importer-steps">
      {mode !== "existing-epics" ? <li>Download the <strong>epics file</strong> and import it using Jira&apos;s CSV importer (UTF-8, comma-separated), mapping the columns as shown below.</li> : null}
      {twoSteps ? <li>In Jira, look up the key of each new epic and type it below, next to the epic of the same name.</li> : null}
      {mode !== "epics-only" ? <li>Download the <strong>tasks file</strong>{stories} and import it the same way. Each {item}&apos;s Parent is set to {twoSteps ? "the epic key you typed" : "its existing epic key"}.</li> : null}
      {mode !== "epics-only" ? <li>After importing, open one {item} in Jira and check its original estimate against the {PRODUCT_NAME} hours listed below{hours ? ` (all ${items} together: ${hours} h)` : ""}. Remember that Jira shows 8 hours as 1 day.</li> : null}
    </ol>
    <table className="detail-table jira-importer-mapping">
      <caption>Map the columns in Jira’s importer. Leave “Map field value” unticked.</caption>
      <thead><tr><th scope="col">Column in the file</th><th scope="col">Jira field</th><th scope="col">In</th></tr></thead>
      <tbody>{MAPPING.filter(([column]) => mode !== "epics-only" || !["Parent", "Original Estimate"].includes(column)).map(([column, field, where]) =>
        <tr key={column}><td>{column}</td><td>{field}</td><td>{mode === "epics-and-tasks" ? where : mode === "epics-only" ? "epics file" : "tasks file"}</td></tr>)}</tbody>
    </table>
    <p className="jira-export-note">Jira&apos;s CSV importer does not check for duplicates. Importing the same file twice will create duplicate items.</p>
    {mode !== "epics-only" && taskRows.length ? <div className="jira-importer-hours">
      <h4 id={`${idPrefix}-hours`}>Hours to check in Jira</h4>
      <ul aria-labelledby={`${idPrefix}-hours`}>{taskRows.slice(0, FIRST_TASKS).map(row => <TaskHours key={row.workItemId} row={row} />)}</ul>
      {taskRows.length > FIRST_TASKS ? <details><summary>All {taskRows.length} {items} and their hours</summary>
        <ul>{taskRows.slice(FIRST_TASKS).map(row => <TaskHours key={row.workItemId} row={row} />)}</ul></details> : null}
    </div> : null}
    {mode !== "epics-only" && tasksReason && !(twoSteps && epics.length) ? <p className="jira-export-note" id={tasksReasonId}>{tasksReason}</p> : null}
    {twoSteps && epics.length ? <fieldset className="jira-export-keys">
      <legend>Keys of the new epics</legend>
      <p className="jira-export-note" id={tasksReasonId}>{tasksReason ?? "Every epic has a key. The tasks file is ready."}</p>
      {keysCleared ? <p className="jira-export-note">Earlier epic keys were cleared because you downloaded a new epics file. Enter the new epic keys here after importing them in Jira.</p> : null}
      {epics.map(epic => {
        // Fields are keyed by the epic reference (group and phase), never by the name, which two epics may share (#785).
        const inputId = `${idPrefix}-epic-${epic.ref}`, errorId = `${inputId}-error`, hintId = `${inputId}-hint`, problem = shown(epic);
        const hint = jiraImporterSameNameHint(epic);
        const describedBy = [problem ? errorId : null, hint ? hintId : null].filter(Boolean).join(" ") || undefined;
        return <div className="editing-field" key={epic.ref}>
          <label htmlFor={inputId}>{jiraImporterKeyLabel(epic)}</label>
          <input id={inputId} type="text" autoComplete="off" spellCheck={false} placeholder="ABC-123" value={keys[epic.ref] ?? ""} aria-required="true"
            aria-invalid={problem ? true : undefined} aria-describedby={describedBy}
            onChange={event => onKey(epic.ref, event.target.value)} onBlur={() => onLeave(epic.ref)} />
          {hint ? <small id={hintId}>{hint}</small> : null}
          {problem ? <small id={errorId} className="numeric-input-error">{JIRA_KEY_MESSAGE[problem]}</small> : null}
        </div>;
      })}
    </fieldset> : null}
  </section>;
}

function TaskHours({ row }: { row: JiraExportRow }) {
  return <li><span className="jira-importer-task">{row.summary}</span> <span className="jira-importer-task-hours">{formatExactHours(row.estimateHours)} h</span></li>;
}
