"use client";

import { TriangleAlert } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { EditingMutationResult } from "@/contracts/editing";
import { jiraEffortNoTotals, type JiraEffortCommit, type JiraEffortItem, type JiraEffortPreview } from "@/contracts/jira-logged-effort";
import { FILE_UPLOAD_LIMIT, FILE_UPLOAD_LIMIT_LABEL } from "@/contracts/request-body-limits";
import { decimal } from "@/domain/decimal";
import { browserActorHeaders } from "@/features/attribution/browser-actor";
import { EditingRequestError, useProjectEditorSave } from "@/features/editing/api";
import { EditorError, EditorModal } from "@/features/editing/editor-modal";
import { FilePicker } from "@/features/editing/file-picker";
import { formatCalendarDate } from "@/shared/calendar-date";
import { isoWeek } from "@/domain/progress/weekly-hours";

async function send<T>(projectId: string, action: "preview" | "commit", body: unknown, actorHeaders: Record<string, string>): Promise<T> {
  const response = await fetch(`/api/projects/${projectId}/jira-logged-effort/${action}`, {
    method: "POST", headers: { "Content-Type": "application/json", ...actorHeaders }, body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new EditingRequestError(response.status, result.error);
  return result as T;
}

export function formatJiraPreviewHours(hours: string): string {
  return decimal(hours).toDecimalPlaces(2).toFixed();
}

function localTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
}
const weekNumber = (label: string) => label.replace(/^W0?/, "");

function itemName(item: JiraEffortItem) {
  return item.outlineCode ? `${item.outlineCode} · ${item.title}` : item.title;
}

export function JiraLoggedEffortDialog({ projectId, changeSetId, onClose, onSaved }: {
  projectId: string;
  changeSetId: string;
  onClose: () => void;
  onSaved: (result: EditingMutationResult) => void;
}) {
  const errorId = useId();
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [review, setReview] = useState<{ content: string; preview: JiraEffortPreview } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [previewError, setPreviewError] = useState<Error | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [coveredWeek, setCoveredWeek] = useState("");
  const weekId = useId();
  const save = useProjectEditorSave<JiraEffortCommit & { requestId: string }>({
    submit: (command, headers) => send(projectId, "commit", command, headers),
    onSaved,
    gcTime: 0,
  });
  const busy = preparing || save.busy;
  const conflict = save.error instanceof EditingRequestError && save.error.status === 409;
  const preview = review?.preview;
  const selectableIds = preview?.totals.filter(item => item.change !== "same").map(item => item.id) ?? [];
  const allSelected = selectableIds.length > 0 && selected.size === selectableIds.length;
  const selectionDisabled = busy || conflict || save.uncertain;
  useLayoutEffect(() => {
    if (preview) previewHeading.current?.focus();
  }, [preview]);
  // D-219 / ADR-116 decision 2: while Weekly hours import is on, the import confirms the week it covers.
  const weekly = preview?.weeklyImport.enabled ? preview.weeklyImport : null;
  const week = weekly?.choices.find(choice => choice.weekStart === coveredWeek) ?? null;
  // A file without any total for this project's work packages cannot confirm a week (D-219 review).
  const noTotals = !!preview && preview.totals.length === 0;
  const canSave = !!review && (selected.size > 0 || (!!week && !noTotals)) && (!weekly || !!week) && !busy && !conflict;
  const analyze = async () => {
    if (!file || busy || save.uncertain) return;
    setPreparing(true);
    setReview(null);
    setPreviewError(null);
    save.reset();
    try {
      let content: string;
      try { content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()); }
      catch { throw new Error("Could not read that file. Save the CSV as UTF-8 and try again."); }
      const preview = await send<JiraEffortPreview>(projectId, "preview", { content, timeZone: localTimeZone() }, browserActorHeaders());
      setSelected(new Set(preview.totals.filter(item => item.change === "replace").map(item => item.id)));
      setCoveredWeek(preview.weeklyImport.enabled ? preview.weeklyImport.choices[0]?.weekStart ?? "" : "");
      setReview({ content, preview });
    } catch (error) {
      setPreviewError(error instanceof Error ? error : new Error("The file could not be previewed. Try again."));
    } finally { setPreparing(false); }
  };

  return <EditorModal title="Read logged effort from Jira" eyebrow="Recorded actual effort" size="standard"
    dirty={!!file} busy={busy} busyLabel={preparing ? "Preparing preview…" : "Saving…"} onClose={onClose}
    secondaryActions={<button type="button" className="tool-button jira-effort-preview-action" disabled={!file || busy || save.uncertain}
      onClick={() => void analyze()}>{preview ? "Preview again" : "Preview Jira file"}</button>}
    primaryAction={<button type="button" className="tool-button primary-action" disabled={!canSave} onClick={() => {
      if (!canSave || !review) return;
      const { content, preview: { observedSequence, fileDigest } } = review;
      save.save({ content, observedSequence, fileDigest, changeSetId, selectedIds: [...selected].sort(),
        ...(weekly && week ? { coveredWeek: week.weekStart, timeZone: localTimeZone() } : {}) });
    }}>{save.busy ? "Saving…" : week ? `Confirm import for week ${weekNumber(week.label)}` : "Save actual effort"}</button>}>
    <p>Export your whole Jira project as CSV (or use a filter covering every issue across all phase epics), then pick that file below. Avoid exporting a single epic, sprint or date range, or it could overwrite a full total with a partial one.</p>
    <FilePicker label="Jira issue CSV file" helpKey="jiraLoggedEffort" accept=".csv,text/csv" focus disabled={busy || save.uncertain}
      invalid={!!previewError} errorId={previewError ? errorId : undefined} onChange={event => {
        const chosen = event.target.files?.[0] ?? null;
        setFile(null);
        setReview(null);
        setPreviewError(null);
        save.reset();
        if (!chosen) return;
        if (chosen.size > FILE_UPLOAD_LIMIT) setPreviewError(new Error(`Choose a CSV file no larger than ${FILE_UPLOAD_LIMIT_LABEL}.`));
        else setFile(chosen);
      }} />
    <EditorError id={errorId} error={previewError} />
    <EditorError error={save.error} />
    {preview ? <section className="editing-section jira-effort-preview" aria-label="Jira logged effort preview">
      <h3 ref={previewHeading} tabIndex={-1}>Preview</h3>
      <p>Saving overwrites recorded actual effort for the ticked work packages. Numbers below are rounded to 2 decimal places for display, while comparisons and saved values keep exact precision.</p>
      {preview.epicRowsWithLoggedTime > 0 && <p>{preview.epicRowsWithLoggedTime === 1
        ? "The file includes time logged directly on 1 epic. That time is skipped."
        : `The file includes time logged directly on ${preview.epicRowsWithLoggedTime} epics. That time is skipped.`}</p>}
      <div className="import-table"><table>
        <caption>Work packages with a total</caption>
        <thead><tr>
          <th scope="col">Work package</th>
          <th scope="col" className="jira-effort-hours">Recorded (h)</th>
          <th scope="col" className="jira-effort-hours">From file (h)</th>
          <th scope="col">Issues</th>
          <th scope="col">{selectableIds.length > 0 ?
            <label className="editing-check jira-effort-save-all">
              <input type="checkbox" aria-label={`Save all changes (${selected.size} of ${selectableIds.length} selected)`}
                disabled={selectionDisabled} checked={allSelected}
                ref={input => { if (input) input.indeterminate = selected.size > 0 && !allSelected; }}
                onChange={event => setSelected(new Set(event.target.checked ? selectableIds : []))} />
              Save
            </label> : "Save"}</th>
        </tr></thead>
        <tbody>{preview.totals.map(item => <tr key={item.id}>
          <th scope="row">{itemName(item)}</th>
          <td className="jira-effort-hours numeric">{item.recordedHours === null ? "Not recorded" : formatJiraPreviewHours(item.recordedHours)}</td>
          <td className="jira-effort-hours numeric">{formatJiraPreviewHours(item.fileHours)}{item.change === "lower" ? <div><TriangleAlert size={14} aria-hidden="true" /> Lower than recorded</div> : null}</td>
          <td>{item.issueCount}</td>
          <td>{item.change === "same" ? "Already recorded" :
            <input type="checkbox" aria-label={`Save ${itemName(item)}${item.change === "lower" ? " (Lower than recorded)" : ""}`}
              disabled={selectionDisabled} checked={selected.has(item.id)} onChange={event => {
                const checked = event.target.checked;
                setSelected(current => {
                  const next = new Set(current);
                  if (checked) next.add(item.id);
                  else next.delete(item.id);
                  return next;
                });
              }} />}</td>
        </tr>)}</tbody>
      </table></div>
      {weekly ? <div className="jira-effort-week" data-testid="jira-effort-week">
        <label htmlFor={weekId}>This import covers week</label>{" "}
        <select id={weekId} value={coveredWeek} disabled={selectionDisabled} onChange={event => setCoveredWeek(event.target.value)}>
          {weekly.choices.length === 0 ? <option value="">No week can be chosen</option> : null}
          {weekly.choices.map(choice => <option key={choice.weekStart} value={choice.weekStart}>{choice.isoLabel} · week of {formatCalendarDate(choice.weekStart)}</option>)}
        </select>
        <p>{week === null ? "The latest imported week is later than last week. Ask your administrator to check the server's date."
          : weekly.latestImportedWeek === null ? `Pre-filled with last week. This is the first weekly import: it sets the opening balance.`
          : weekly.latestImportedWeek === week.weekStart ? `This replaces the earlier import of week ${weekNumber(week.label)}; the latest import of a week counts.`
          : `Pre-filled with last week. The hours of week ${weekNumber(week.label)} will be the difference from the import of week ${weekNumber(isoWeek(weekly.latestImportedWeek).label)}.`}</p>
      </div> : null}
      <div role="status">{selected.size === 0 ? <p>{noTotals ? jiraEffortNoTotals : week ? `No changes selected. Confirming still records week ${weekNumber(week.label)} with no new hours for these work packages.` : "No changes selected."}</p> : null}</div>
      {preview.unchanged.length ? <><h4>Work packages left unchanged</h4><ul>{preview.unchanged.map(item =>
        <li key={item.id}><strong>{itemName(item)}</strong> · {item.reason}</li>)}</ul></> : null}
      {preview.problems.length ? <><h4>Problem rows</h4><ul>{preview.problems.map(problem =>
        <li key={problem.row}><strong>{problem.issueKey || `Record ${problem.row}`}</strong>{problem.summary ? ` · ${problem.summary}` : ""} · {problem.reason}</li>)}</ul></> : null}
    </section> : null}
  </EditorModal>;
}
