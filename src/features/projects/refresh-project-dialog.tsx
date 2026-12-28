"use client";
import { LocalTimestamp } from "@/shared/local-timestamp";
import { recordAction } from "@/features/diagnostics/capture";
import { PRODUCT_NAME } from "@/shared/product-name";

import { omittedTransferIssuesMessage } from "@/domain/project-transfer/issues";
import { countLabel } from "@/shared/display-text";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { PROJECT_TRANSFER_LIMITS, transferReasonCodes } from "@/contracts/project-transfer";
import type { RefreshPreview, Resolutions } from "@/domain/project-refresh";
import { FilePicker } from "@/features/editing/file-picker";
import { SelectAllWarnings } from "@/features/editing/select-all-warnings";
import { browserActorHeaders } from "@/features/attribution/browser-actor";
import { EditingRequestError } from "@/features/editing/api";
import { EditorError, EditorModal, Field } from "@/features/editing/editor-modal";
import { FieldHelp } from "@/features/help/field-help-trigger";
import { metricTotalLabel, reasonLabel } from "@/shared/plain-language";
import { refreshAfterTotalsNote, refreshChangeLabel, refreshNumber, refreshPresentation, refreshUnitLabel } from "./refresh-presentation";

async function send<T>(projectId: string, command: string, body: unknown): Promise<T> {
  const response = await fetch(`/api/projects/${projectId}/refresh/${command}`, { method: "POST", headers: { "Content-Type": "application/json", ...browserActorHeaders() }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new EditingRequestError(response.status, result.error);
  return result;
}
const sorted = (choices: Resolutions) => JSON.stringify(Object.entries(choices).sort(([a], [b]) => a.localeCompare(b)));

export function RefreshProjectDialog({ projectId, onClose, onRefreshed }: { projectId: string; onClose: () => void; onRefreshed: (changes: number) => Promise<void> }) {
  const formId = useId();
  const [requestId] = useState(() => crypto.randomUUID());
  const [content, setContent] = useState("");
  const fileErrorId = useId(), analysisErrorId = useId(), previewErrorId = useId();
  const [fileError, setFileError] = useState<Error | null>(null);
  const [reading, setReading] = useState(false);
  const [preview, setPreview] = useState<RefreshPreview | null>(null);
  const [resolutions, setResolutions] = useState<Resolutions>({});
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const [draft, setDraft] = useState({ reasonCode: "OTHER" as typeof transferReasonCodes[number], internalReason: "", customerExplanation: "" });
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(0);
  const warningFields = useRef<HTMLFieldSetElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const internalReason = useRef<HTMLTextAreaElement>(null);
  const focusAfterUpdate = useRef(false);
  const analyze = useMutation({ mutationFn: async () => {
    const result = await send<RefreshPreview>(projectId, "preview", { content, resolutions });
    recordAction("import.previewed",{projectId}); setPreview(result); setResolutions(result.resolutions); setAcknowledged([]); setPage(0);
    if (result.changeSet && !draft.internalReason) setDraft({ ...result.changeSet, customerExplanation: result.changeSet.customerExplanation ?? "" });
  } });
  const commit = useMutation({ mutationFn: async () => {
    if (!preview) return;
    await send(projectId, "commit", { requestId, content, sha256: preview.sha256, fingerprint: preview.fingerprint, observedSequence: preview.observedSequence,
      resolutions: preview.resolutions, acknowledgedWarningIds: acknowledged, changeSet: { ...draft, customerExplanation: draft.customerExplanation.trim() || null } });
    recordAction("import.committed",{projectId}); await onRefreshed(preview.changes.length);
  } });
  const stale = !!preview && sorted(resolutions) !== sorted(preview.resolutions);
  const sourceInvalid = !!preview?.errors.length;
  const busy = reading || analyze.isPending || commit.isPending;
  const canCommit = !!preview && !stale && !preview.noChanges && !preview.errors.length && !preview.conflicts.some(c => c.required && !preview.resolutions[c.id])
    && preview.warnings.every(w => acknowledged.includes(w.id));
  const unacknowledgedWarnings = !!preview?.warnings.some(w => !acknowledged.includes(w.id));
  useEffect(() => {
    if (busy || !focusAfterUpdate.current) return;
    focusAfterUpdate.current = false;
    if (!analyze.isSuccess) return;
    const selectWarnings = unacknowledgedWarnings ? warningFields.current?.querySelector<HTMLInputElement>(".warnings-select-all input:not(:disabled), .import-warning input:not(:disabled):not(:checked)") : null;
    const next = selectWarnings ?? (refreshButton.current?.disabled ? internalReason.current : refreshButton.current);
    if (next?.closest(".editing-dialog-body")) next.scrollIntoView({ block: "nearest" });
    next?.focus({ preventScroll: true });
  }, [busy, preview, unacknowledgedWarnings, analyze.isSuccess]);
  const labels = useMemo(() => [...new Set(preview?.changes.flatMap(c => c.labels))].sort(), [preview]);
  const changes = useMemo(() => (preview?.changes.filter(c => !filter || c.labels.includes(filter)) ?? []).sort((a, b) => (a.labels[0] ?? "").localeCompare(b.labels[0] ?? "")), [preview, filter]);
  const pages = Math.max(1, Math.ceil(changes.length / 200));
  const display = useMemo(() => preview ? refreshPresentation(preview) : null, [preview]);
  return <EditorModal secondaryActions={<button type="button" className={`tool-button${stale || !preview ? " primary-action" : ""}`} disabled={!content || busy} onClick={() => { focusAfterUpdate.current = !!preview; analyze.mutate(); }}>{analyze.isPending ? "Analysing…" : preview ? "Update preview" : "Preview refresh"}</button>} primaryAction={preview ? <button form={formId} ref={refreshButton} type="submit" className={`tool-button${stale ? "" : " primary-action"}`} disabled={!canCommit || busy}>{commit.isPending ? "Refreshing project…" : "Refresh project"}</button> : null} title="Refresh from file" eyebrow="Update this project from an edited export" dirty={!!content} busy={busy} busyLabel={reading ? "Reading file…" : commit.isPending ? "Refreshing…" : "Analysing…"} onClose={onClose}>
    <div className="refresh-preview">
      <p>Use an edited export of this project, leaving its existing item refs and export source block unchanged. Any scope item left out of the file will be permanently retired, so review every change before refreshing.</p>
      <FilePicker label="Project refresh JSON file" helpKey="projectRefreshFile" disabled={busy}
      errorId={fileError ? fileErrorId : sourceInvalid ? previewErrorId : !preview && analyze.error ? analysisErrorId : undefined}
      invalid={!!fileError || sourceInvalid || !preview && analyze.error instanceof EditingRequestError && [400, 422].includes(analyze.error.status)} onChange={async event => {
        const file = event.target.files?.[0]; setPreview(null); setContent(""); setResolutions({}); setAcknowledged([]); setFileError(null); analyze.reset(); commit.reset();
        if (!file) return;
        if (file.size > PROJECT_TRANSFER_LIMITS.maxBytes + 3) { setFileError(new Error("Choose a JSON file no larger than 10 MiB.")); return; }
        setReading(true);
        try { setContent(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()).replace(/^\uFEFF/, "")); }
        catch { setFileError(new Error("Could not read that file. Save it as UTF-8 text and try again.")); } finally { setReading(false); }
      }} />
      <EditorError id={fileErrorId} error={fileError} />{!preview ? <EditorError id={analysisErrorId} error={analyze.error} /> : null}
      <p role="status" className="file-picker-next">{content && !preview && !busy && !analyze.error ? "File selected. Click Preview refresh to check it." : ""}</p>

      {preview && display ? <>
        <section className="editing-section" aria-label="Refresh preview">
          <h3>Preview</h3>
          <details><summary>Technical details</summary><p>Base sequence {preview.baseSequence} · {preview.baseReceipt ? <><LocalTimestamp iso={preview.baseReceipt.createdAt} /> · {display.command(preview.baseReceipt.commandType)}</> : "No base receipt"} · Current sequence {preview.observedSequence}</p></details>
          <p>{countLabel(preview.keptLocalChanges.length, `change made in ${PRODUCT_NAME} since the export is kept.`, `changes made in ${PRODUCT_NAME} since the export are kept.`)}</p>
          <p>{countLabel(preview.changes.filter(c => c.kind === "scope" && c.labels.includes("ADDED")).length, "item added", "items added")} · {preview.counts.retiredItems ?? 0} retired · {preview.changes.filter(c => c.labels.includes("MOVED")).length} moved · {countLabel(preview.changes.length, "change", "changes")} · {countLabel(preview.counts.estimateRevisions ?? 0, "updated estimate", "updated estimates")}</p>
          {preview.noChanges ? <p role="status">No changes to apply.</p> : null}
          {stale ? <p role="status" className="editing-notice">Choices changed. Click Update preview before refreshing the project.</p> : null}
          {preview.errors.length ? <div id={previewErrorId} className="editing-error" role="alert"><strong>Errors block refresh</strong><ul>{preview.errors.map(e => <li key={e.id}>{display.error(e)}</li>)}</ul></div> : <p>No blocking errors.</p>}
          {omittedTransferIssuesMessage(preview) ? <p role="alert">{omittedTransferIssuesMessage(preview)} Fix the listed issues in the file, then preview again.</p> : null}
          <div className="import-table"><table><caption>Project totals · hours</caption><thead><tr><th scope="col">Metric</th><th scope="col">Before</th><th scope="col">After</th></tr></thead><tbody>{Object.keys(preview.totals.before).map(key => <tr key={key}><th scope="row">{metricTotalLabel(key)}</th><td>{refreshNumber(preview.totals.before[key])}</td><td>{refreshNumber(preview.totals.after[key])}</td></tr>)}</tbody></table></div>
          {preview.hoursPerPhase.length ? <details><summary>Hours per phase</summary><ul>{preview.hoursPerPhase.map(p => <li key={p.ref}>{display.name(p.ref, "phase")}: {refreshNumber(p.beforeHours)} → {refreshNumber(p.afterHours)} h</li>)}</ul></details> : null}
        </section>
        {preview.conflicts.length ? <section className="editing-section" aria-label="Refresh conflicts"><h3>Choose how to resolve conflicts <FieldHelp id="projectRefreshConflict" /></h3>
          <div className="editing-choices"><button type="button" className="tool-button" disabled={busy} onClick={() => setResolutions(Object.fromEntries(preview.conflicts.map(c => [c.id, "FILE"])))}>Use file for all</button>
            <button type="button" className="tool-button" disabled={busy} onClick={() => setResolutions(Object.fromEntries(preview.conflicts.map(c => [c.id, "LOCAL"])))}>{`Keep ${PRODUCT_NAME} for all`}</button></div>
          {preview.conflicts.map(c => <fieldset className="refresh-conflict" key={c.id} disabled={busy || !c.required}><legend>{display.conflictTitle(c)}</legend>
            {!c.required && c.governedBy ? <p>{display.governed(c.governedBy)}</p> : null}
            <div className="refresh-conflict-values">{[["Base", c.base], [`${PRODUCT_NAME}`, c.local], ["File", c.file]].map(([name, value]) => <div key={name as string}><strong>{name as string}</strong><p>{display.value(c.unit, value, { kind: display.conflictKind(c), source: name === "File" ? "file" : "stored" })}</p></div>)}</div>
            {c.affectedItems ? <><p>{countLabel(c.affectedItems.length, "affected item", "affected items")}, including {countLabel(c.localAdditions?.length ?? 0, `item added in ${PRODUCT_NAME}`, `items added in ${PRODUCT_NAME}`)}. Choosing Use file permanently retires every item listed below.</p>
              <p>Affected items: {c.affectedItems.map(ref => display.name(ref)).join(", ")}</p>{c.localAdditions?.length ? <p>{`${PRODUCT_NAME} additions: `}{c.localAdditions.map(ref => display.name(ref)).join(", ")}</p> : null}</> : null}
            <div className="editing-choices">{(["FILE", "LOCAL"] as const).map(choice => <label key={choice}><input type="radio" name={c.id} checked={resolutions[c.id] === choice} onChange={() => setResolutions(current => ({ ...current, [c.id]: choice }))} />{choice === "FILE" ? "Use file" : `Keep ${PRODUCT_NAME}`}</label>)}</div>
          </fieldset>)}

        </section> : null}
        {preview.ignoredResolutions.length ? <details><summary>{countLabel(preview.ignoredResolutions.length, "choice ignored", "choices ignored")}</summary><ul>{preview.ignoredResolutions.map(c => <li key={c.id}>{display.ignored(c)}</li>)}</ul></details> : null}
        <section className="editing-section" aria-label="Refresh changes"><h3>Changes</h3>
          <Field label="Filter changes by label"><select value={filter} onChange={e => { setFilter(e.target.value); setPage(0); }}><option value="">All changes</option>{labels.map(l => <option key={l} value={l}>{refreshChangeLabel(l)}</option>)}</select></Field>
          {changes.slice(page * 200, (page + 1) * 200).map((c, i) => <div key={`${c.kind}:${c.ref}`}>
            {i === 0 || changes[page * 200 + i - 1]?.labels[0] !== c.labels[0] ? <h4>{refreshChangeLabel(c.labels[0] ?? "Changes")}</h4> : null}
            <details><summary>{display.changeTitle(c)} · {c.labels.map(refreshChangeLabel).join(", ")}{c.sortKeyOnly ? " · order key only" : ""}</summary>
            <ul>{c.units.map(u => <li key={u.unit}><strong>{display.unit(u.unit, c.kind)}</strong>: <span>{display.value(u.unit, u.before, { kind: c.kind === "phase" ? "phase" : "scope", source: "stored" })} → {display.value(u.unit, u.after, { kind: c.kind === "phase" ? "phase" : "scope", source: "result" })}</span><p><small>{display.origin(u.origin)}</small></p></li>)}</ul>
            {c.beforeTotals || c.afterTotals ? <><p>Estimate totals before (stored): {display.totals(c.beforeTotals)}</p><p>Estimate totals after{c.afterTotals ? ` (${refreshAfterTotalsNote(c.labels)})` : ""}: {display.totals(c.afterTotals)}</p>
              <p>Phase hours before: {c.beforeHours?.map(row => `${display.name(row.phase, "phase")}: ${refreshNumber(row.value)} h`).join(", ") || "—"}</p>
              <p>Phase hours after: {c.afterHours?.map(row => `${display.name(row.phase, "phase")}: ${refreshNumber(row.value)} h`).join(", ") || "—"}</p></> : null}
          </details></div>)}
          <div className="editing-actions"><span>{countLabel(changes.length, "change", "changes")} · Page {page + 1} of {pages}</span><button type="button" className="tool-button" disabled={!page} onClick={() => setPage(p => p - 1)}>Previous changes</button><button type="button" className="tool-button" disabled={page + 1 >= pages} onClick={() => setPage(p => p + 1)}>Next changes</button></div>
        </section>
        {preview.keptLocalChanges.length ? <details><summary>{`Kept ${PRODUCT_NAME} `}{preview.keptLocalChanges.length === 1 ? "change" : "changes"} ({preview.keptLocalChanges.length}) <FieldHelp id="projectRefreshKept" /></summary><ul>{preview.keptLocalChanges.map((c, i) => <li key={i}>{display.subject(c.ref, undefined, c.unit, c.kind === "phase" ? "phase" : "scope")} · {display.unit(c.unit)}: <span>{display.value(c.unit, c.base, { kind: c.kind === "phase" ? "phase" : "scope" })} → {display.value(c.unit, c.local, { kind: c.kind === "phase" ? "phase" : "scope" })}</span></li>)}</ul></details> : null}
        {preview.calculationDifferences.map(d => <details key={d.ref}><summary>{display.recalculationLabel(d.ref)}</summary><p>Calculator version {d.oldVersion ?? "not supplied"} → {d.newVersion}</p><p>Before recalculation: {display.totals(d.before)}</p><p>After (recalculated result): {display.totals(d.after)}</p><ul>{d.allocations.map(a => <li key={a.phase}>{display.name(a.phase, "phase")}: {refreshNumber(a.beforeHours)} → {refreshNumber(a.afterHours)} h</li>)}</ul></details>)}
        {preview.reviewNotes ? Object.entries(preview.reviewNotes).map(([name, notes]) => <details key={name}><summary>{refreshUnitLabel(name)}</summary><ul>{notes?.map((note, i) => <li key={i}>{note}</li>)}</ul></details>) : null}
        {preview.rationales.length ? <details><summary>Estimate rationales</summary><ul>{preview.rationales.map(r => <li key={r.ref}>{display.subject(r.ref)}: {r.rationale}</li>)}</ul></details> : null}
        {preview.warnings.length ? <fieldset ref={warningFields} className="editing-fields-reset"><legend>Review and acknowledge every warning</legend><SelectAllWarnings warnings={preview.warnings} excludedRules={["W7", "W12"]} acknowledged={acknowledged} disabled={busy || stale} onChange={setAcknowledged} />{preview.warnings.map(w => <label key={w.id} className="import-warning"><input type="checkbox" disabled={busy || stale} checked={acknowledged.includes(w.id)} onChange={event => setAcknowledged(current => event.target.checked ? [...current, w.id] : current.filter(id => id !== w.id))} /><span>{display.warning(w)}</span></label>)}</fieldset> : null}
        <form id={formId} onSubmit={event => { event.preventDefault(); if (canCommit && !busy) commit.mutate(); }}>
          <fieldset className="editing-fields-reset editing-form-grid" disabled={busy}>
            <Field label="Change Set reason" helpKey="changeReason" wide><select value={draft.reasonCode} onChange={e => setDraft({ ...draft, reasonCode: e.target.value as typeof draft.reasonCode })}>{transferReasonCodes.map(code => <option key={code} value={code}>{reasonLabel(code)}</option>)}</select></Field>
            <Field label="Internal reason" helpKey="internalReason" wide><textarea ref={internalReason} required maxLength={2000} value={draft.internalReason} onChange={e => setDraft({ ...draft, internalReason: e.target.value })} /></Field>
            <Field label="Customer explanation (optional)" helpKey="customerExplanation" wide><textarea value={draft.customerExplanation} onChange={e => setDraft({ ...draft, customerExplanation: e.target.value })} /></Field>
          </fieldset>
          <EditorError error={analyze.error} /><EditorError error={commit.error} />
          {commit.error instanceof EditingRequestError && commit.error.status === 409 ? <p role="status">Click Update preview before refreshing again. If your connection dropped during refresh, click Refresh project again without changing the form.</p> : null}

        </form>
      </> : null}
    </div>
  </EditorModal>;
}
