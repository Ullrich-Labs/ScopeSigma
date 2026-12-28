"use client";
import { useId, useState } from "react";
import type { EditingMutationResult, EditingSnapshot } from "@/contracts/editing";
import { EditingRequestError, useEditingSave } from "@/features/editing/api";
import { EditorError, EditorModal } from "@/features/editing/editor-modal";

/** Switches the project's Weekly hours import on or off (D-219 / ADR-116 decision 1). */
export function WeeklyHoursSettingEditor({ snapshot, changeSetId, onClose, onSaved }: {
  snapshot: EditingSnapshot; changeSetId: string; onClose: () => void; onSaved: (result: EditingMutationResult) => void;
}) {
  const formId = useId();
  const helpId = useId();
  const current = snapshot.weeklyHoursSetting;
  const [enabled, setEnabled] = useState(current.enabled);
  const save = useEditingSave(snapshot.project.id, onSaved);
  const conflict = save.error instanceof EditingRequestError && save.error.status === 409;
  return <EditorModal title="Weekly hours import" eyebrow="Project setup · Progress" dirty={enabled !== current.enabled} busy={save.busy} onClose={onClose}
    primaryAction={<button data-editor-primary="" aria-keyshortcuts="Enter" title="Save setting (Enter)" form={formId} type="submit" className="tool-button primary-action"
      disabled={save.busy || conflict || enabled === current.enabled}>{save.busy ? "Saving…" : "Save setting"}</button>}>
    <p>Use this when you report hours every week: import the Jira file on Tuesday for the week before, then send the report on Wednesday. Each import then asks which week it covers, and Progress shows the hours of each week by Department/Expertise. Changes are saved in the selected Change Set and kept in History.</p>
    <form id={formId} onSubmit={event => {
      event.preventDefault();
      save.save({ action: "weeklyHoursSetting.set", changeSetId, baseRevisionId: current.revisionId, enabled });
    }}>
      <fieldset className="editing-fields-reset" disabled={save.busy || conflict}>
        <label className="editing-check">
          <input type="checkbox" checked={enabled} aria-describedby={helpId} onChange={event => setEnabled(event.target.checked)} />
          Weekly hours import (due Tuesday)
        </label>
        <p id={helpId} className="detail-note">While this is on and last week has not been imported, Hours by week and its export are blocked for that week. Turning it off keeps every week already imported.</p>
      </fieldset>
      <EditorError error={save.error} />
      {conflict ? <p role="note">Close this editor and open Project setup again to see the current value.</p> : null}
    </form>
  </EditorModal>;
}
