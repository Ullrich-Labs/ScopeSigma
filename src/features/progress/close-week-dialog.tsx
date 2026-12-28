"use client";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import type { EditingMutationResult } from "@/contracts/editing";
import type { WeeklyHoursResponse } from "@/contracts/weekly-hours";
import { importWeekChoices, isoWeek, weeklyHoursText } from "@/domain/progress/weekly-hours";
import { EditingRequestError, useEditingSave } from "@/features/editing/api";
import { EditorError, EditorModal } from "@/features/editing/editor-modal";
import { readWorkspace } from "@/features/scope/api";
import { formatCalendarDate } from "@/shared/calendar-date";

/**
 * Close a week with the hours entered by hand (D-223, #1042): records the week from the recorded totals as they stand,
 * without a Jira file, with the same week limits and replacement rule as the weekly import (ADR-116 decision 2).
 */
const weekNumber = (label: string) => label.replace(/^W0?/, "");
function localToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
function localTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
}

export function CloseWeekDialog({ projectId, onClose, onSaved }: {
  projectId: string; onClose: () => void; onSaved: (result: EditingMutationResult) => void;
}) {
  const formId = useId();
  const weekId = useId();
  const noteId = useId();
  const today = localToday();
  const weekly = useQuery<WeeklyHoursResponse>({
    staleTime: 0, gcTime: 0,
    queryKey: ["weekly-hours-close", projectId, today],
    queryFn: ({ signal }) => readWorkspace<WeeklyHoursResponse>(`/api/projects/${projectId}/weekly-hours?${new URLSearchParams({ today, level: "2" })}`, signal),
  });
  const save = useEditingSave(projectId, result => onSaved(result));
  const conflict = save.error instanceof EditingRequestError && save.error.status === 409;
  const data = weekly.data;
  const choices = data?.settingEnabled ? importWeekChoices({ latestImportedWeek: data.latestImportedWeek, today }) : [];
  const [chosen, setChosen] = useState<string | null>(null);
  const week = choices.find(choice => choice.weekStart === (chosen ?? choices[0]?.weekStart)) ?? null;
  const latest = data?.latestImportedWeek ?? null;
  const canSave = !!week && !save.busy && !conflict && !save.uncertain;
  const note = !data ? (weekly.isError ? "The weeks could not be loaded. Close this dialog and try again." : "Loading the weeks…")
    : !data.settingEnabled ? "Weekly hours import is off for this project, so no week can be closed."
    : week === null ? "The latest recorded week is later than last week. Ask your administrator to check the server's date."
    : latest === week.weekStart ? `This replaces the earlier import of week ${weekNumber(week.label)}; the latest import of a week counts.`
    : latest === null ? "This is the first recorded week: it sets the opening balance, everything recorded up to now."
    : `The hours of week ${weekNumber(week.label)} will be the totals as they stand now minus those at week ${weekNumber(isoWeek(latest).label)}.`;

  return <EditorModal title="Close a week by hand" eyebrow="Hours by week" dirty={false} busy={save.busy} onClose={onClose}
    primaryAction={<button data-editor-primary="" form={formId} type="submit" className="tool-button primary-action" disabled={!canSave}>
      {save.busy ? "Saving…" : week ? `Close week ${weekNumber(week.label)}` : "Close week"}</button>}>
    <p>Use this when your team enters Actual effort by hand instead of importing a Jira file. Closing a week records it from the hours entered so far, so Hours by week and its export work for that week. No hours are changed and no file is read. It is saved as its own Change Set and kept in History.</p>
    <form id={formId} onSubmit={event => {
      event.preventDefault();
      if (!canSave || !week) return;
      save.save({ action: "weeklyHours.closeWeek", weekStart: week.weekStart, expectedLatestImportedWeek: latest, timeZone: localTimeZone() });
    }}>
      <fieldset className="editing-fields-reset" disabled={save.busy || conflict || save.uncertain}>
        <div className="jira-effort-week" data-testid="close-week-choice">
          <label htmlFor={weekId}>Close week</label>{" "}
          <select id={weekId} value={week?.weekStart ?? ""} aria-describedby={noteId} disabled={!choices.length} onChange={event => setChosen(event.target.value)}>
            {choices.length === 0 ? <option value="">No week can be closed</option> : null}
            {choices.map(choice => <option key={choice.weekStart} value={choice.weekStart}>{choice.isoLabel} · week of {formatCalendarDate(choice.weekStart)}</option>)}
          </select>
          <p id={noteId} role="status">{note}</p>
          {data && week && latest !== null && !/^-?0(\.0+)?$/.test(data.sinceLatestImport)
            ? <p>{weeklyHoursText(data.sinceLatestImport)} h have been entered since the latest recorded week.</p> : null}
        </div>
      </fieldset>
      <EditorError error={save.error} />
      {conflict ? <p role="note">Close this dialog and open it again to see the current weeks.</p> : null}
    </form>
  </EditorModal>;
}
