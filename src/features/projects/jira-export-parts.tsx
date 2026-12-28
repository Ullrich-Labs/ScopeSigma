import { ClipboardCopy, Download } from "lucide-react";
import type { JiraExportMode, JiraIssueType } from "@/domain/jira-export/jira-export";

/** The message at the key field of an existing epic (mode "existing-epics", #745); Jira space keys have at least two characters (#797). */
export const JIRA_EXISTING_EPIC_KEY_MESSAGE = {
  missing: "Enter the key of the existing Jira epic, for example ABC-123.",
  malformed: "Not a Jira key. Use the space key (at least 2 characters), a hyphen and a number, like ABC-123.",
} as const;

/** Shown when Copy or a download is chosen while the export is still being prepared, e.g. right after typing a key (#797). */
export const JIRA_EXPORT_WAIT_MESSAGE = "Still updating the export for your latest change. Wait a moment and try again.";

/**
 * The footer note: the wait message after a click during preparation, else the run label when the export is ready, else
 * why it is not. In the importer route the run label is the one of the held response the tasks file is made from, so the
 * footer and the tasks file never show different labels (#797).
 */
export function jiraExportFooterText({ waiting, ready, runLabel, reason }: { waiting: boolean; ready: boolean; runLabel: string | null; reason: string }): string {
  return waiting ? JIRA_EXPORT_WAIT_MESSAGE : ready && runLabel ? `Run label: ${runLabel}` : reason;
}

/**
 * The dialog footer of Export to Jira: the note, the package buttons and the live region. Stateless, so it decides alone
 * which run label the note shows and what a click on a greyed button does (#797):
 * - the run label is the held response's (importer route, after the epics download), the label inside the tasks file,
 *   else the current response's;
 * - a click that cannot run shows the key messages when a key field is wrong, else, while the export is still being
 *   prepared (for example right after a key was typed), calls `onWait` so the note says so; it is never silently ignored.
 */
export interface JiraExportFooterProps {
  noteId: string;
  /** The description of the greyed tasks button (its reason line, or the note). */
  tasksDescribedBy: string;
  route: "rovo" | "importer";
  mode: JiraExportMode;
  /** The current response; null before the first one. */
  response: { runLabel: string } | null;
  /** The response held at the epics download while the choices are unchanged; null otherwise. */
  held: { runLabel: string } | null;
  ready: boolean; epicsReady: boolean; tasksReady: boolean; loading: boolean; keysRefused: boolean; epicKeyProblems: boolean;
  /** True after a click during preparation, until the next change. */
  waiting: boolean;
  reason: string;
  status: string;
  onCopy: () => void; onDownloadInstructions: () => void; onDownloadEpics: () => void; onDownloadTasks: () => void;
  onShowKeyMessages: () => void; onShowEpicKeyMessages: () => void; onWait: () => void; onClose: () => void;
}

export function JiraExportFooter(props: JiraExportFooterProps) {
  const { noteId, route, mode, ready, epicsReady, tasksReady } = props;
  const runLabel = route === "importer" && props.held ? props.held.runLabel : props.response?.runLabel ?? null;
  const blocked = () => { if (props.keysRefused) props.onShowKeyMessages(); else if (props.loading) props.onWait(); };
  const describedBy = (enabled: boolean) => enabled ? undefined : noteId;
  return <footer role="none" className="editing-dialog-footer">
    <JiraExportFooterNote id={noteId} waiting={props.waiting && props.loading} ready={ready} runLabel={runLabel} reason={props.reason} />
    <div className="editing-footer-actions">
      {route === "importer" ? <>
        {mode !== "existing-epics" ? <button type="button" className="tool-button" aria-disabled={!epicsReady} aria-describedby={describedBy(epicsReady)}
          onClick={() => { if (epicsReady) props.onDownloadEpics(); else blocked(); }}><Download size={14} aria-hidden="true" />Download epics file (.csv)</button> : null}
        {mode !== "epics-only" ? <button type="button" className="tool-button" aria-disabled={!tasksReady} aria-describedby={tasksReady ? undefined : props.tasksDescribedBy}
          onClick={() => { if (tasksReady) props.onDownloadTasks(); else if (!props.keysRefused && props.epicKeyProblems) props.onShowEpicKeyMessages(); else blocked(); }}>
          <Download size={14} aria-hidden="true" />Download tasks file (.csv)</button> : null}
      </> : <>
        <button type="button" className="tool-button" aria-disabled={!ready} aria-describedby={describedBy(ready)}
          onClick={() => { if (ready) props.onCopy(); else blocked(); }}><ClipboardCopy size={14} aria-hidden="true" />Copy instructions</button>
        <button type="button" className="tool-button" aria-disabled={!ready} aria-describedby={describedBy(ready)}
          onClick={() => { if (ready) props.onDownloadInstructions(); else blocked(); }}><Download size={14} aria-hidden="true" />Download instructions (.md)</button>
      </>}
      <button type="button" className="tool-button primary-action" onClick={props.onClose}>Close</button>
    </div>
    <span className="sr-only" role="status">{props.status}</span>
  </footer>;
}

export function JiraExportFooterNote({ id, ...state }: { id: string } & Parameters<typeof jiraExportFooterText>[0]) {
  return <span className="editing-footer-note" id={id}>{jiraExportFooterText(state)}</span>;
}

/** The key field of one ticked group in mode "existing-epics"; `shown` is the problem to show, once the field was left or an export attempted. */
export function ExistingEpicKeyField({ inputId, title, value, shown, onChange, onBlur }: {
  inputId: string; title: string; value: string; shown: "missing" | "malformed" | null; onChange: (value: string) => void; onBlur: () => void;
}) {
  const errorId = `${inputId}-error`;
  return <div className="editing-field">
    <label htmlFor={inputId}>Epic key for {title}</label>
    <input id={inputId} type="text" autoComplete="off" spellCheck={false} placeholder="ABC-123" value={value} aria-required="true"
      aria-invalid={shown ? true : undefined} aria-describedby={shown ? errorId : undefined}
      onChange={event => onChange(event.target.value)} onBlur={onBlur} />
    {shown ? <small id={errorId} className="numeric-input-error">{JIRA_EXISTING_EPIC_KEY_MESSAGE[shown]}</small> : null}
  </div>;
}

/** "task"/"tasks" or "story"/"stories", following the chosen work type (#797). */
export function jiraWorkItemWords(issueType: JiraIssueType): { item: string; items: string } {
  return issueType === "Story" ? { item: "story", items: "stories" } : { item: "task", items: "tasks" };
}

/** Why the tasks file is not offered for a selection without exported work packages, in the chosen work type's words (#797). */
export function jiraNoTasksReason(issueType: JiraIssueType): string {
  return `No ${jiraWorkItemWords(issueType).items} to export: none of the selected work packages have expected effort yet.`;
}
