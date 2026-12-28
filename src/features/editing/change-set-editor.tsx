"use client";
import { reasonLabel } from "@/shared/plain-language";

import { useId, useState } from "react";
import type { EditingMutationResult, EditingSnapshot } from "@/contracts/editing";
import { optionalText, useEditingSave } from "@/features/editing/api";
import { EditSection, EditorError, EditorModal, EditorValidation, Field } from "@/features/editing/editor-modal";
import { changeSetExplanation } from "@/features/help/field-help";

/**
 * New Change Set, shown in the Change Set chooser's pane activity (D-137 / ADR-075 §3.5). Cancel returns to the
 * chooser; creating saves the Change Set and selects it.
 */
export function ChangeSetEditor({ snapshot, resume, onClose, onCreated }: {
  snapshot: EditingSnapshot; resume?: string; onClose: () => void; onCreated: (result: EditingMutationResult) => void;
}) {
  const formId = useId();
  const [code, setCode] = useState(""), [reason, setReason] = useState(snapshot.reasonCodes[0] ?? "");
  const [internal, setInternal] = useState(""), [customer, setCustomer] = useState("");
  const save = useEditingSave(snapshot.project.id, onCreated);
  return <EditorModal primaryAction={<button data-editor-primary="" aria-keyshortcuts="Enter" title={("Create Change Set") + " (Enter)"} form={formId} type="submit" className="tool-button primary-action" disabled={save.busy || !internal.trim()}>{save.busy ? "Creating…" : "Create Change Set"}</button>} eyebrow="Editing" footerNote={resume ? `Then: ${resume}.` : undefined} title="New Change Set" dirty={!!(code || internal || customer) || reason !== (snapshot.reasonCodes[0] ?? "")} busy={save.busy} busyLabel="Creating…" onClose={onClose}>
    <EditorValidation sources={[{ error: save.error, submitted: save.submittedValues }]} draft={{ code: optionalText(code), reasonCode: reason, internalReason: internal, customerExplanation: optionalText(customer) }}><form id={formId} onSubmit={event => { event.preventDefault(); save.save({ action: "changeSet.create", code: optionalText(code), reasonCode: reason, internalReason: internal, customerExplanation: optionalText(customer) }); }}>
      <fieldset className="editing-fields-reset" disabled={save.busy}><EditSection title="Why is the project changing?" note={changeSetExplanation}>
        <div className="editing-form-grid"><Field path={["code"]} helpKey="changeSetCode" label="Change Set code"><input maxLength={200} value={code} onChange={event => setCode(event.target.value)} placeholder="For example: REVIEW-01" /></Field>
          <Field path={["reasonCode"]} helpKey="changeReason" label="Change reason"><select required value={reason} onChange={event => setReason(event.target.value)}>{snapshot.reasonCodes.map(value => <option key={value} value={value}>{reasonLabel(value)}</option>)}</select></Field>
          <Field path={["internalReason"]} helpKey="internalReason" label="Internal reason" wide><textarea required minLength={1} maxLength={2000} rows={3} value={internal} onChange={event => setInternal(event.target.value)} /></Field>
          <Field path={["customerExplanation"]} helpKey="customerExplanation" label="Customer explanation (optional)" wide><textarea rows={2} value={customer} onChange={event => setCustomer(event.target.value)} /></Field></div>
      </EditSection></fieldset><EditorError error={save.error} />

    </form></EditorValidation>
  </EditorModal>;
}
