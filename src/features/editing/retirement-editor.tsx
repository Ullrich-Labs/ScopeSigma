"use client";
import { SavedState } from "@/features/shell/saved-state";
import { countLabel } from "@/shared/display-text";

import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { useId, useState } from "react";
import type { EditingMutationResult, EditingRetirementPreview, EditingSnapshot } from "@/contracts/editing";
import { editingCommand, EditingRequestError, useEditingSave } from "@/features/editing/api";
import { EditorError, EditorModal, EditorValidation, Field } from "@/features/editing/editor-modal";
import type { RetiredReason } from "@/shared/enumerations";

/**
 * The retirement review (D-137 / ADR-075 §3.6, §4.10): a wide details-pane activity. The server preview lists the
 * complete subtree with the item and estimate revisions it checked; the acknowledgement is bound to that preview
 * (sequence, items and base revisions), so a conflict or a refreshed preview needs a renewed acknowledgement. The
 * D-135 footer is Refresh preview → Cancel → Confirm retirement; Confirm submits the review form.
 */
export function RetirementEditor({ snapshot, rootId, changeSetId, onClose, onSaved }: {
  snapshot: EditingSnapshot; rootId: string; changeSetId: string; onClose: () => void; onSaved: (result: EditingMutationResult) => void;
}) {
  const formId = useId(), noteId = useId(), warningId = useId();
  const [reason, setReason] = useState<RetiredReason>("SCOPE_REMOVED");
  const [confirmedPreview, setConfirmedPreview] = useState<string | null>(null);
  const save = useEditingSave(snapshot.project.id, onSaved);
  const preview = useQuery({ queryKey: ["retirement-preview", snapshot.project.id, rootId], staleTime: 0, retry: false,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: () => editingCommand<EditingRetirementPreview>(snapshot.project.id, { action: "retirement.preview", rootScopeItemId: rootId }) });
  const previewFingerprint = preview.data ? JSON.stringify({ sequence: preview.data.sequence, items: preview.data.items,
    baseRevisionIds: preview.data.baseRevisionIds, baseEstimateRevisionIds: preview.data.baseEstimateRevisionIds }) : null;
  const conflict = save.error instanceof EditingRequestError && save.error.status === 409 ? save.error.currentSnapshot : undefined;
  // A conflict clears the acknowledgement: the refreshed preview needs a renewed review.
  const confirmed = !conflict && confirmedPreview !== null && confirmedPreview === previewFingerprint;
  const currentById = new Map(conflict?.items.map(item => [item.id, item]) ?? []);
  // Revision numbers of the checked base revisions, when the editing information holds the same revision. Otherwise
  // (editing information refreshed before or after the preview) the label names the preview's snapshot instead.
  const revisions = new Map(snapshot.items.flatMap(item => [[item.revisionId, item.revisionNumber], ...(item.estimate ? [[item.estimate.revisionId, item.estimate.revisionNumber]] : [])] as Array<[string, number]>));
  const outline = new Map(snapshot.items.map(item => [item.id, item.values.outlineCode]));
  const revisionText = (revisionId: string | undefined, sequence: number) => revisionId === undefined ? null
    : revisions.has(revisionId) ? `revision ${revisions.get(revisionId)}` : <>revision from <SavedState sequence={sequence} /></>;
  // Checking the subtree is a running operation like a save: the pane's ×, Cancel and outside transitions wait for it
  // with this reason (ADR-075 4.7).
  const checking = "Checking all affected items and estimates…";
  const refresh = () => { setConfirmedPreview(null); save.reset(); void preview.refetch(); };
  const disabledReason = save.busy ? "Retiring…" : preview.isFetching ? checking
    : conflict ? "Refresh the retirement preview and review it again." : !preview.data ? "Could not load the list of affected items. Click Retry retirement preview."
    : !confirmed ? "Tick the confirmation box after checking every item listed below." : "Retirement cannot be undone.";
  return <EditorModal eyebrow="Retirement review" footerNote={<span id={noteId}>{disabledReason}</span>}
    secondaryActions={<button type="button" className={preview.data ? "tool-button" : "tool-button primary-action"} disabled={save.busy || preview.isFetching} onClick={refresh}>{conflict ? "Refresh retirement preview" : preview.isError ? "Retry retirement preview" : "Refresh preview"}</button>}
    primaryAction={preview.data ? <button type="submit" form={formId} className="tool-button primary-action danger-action" aria-describedby={`${noteId} ${warningId}`} disabled={!confirmed || save.busy || preview.isFetching || !!conflict}>{save.busy ? "Retiring…" : "Confirm retirement"}</button> : null}
    title="Retire scope" busy={save.busy || preview.isFetching} busyLabel={save.busy ? "Retiring…" : checking} onClose={onClose}>
    {/* Entering the review focuses this warning, also when a cached preview already shows the fields (ADR-075 §5.1). */}
    <div id={warningId} className="editing-notice editing-notice--destructive" tabIndex={-1} data-autofocus=""><TriangleAlert size={16} aria-hidden="true" />
      <p><strong>Retirement is permanent.</strong> These items and their estimates will be removed from your working scope. Their history and existing baselines stay available.</p></div>
    {/* The footer's status region announces the check; this line shows it. */}
    {preview.isPending ? <p className="muted">{checking}</p> : null}
    <EditorError error={preview.error} /><EditorError error={save.error} />
    {preview.data ? <form id={formId} className="retirement-review" onSubmit={event => {
      event.preventDefault();
      if (!confirmed || save.busy || preview.isFetching || conflict) return;
      save.save({ action: "scope.retire", changeSetId, rootScopeItemId: rootId, baseRevisionIds: preview.data!.baseRevisionIds, baseEstimateRevisionIds: preview.data!.baseEstimateRevisionIds, retiredReason: reason });
    }}>
      <div className="editing-table-scroll"><table className="detail-table"><thead><tr><th scope="col">{conflict ? "Originally loaded" : "Item"}</th><th scope="col">Proposed state</th><th scope="col">{conflict ? "Current saved value" : "Active estimate"}</th></tr></thead><tbody>{preview.data.items.map(item => {
        const itemRevision = revisionText(preview.data!.baseRevisionIds[item.id], preview.data!.sequence);
        const estimateRevision = revisionText(item.estimateId ? preview.data!.baseEstimateRevisionIds[item.estimateId] : undefined, preview.data!.sequence);
        return <tr key={item.id}>
          <td>{outline.get(item.id) ? `${outline.get(item.id)} ` : ""}{item.title}<small>{item.nodeType === "GROUP" ? "Group and its subtree" : "Work package"}</small>{itemRevision ? <details><summary>Technical details</summary><small>Item {itemRevision}</small></details> : null}</td>
          <td>Retired</td>
          <td>{conflict ? currentById.get(item.id)?.values.title ?? "No longer active" : item.estimateId ? <>Will retire in the same save{estimateRevision ? <details><summary>Technical details</summary><small>Estimate {estimateRevision}</small></details> : null}</> : "No active estimate"}</td></tr>;
      })}</tbody></table></div>
      <p>{countLabel(preview.data.items.length, "scope item", "scope items")} · {countLabel(Object.keys(preview.data.baseEstimateRevisionIds).length, "active estimate", "active estimates")} · checked at <SavedState sequence={preview.data.sequence} /></p>
      {conflict ? <div className="editing-conflict" role="alert"><h3>The project changed after this preview</h3><p>Nothing was retired. Click Refresh retirement preview to load the latest items and review them again.</p></div> : null}
      <EditorValidation sources={[{ error: save.error, submitted: save.submittedValues }]} draft={{ retiredReason: reason }}><Field path={["retiredReason"]} helpKey="retirementReason" label="Retirement reason" width="select-md"><select disabled={save.busy} value={reason} onChange={event => setReason(event.target.value as typeof reason)}><option value="SCOPE_REMOVED">Scope removed</option><option value="REPLACED">Replaced</option><option value="CREATED_IN_ERROR">Created in error</option></select></Field></EditorValidation>
      <label className="editing-check editing-check--destructive"><input type="checkbox" disabled={save.busy || preview.isFetching || !!conflict} checked={confirmed} onChange={event => setConfirmedPreview(event.target.checked ? previewFingerprint : null)} />I reviewed every listed item and understand that retirement cannot be undone.</label>
    </form> : null}
  </EditorModal>;
}
