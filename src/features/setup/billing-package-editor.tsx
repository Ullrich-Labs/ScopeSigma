"use client";
import { useId, useState } from "react";
import type { EditingMutationResult, EditingSnapshot } from "@/contracts/editing";
import { EditingRequestError, useEditingSave } from "@/features/editing/api";
import { EditorError, EditorModal, EditorValidation, Field } from "@/features/editing/editor-modal";

export type BillingPackageChoice = NonNullable<EditingSnapshot["billingPackages"]>[number];

/**
 * Adds, changes or retires one billing package (D-222 / ADR-118 decisions 1 and 3). Each save is one project
 * mutation in the selected Change Set; retirement cannot be undone and keeps existing assignments readable.
 */
export function BillingPackageEditor({ snapshot, changeSetId, entry, action, onClose, onSaved }: {
  snapshot: EditingSnapshot; changeSetId: string; entry: BillingPackageChoice | null; action: "add" | "change" | "retire";
  onClose: () => void; onSaved: (result: EditingMutationResult) => void;
}) {
  const formId = useId();
  const [code, setCode] = useState(entry?.code ?? "");
  const [name, setName] = useState(entry?.name ?? "");
  const [modul, setModul] = useState(entry?.modul ?? "");
  const save = useEditingSave(snapshot.project.id, onSaved);
  const conflict = save.error instanceof EditingRequestError && save.error.status === 409;
  const dirty = action === "retire" || code !== (entry?.code ?? "") || name !== (entry?.name ?? "") || modul !== (entry?.modul ?? "");
  const title = action === "add" ? "Add billing package" : action === "change" ? `Change billing package ${entry!.code}` : `Retire billing package ${entry!.code}`;
  const label = action === "add" ? "Add billing package" : action === "change" ? "Save billing package" : "Retire billing package";
  return <EditorModal title={title} eyebrow="Project setup · Billing packages" dirty={dirty} busy={save.busy} onClose={onClose}
    primaryAction={<button data-editor-primary="" aria-keyshortcuts="Enter" title={`${label} (Enter)`} form={formId} type="submit" className="tool-button primary-action"
      disabled={save.busy || conflict || !dirty}>{save.busy ? "Saving…" : label}</button>}>
    {action === "retire"
      ? <p>Retire <strong>{entry!.code} · {entry!.name}</strong>? Groups and work packages assigned to it keep the assignment and still count under it, but it cannot be chosen for new assignments. Retirement cannot be undone.</p>
      : <p>A billing package is the customer&apos;s unit for billing and monthly reporting, for example AP-001 or a change request such as CR08. Assign groups or work packages to it in the item editor; everything below an assigned group follows. The ID must be unique in this project.</p>}
    <EditorValidation sources={[{ error: save.error, submitted: save.submittedValues }]} draft={{ code, name, modul }}><form id={formId} onSubmit={event => {
      event.preventDefault();
      const values = { code, name, modul: modul.trim() === "" ? null : modul };
      if (action === "add") save.save({ action: "billingPackage.create", changeSetId, ...values });
      else if (action === "change") save.save({ action: "billingPackage.revise", changeSetId, billingPackageId: entry!.id, baseRevisionId: entry!.currentRevisionId, ...values });
      else save.save({ action: "billingPackage.retire", changeSetId, billingPackageId: entry!.id, baseRevisionId: entry!.currentRevisionId });
    }}>
      {action === "retire" ? null : <fieldset className="editing-fields-reset setup-row" disabled={save.busy || conflict}>
        <Field label="ID" helpKey="billingPackageCode" path={["code"]}><input required maxLength={40} value={code} placeholder="AP-001" onChange={event => setCode(event.target.value)} /></Field>
        <Field label="Name" helpKey="billingPackageName" path={["name"]}><input required maxLength={200} value={name} onChange={event => setName(event.target.value)} /></Field>
        <Field label="Modul" helpKey="billingPackageModul" path={["modul"]}><input maxLength={100} value={modul} placeholder="CDR2" onChange={event => setModul(event.target.value)} /></Field>
      </fieldset>}
      <EditorError error={save.error} />
      {conflict ? <p role="note">Close this editor and open Project setup again to see the current values.</p> : null}
    </form></EditorValidation>
  </EditorModal>;
}
