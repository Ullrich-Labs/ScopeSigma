"use client";
import { useId, useState } from "react";
import type { EditingMutationResult, EditingSnapshot } from "@/contracts/editing";
import { EditingRequestError, useEditingSave } from "@/features/editing/api";
import { EditorError, EditorModal, EditorValidation, Field } from "@/features/editing/editor-modal";

/** Changes the project's productive hours per FTE day for the calculated Staffing view (D-209 / ADR-110). */
export function StaffingSettingEditor({ snapshot, changeSetId, onClose, onSaved }: {
  snapshot: EditingSnapshot; changeSetId: string; onClose: () => void; onSaved: (result: EditingMutationResult) => void;
}) {
  const formId = useId();
  const current = snapshot.staffingSetting;
  const [value, setValue] = useState(current.productiveHoursPerDay);
  const save = useEditingSave(snapshot.project.id, onSaved);
  const conflict = save.error instanceof EditingRequestError && save.error.status === 409;
  const unchanged = value.trim() === "" || Number(value) === Number(current.productiveHoursPerDay);
  return <EditorModal title="Productive hours per FTE day" eyebrow="Project setup · Staffing" dirty={value !== current.productiveHoursPerDay} busy={save.busy} onClose={onClose}
    primaryAction={<button data-editor-primary="" aria-keyshortcuts="Enter" title="Save hours (Enter)" form={formId} type="submit" className="tool-button primary-action"
      disabled={save.busy || conflict || unchanged}>{save.busy ? "Saving…" : "Save hours"}</button>}>
    <p>The Staffing tab calculates FTE as phase hours ÷ (phase working days × this number). Resource demand hours in Scope always use 7.1 h/day. Current setting: {current.productiveHoursPerDay} h{current.revisionId ? "" : " (default)"}. Changes are saved in the selected Change Set and kept in History.</p>
    <EditorValidation sources={[{ error: save.error, submitted: save.submittedValues }]} draft={{ productiveHoursPerDay: value }}>
      <form id={formId} onSubmit={event => {
        event.preventDefault();
        save.save({ action: "staffingSetting.set", changeSetId, baseRevisionId: current.revisionId, productiveHoursPerDay: value.trim() });
      }}>
        <fieldset className="editing-fields-reset" disabled={save.busy || conflict}>
          <Field label="Productive hours per FTE day" helpKey="productiveHoursPerDay" path={["productiveHoursPerDay"]} width="hours">
            <input required inputMode="decimal" maxLength={5} value={value} onChange={event => setValue(event.target.value)} />
          </Field>
        </fieldset>
        <EditorError error={save.error} />
        {conflict ? <p role="note">Close this editor and open Project setup again to see the current value.</p> : null}
      </form>
    </EditorValidation>
  </EditorModal>;
}
