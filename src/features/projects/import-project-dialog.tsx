"use client";
import { recordAction } from "@/features/diagnostics/capture";

import { omittedTransferIssuesMessage } from "@/domain/project-transfer/issues";
import { countLabel } from "@/shared/display-text";
import { recalculationLabels, importErrorLabel, importWarningLabel } from "./import-presentation";
import { reasonLabel, fieldLabel } from "@/shared/plain-language";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { carryImportAcknowledgements } from "./import-acknowledgements";
import { PROJECT_TRANSFER_LIMITS, transferReasonCodes } from "@/contracts/project-transfer";
import type { TransferIssue, TransferPreview } from "@/domain/project-transfer/analyze";
import { FilePicker } from "@/features/editing/file-picker";
import { SelectAllWarnings } from "@/features/editing/select-all-warnings";
import { browserActorHeaders } from "@/features/attribution/browser-actor";
import { EditingRequestError } from "@/features/editing/api";
import { EditorError, EditorModal, EditorValidation, Field } from "@/features/editing/editor-modal";
import { significantDecimal } from "@/shared/decimal-text";

async function send<T>(command: string, body: unknown): Promise<T> {
  const response = await fetch(`/api/projects/import/${command}`, { method: "POST", headers: { "Content-Type": "application/json", ...browserActorHeaders() }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new EditingRequestError(response.status, result.error);
  return result;
}
function IssuePaths({ issue }: { issue: TransferIssue }) {
  return <details><summary>Technical details: {issue.paths.length} affected field{issue.paths.length === 1 ? "" : "s"}</summary><p>Issue reference: {issue.id}</p>
    <ul>{issue.paths.slice(0, 20).map(path => <li key={path}>{path}</li>)}</ul>
    {issue.paths.length > 20 ? <p>Showing the first 20 of {issue.paths.length} paths.</p> : null}</details>;
}
export function ImportProjectDialog({ onClose, onImported }: { onClose: () => void; onImported: (id: string) => Promise<void> }) {
  const formId = useId();
  const [requestId] = useState(() => crypto.randomUUID());
  const [content, setContent] = useState("");
  const fileErrorId = useId(), analysisErrorId = useId(), previewErrorId = useId();
  const [fileError, setFileError] = useState<Error | null>(null);
  const [draft, setDraft] = useState({ code: "", name: "", reasonCode: "OTHER" as typeof transferReasonCodes[number], internalReason: "", customerExplanation: "" });
  const [preview, setPreview] = useState<TransferPreview | null>(null);
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const [loadingFile, setLoadingFile] = useState(false);
  const importButton = useRef<HTMLButtonElement>(null);
  const validateButton = useRef<HTMLButtonElement>(null);
  const reviewWarningsButton = useRef<HTMLButtonElement>(null);
  const warningsFieldset = useRef<HTMLFieldSetElement>(null);
  const internalReasonField = useRef<HTMLTextAreaElement>(null);
  const readinessId = useId();
  const [validationRequested, setValidationRequested] = useState(false);
  const focusAfterInitialPreview = useRef(false);
  const focusAfterValidation = useRef(false);
  const previewInput = { content, ...(preview || draft.code ? { code: draft.code } : {}), ...(preview || draft.name ? { name: draft.name } : {}) };
  const commitInput = { content, requestId, sha256: preview?.sha256, fingerprint: preview?.fingerprint, acknowledgedWarningIds: acknowledged,
    code: draft.code, name: draft.name, changeSet: { reasonCode: draft.reasonCode, internalReason: draft.internalReason, customerExplanation: draft.customerExplanation.trim() || null } };
  const previewValidation = useMemo(() => {
    const issues = preview?.errors.filter(issue => issue.rule === "E2").flatMap(issue => issue.paths.map(path => ({ path: path.split("/").slice(2), message: issue.message })));
    return issues?.length ? new EditingRequestError(422, { code: "VALIDATION_FAILED", message: "Check the project code and name.", retryable: false, details: { issues } }) : null;
  }, [preview]);
  const analyze = useMutation({ mutationFn: async (input: typeof previewInput) => {
    const result = await send<TransferPreview>("preview", input);
    recordAction("import.previewed");
    commit.reset();
    setAcknowledged(current => carryImportAcknowledgements(preview, result, current)); setPreview(result);
    if (result.project) setDraft(current => ({ ...current, ...result.project!, ...(preview || current.internalReason || !result.changeSet ? {} : { ...result.changeSet, customerExplanation: result.changeSet.customerExplanation ?? "" }) }));
  } });
  const commit = useMutation({ mutationFn: async (input: typeof commitInput) => {
    if (!preview) return;
    const result = await send<{ projectId: string }>("commit", input);
    recordAction("import.committed",{projectId:result.projectId});
    await onImported(result.projectId);
  } });
  const recalculated = useMemo(() => recalculationLabels(preview ?? { calculationDifferences: [] }), [preview]);
  const sourceInvalid = !!preview?.errors.some(issue => issue.rule !== "E2");
  const busy = loadingFile || analyze.isPending || commit.isPending;
  const stale = !!preview?.project && (preview.project.code !== draft.code || preview.project.name !== draft.name);
  const pendingWarnings = preview?.warnings.filter(warning => !acknowledged.includes(warning.id)).length ?? 0;
  const missingReason = !draft.internalReason.trim();
  const canCommit = !!preview && !stale && !analyze.isError && !missingReason && preview.errors.length === 0 && pendingWarnings === 0;
  const validatePrimary = stale || !!previewValidation;
  const blockers = [
    analyze.isError ? "Could not finish checking the file. Review the error above and click Validate changes again." : null,
    stale ? "Code or name changed. Click Validate changes before importing." : null,
    preview?.errors.length ? `${countLabel(preview.errors.length, "error blocks", "errors block")} import. Review the errors in Preview.` : null,
    missingReason ? "Enter an Internal reason before importing." : null,
    pendingWarnings ? `Tick ${countLabel(pendingWarnings, "remaining warning", "remaining warnings")} before importing.` : null,
  ].filter(Boolean);
  const readiness = analyze.isPending ? "Validating changes…" : commit.isPending ? "Importing project…"
    : blockers.length ? `${analyze.isSuccess && !stale ? "Validation complete. " : ""}${blockers.join(" ")}`
    : commit.isError ? "Import failed. Check the error message above, fix the issue, and try again."
    : "Ready to import. Click Import project to create the new project.";
  useEffect(() => {
    if (busy) return;
    if (focusAfterInitialPreview.current) {
      focusAfterInitialPreview.current = false;
      if (analyze.isSuccess && !preview?.errors.some(issue => issue.rule === "E2")) validateButton.current?.focus({ preventScroll: true });
      return;
    }
    if (!focusAfterValidation.current) return;
    focusAfterValidation.current = false;
    // E2 errors retain EditorError's field focus. Other outcomes stay by the actions.
    if (!analyze.isSuccess || preview?.errors.some(issue => issue.rule === "E2")) return;
    if (missingReason) { internalReasonField.current?.focus(); return; }
    (pendingWarnings ? reviewWarningsButton.current : importButton.current?.disabled ? validateButton.current : importButton.current)?.focus({ preventScroll: true });
  }, [busy, preview, analyze.isSuccess, missingReason, pendingWarnings]);
  const validateChanges = () => { setValidationRequested(true); focusAfterValidation.current = true; analyze.mutate(previewInput); };
  const reviewWarnings = () => {
    const firstUnchecked = warningsFieldset.current?.querySelector<HTMLInputElement>('label.import-warning input:not(:checked)');
    firstUnchecked?.scrollIntoView({ block: "center" });
    firstUnchecked?.focus({ preventScroll: true });
  };
  return <EditorModal footerNote={preview ? <span id={readinessId} role="status" aria-atomic="true" className={`import-readiness${blockers.length ? " import-readiness-blocked" : ""}`}>{readiness}</span> : "Pick a JSON file, then click Preview import to check it."}
    secondaryActions={preview ? <>{pendingWarnings ? <button ref={reviewWarningsButton} type="button" className="tool-button" disabled={busy} onClick={reviewWarnings}>Review warnings</button> : null}<button ref={validateButton} type="button" className={`tool-button${validatePrimary ? " primary-action" : ""}`} disabled={busy} onClick={validateChanges}>{analyze.isPending ? "Validating…" : "Validate changes"}</button></> : <button type="button" className="tool-button primary-action" disabled={!content || busy} ref={validateButton} onClick={() => { focusAfterInitialPreview.current = true; analyze.mutate(previewInput); }}>{analyze.isPending ? "Analysing…" : "Preview import"}</button>}
    primaryAction={preview ? <button form={formId} ref={importButton} type="submit" aria-describedby={readinessId} className={`tool-button${validatePrimary ? "" : " primary-action"}`} disabled={!canCommit || busy}>{commit.isPending ? "Importing…" : "Import project"}</button> : null}
    title="Import project" eyebrow="New project from JSON" dirty={!!content} busy={busy} busyLabel={loadingFile ? "Reading file…" : commit.isPending ? "Importing…" : "Analysing…"} onClose={onClose}>
    <EditorValidation sources={[{ error: analyze.error, submitted: analyze.variables }, { error: commit.error, submitted: commit.variables },
      { error: previewValidation, submitted: preview?.project ?? undefined }]} draft={{ code: draft.code, name: draft.name, changeSet: commitInput.changeSet }}>
    <p>Importing creates a new project. Its code and name cannot be changed later. Preview the file and tick every warning before importing.</p>
    <FilePicker label="Project JSON file" helpKey="projectImportFile" disabled={busy}
      errorId={fileError ? fileErrorId : sourceInvalid ? previewErrorId : !preview && analyze.error ? analysisErrorId : undefined}
      invalid={!!fileError || sourceInvalid || !preview && analyze.error instanceof EditingRequestError && [400, 422].includes(analyze.error.status)} onChange={async event => {
      const file = event.target.files?.[0]; setPreview(null); setContent(""); setAcknowledged([]); setFileError(null); setValidationRequested(false); analyze.reset(); commit.reset();
      setDraft({ code: "", name: "", reasonCode: "OTHER", internalReason: "", customerExplanation: "" });
      if (!file) return;
      if (file.size > PROJECT_TRANSFER_LIMITS.maxBytes + 3) { setFileError(new Error("Choose a JSON file no larger than 10 MiB.")); return; }
      setLoadingFile(true);
      try { setContent(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()).replace(/^\uFEFF/, "")); } catch { setFileError(new Error("Could not read that file. Save it as UTF-8 text and try again.")); } finally { setLoadingFile(false); }
    }} />
    <EditorError id={fileErrorId} error={fileError} />{!preview ? <EditorError id={analysisErrorId} error={analyze.error} /> : null}
    <p role="status" className="file-picker-next">{content && !preview && !busy && !analyze.error ? "File selected. Click Preview import to check it." : ""}</p>

    {preview ? <>
      <section className="editing-section import-preview" aria-label="Import preview"><h3>Preview</h3>
        <p>{countLabel(preview.counts.scopeItems, "scope item", "scope items")} · {countLabel(preview.counts.workPackages, "work package", "work packages")} · {countLabel(preview.counts.estimates, "estimate", "estimates")} · {countLabel(preview.counts.phases, "phase", "phases")}</p>
        <p>{countLabel(preview.counts.resourceTypes, "resource type", "resource types")} · {countLabel(preview.counts.resourceAssignments, "resource assignment", "resource assignments")} · {countLabel(preview.counts.tags, "tag", "tags")} · {countLabel(preview.counts.dimensions, "dimension", "dimensions")} · {countLabel(preview.counts.dimensionValues, "dimension value", "dimension values")}</p>
        {preview.errors.length ? <div id={previewErrorId} className="editing-error" role="alert"><strong>Errors block import</strong><ul>{preview.errors.map(e => <li key={e.id}>{importErrorLabel(e)}<IssuePaths issue={e} /></li>)}</ul></div> : <p>No blocking errors.</p>}
        {omittedTransferIssuesMessage(preview) ? <p role="alert">{omittedTransferIssuesMessage(preview)} Fix the listed issues in the file, then preview it again.</p> : null}
        {preview.warnings.length ? <fieldset ref={warningsFieldset} className="import-warnings"><legend>Warnings (tick each one to continue)</legend><p>{pendingWarnings ? `${pendingWarnings} of ${preview.warnings.length} warnings left to tick. Read each warning before ticking it.` : "All warnings acknowledged."}</p><SelectAllWarnings warnings={preview.warnings} acknowledged={acknowledged} disabled={busy} onChange={setAcknowledged} />{preview.warnings.map(w => <label key={w.id} className="import-warning"><input type="checkbox" aria-label={importWarningLabel(w, preview.warnings, recalculated)} disabled={busy} checked={acknowledged.includes(w.id)} onChange={event => setAcknowledged(current => event.target.checked ? [...current, w.id] : current.filter(id => id !== w.id))} /><span>{importWarningLabel(w, preview.warnings, recalculated)}</span><span><IssuePaths issue={w} /></span></label>)}</fieldset> : null}
        {preview.hoursPerPhase.length ? <div className="import-table"><table><caption>Hours per phase · before conversion / after import</caption><thead><tr><th scope="col">Phase</th><th scope="col">Before · h</th><th scope="col">After · h</th></tr></thead><tbody>{preview.hoursPerPhase.map(p => <tr key={p.ref}><th scope="row">{p.name}</th><td>{significantDecimal(p.beforeHours)}</td><td>{significantDecimal(p.afterHours)}</td></tr>)}</tbody></table></div> : null}
        {preview.calculationDifferences.map(d => <div key={d.ref} className="editing-section"><h4>{recalculated.get(d.ref)}</h4><details><summary>Technical details</summary>{d.ref}</details><p>{d.oldVersion ?? "Unspecified version"} → {d.newVersion}</p>
          <p>Expected: {d.before ? significantDecimal(d.before.expectedEffortHours) : "Not supplied"} → {significantDecimal(d.after.expectedEffortHours)} h · Contingency: {d.before ? significantDecimal(d.before.contingencyHours) : "Not supplied"} → {significantDecimal(d.after.contingencyHours)} h · Buffer: {d.before ? significantDecimal(d.before.commercialBufferHours) : "Not supplied"} → {significantDecimal(d.after.commercialBufferHours)} h · Quoted: {d.before ? significantDecimal(d.before.quotedEffortHours) : "Not supplied"} → {significantDecimal(d.after.quotedEffortHours)} h</p>
          <ul>{d.allocations.map(a => <li key={a.phase}>Phase allocation: {significantDecimal(a.beforeHours)} → {significantDecimal(a.afterHours)} h<details><summary>Technical details</summary>{a.phase}</details></li>)}</ul></div>)}
        {preview.reviewNotes ? Object.entries(preview.reviewNotes).map(([label, notes]) => <div key={label}><h4>{fieldLabel(label)}</h4><ul>{notes?.map((note, i) => <li key={i}>{note}</li>)}</ul></div>) : null}
        {preview.rationales.length ? <div><h4>Estimate rationales</h4><ul>{preview.rationales.map(r => <li key={r.ref}>{r.rationale}<details><summary>Technical details</summary>{r.ref}</details></li>)}</ul></div> : null}
      </section>
      <form id={formId} onSubmit={event => { event.preventDefault(); if (busy) return; if (canCommit) commit.mutate(commitInput); else if (validatePrimary) validateChanges(); }}
        onKeyDown={event => {
          // A disabled Import submit button suppresses native implicit submission.
          if (event.key === "Enter" && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement && !busy && !canCommit && validatePrimary) {
            event.preventDefault(); validateChanges();
          }
        }}>
        <fieldset className="editing-fields-reset editing-form-grid" disabled={busy}>
          <Field label="Project code" helpKey="projectCode" path={["code"]}><input required maxLength={100} value={draft.code} onChange={e => setDraft({ ...draft, code: e.target.value })} /></Field>
          <Field label="Project name" path={["name"]}><input required maxLength={300} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></Field>
          <Field label="Change Set reason" helpKey="projectImportReason" path={["changeSet", "reasonCode"]}><select value={draft.reasonCode} onChange={e => setDraft({ ...draft, reasonCode: e.target.value as typeof draft.reasonCode })}>{transferReasonCodes.map(code => <option key={code} value={code}>{reasonLabel(code)}</option>)}</select></Field>
          <Field label="Internal reason" helpKey="internalReason" path={["changeSet", "internalReason"]} error={validationRequested && missingReason ? "Enter an Internal reason before importing." : null} wide><textarea ref={internalReasonField} required maxLength={2000} value={draft.internalReason} onChange={e => setDraft({ ...draft, internalReason: e.target.value })} /></Field>
          <Field label="Customer explanation (optional)" helpKey="customerExplanation" path={["changeSet", "customerExplanation"]} wide><textarea value={draft.customerExplanation} onChange={e => setDraft({ ...draft, customerExplanation: e.target.value })} /></Field>
        </fieldset>

        <EditorError error={previewValidation} /><EditorError error={analyze.error} /><EditorError error={commit.error} />

      </form>
    </> : null}
    </EditorValidation>
  </EditorModal>;
}
