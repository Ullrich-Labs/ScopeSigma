"use client";
import { technicalDetails } from "@/features/shell/technical-details";
import { NumericInput, NumericValidationContext, useNumericValidation } from "./numeric-input";

import { PHASE_DEMAND_HOURS_PER_WORKING_DAY } from "@/domain/resources/demand-context";
import { formatPhaseWorkingDays } from "./phase-duration";
import {
  durationValidationError,
  endDateValidationError,
  initialDurationLink,
  onDurationEdited,
  onEndDateEdited,
  onStartDateEdited,
} from "./phase-duration-link";
import { CircleAlert } from "lucide-react";
import { PHASE_MILESTONE_LABEL_LIMIT } from "@/contracts/phase-milestone";
import { machineGroup } from "@/domain/staffing/machine-name";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { domFocusReturn } from "@/features/scope/focus-return";
import type { EditingMutationResult, EditingPhase, EditingPhaseValues, EditingSnapshot } from "@/contracts/editing";
import { optionalText, useEditingSave } from "@/features/editing/api";
import { ConflictPanel } from "@/features/editing/conflict-panel";
import { createPhaseDraftAdapter } from "@/features/editing/draft-lifecycle";
import { EditSection, EditorError, EditorModal, EditorValidation, Field } from "@/features/editing/editor-modal";
import { useEditorReport } from "@/features/editing/editor-session";
import { indexChildren, subtreeIds } from "@/features/editing/tree-traversal";
import { useDraftLifecycle } from "@/features/editing/use-draft-lifecycle";

function newPhase(snapshot: EditingSnapshot): EditingPhaseValues {
  return { parentPhaseId: null, name: "", phaseCode: null, sortOrder: Math.max(-1, ...snapshot.phases.filter(phase => phase.isCurrent).map(phase => phase.values.sortOrder)) + 1,
    startDate: null, finishDate: null, workingDurationMinutes: null, calendarName: null, notes: null,
    endsWithMilestone: false, milestoneLabel: null };
}

/**
 * The project phase list, a project-level pane activity (D-137 / ADR-075 §3.6, §4.10). Add phase and Edit open the
 * phase editor in its place; a phase save or the editor's Cancel returns here with focus on the saved or launching
 * phase (`focus`: a phase ID or "add"). While editing information refreshes (after a save) Add and Edit wait, with
 * the reason shown, and focus moves once the list is current.
 */
export function PhaseList({ snapshot, ready, focus, onCreate, onEdit, onClose }: {
  snapshot: EditingSnapshot; ready: boolean; focus?: string; onCreate: () => void; onEdit: (id: string) => void; onClose: () => void;
}) {
  const phases = useMemo(() => snapshot.phases.filter(phase => phase.isCurrent), [snapshot.phases]);
  const waitId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  // A returning phase's Edit action (or Add phase) gets focus through the shared focus-return state machine
  // (ADR-075 §4.11, `focus-return.ts`): a disabled launcher is waited for (about four seconds) while editing information
  // refreshes, a key or pointer press or a focus move cancels, and focus stays on the heading after the wait.
  const readyRef = useRef(ready);
  useEffect(() => { readyRef.current = ready; }, [ready]);
  useEffect(() => {
    const root = () => listRef.current?.closest<HTMLElement>("[data-editor-root]") ?? null;
    const add = () => root()?.querySelector<HTMLElement>('[data-phase-action="add"]') ?? null;
    if (!focus) {
      // Entering the list: its first Edit action, or Add phase when there are no phases (as the modal's first focus did).
      const frame = requestAnimationFrame(() => (root()?.querySelector<HTMLElement>('[data-phase-action]:not([data-phase-action="add"])') ?? add())?.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(frame);
    }
    return domFocusReturn({
      launchers: () => {
        const target = focus === "add" ? add() : root()?.querySelector<HTMLElement>(`[data-phase-action="${CSS.escape(focus)}"]`) ?? null;
        // A newly created phase is listed only once the refreshed editing information arrives: until then the disabled
        // Add phase stands in, so the state machine keeps waiting instead of falling back.
        return [target, target || readyRef.current ? null : add()];
      },
      row: () => null,
      fallbacks: () => [add(), root()?.querySelector<HTMLElement>("h2")],
    });
  }, [focus]);
  const waiting = ready ? undefined : waitId;
  return <EditorModal eyebrow="Project-level editing" cancelLabel="Close" footerNote="Phase saves return to this list."
    primaryAction={<button type="button" className="tool-button primary-action" data-phase-action="add" disabled={!ready} aria-describedby={waiting} onClick={onCreate}>Add phase</button>} title="Project phases" onClose={onClose}>
    <div ref={listRef} className="phase-list">
    <p>Manage the phases used for splitting estimate hours and planning staffing. Editing a phase updates current allocations and resource hours automatically. Saved baselines keep the phase details they were saved with.</p>
    {ready ? null : <p id={waitId} className="editing-notice" role="status">Refreshing editing data… Add phase and Edit will unlock in a moment.</p>}
    {phases.length ? <div className="editing-table-scroll">
      <table className="detail-table">
        <colgroup span={2} />
        <thead><tr><th scope="colgroup" colSpan={2}>Phase</th><th scope="col">Dates</th><th scope="col">Phase duration</th><th scope="col">Action</th></tr></thead>
        <tbody>{phases.map(phase => <tr key={phase.id}>
          <td className="phase-list__code">{phase.values.phaseCode ? <span className="identifier-chip">{phase.values.phaseCode}</span> : null}</td>
          <td><div>{phase.values.name}</div>{technicalDetails(<small>Phase revision {phase.revisionNumber}</small>)}</td>
          <td>{phase.values.startDate ?? "Not set"} → {phase.values.finishDate ?? "Not set"}</td>
          <td>{formatPhaseWorkingDays(phase.values.startDate, phase.values.finishDate)}</td>
          <td><button type="button" className="text-action" data-phase-action={phase.id} disabled={!ready} aria-describedby={waiting} onClick={() => onEdit(phase.id)}>Edit {phase.values.name}</button></td>
        </tr>)}</tbody>
      </table>
    </div> : <p className="muted">No phases yet. Click Add phase to create one.</p>}
    </div>
  </EditorModal>;
}

export function PhaseEditor({ snapshot: initial, phase, changeSetId, onClose, onSaved }: {
  snapshot: EditingSnapshot; phase?: EditingPhase; changeSetId: string; onClose: () => void; onSaved: (result: EditingMutationResult, phaseListFocus: string) => void;
}) {
  const formId = useId();
  const removeReasonId = useId();
  const [confirmingRemoval, setConfirmingRemoval] = useState(false);
  const [acknowledgedRemoval, setAcknowledgedRemoval] = useState(false);
  const removalNotice = useRef<HTMLDivElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const numeric = useNumericValidation();
  const createValues = useMemo(() => newPhase(initial), [initial]);
  const adapter = useMemo(() => createPhaseDraftAdapter(createValues), [createValues]);
  const lifecycle = useDraftLifecycle({ adapter, initialSnapshot: initial, initialBase: phase ?? null });
  const { snapshot, base, draft, reloading, loadError, baseValues, dirty, setDraft } = lifecycle;
  const save = useEditingSave(snapshot.project.id, (result, command) => {
    onSaved(result, command.action === "phase.retire" ? "add" : result.entityId);
  });
  const conflict = lifecycle.conflict(save.error);
  const set = <K extends keyof EditingPhaseValues>(key: K, value: EditingPhaseValues[K]) => setDraft(current => ({ ...current, [key]: value }));
  const [linkState, setLinkState] = useState(() => initialDurationLink(draft.startDate, draft.finishDate));
  const [syncedGeneration, setSyncedGeneration] = useState(lifecycle.revisionGeneration);
  if (syncedGeneration !== lifecycle.revisionGeneration) {
    setSyncedGeneration(lifecycle.revisionGeneration);
    setLinkState(current => initialDurationLink(draft.startDate, draft.finishDate, current.syncKey + 1));
  }
  const endDateError = endDateValidationError(draft.startDate, draft.finishDate);
  const derivedDuration = initialDurationLink(draft.startDate, draft.finishDate).durationText;
  const normalizedDuration = /^\d+$/.test(linkState.durationText) ? String(Number(linkState.durationText)) : linkState.durationText;
  const hasPendingDuration = normalizedDuration !== derivedDuration;
  useEditorReport({ unsavedInput: hasPendingDuration });
  const currentPhases = useMemo(() => snapshot.phases.filter(row => row.isCurrent), [snapshot.phases]);
  const children = useMemo(() => indexChildren(currentPhases, row => row.values.parentPhaseId), [currentPhases]);
  const baseId = base?.id;
  const parents = useMemo(() => {
    const descendants = subtreeIds(children, baseId);
    return currentPhases.filter(row => !descendants.has(row.id));
  }, [currentPhases, children, baseId]);
  const rebase = (reapply: boolean) => lifecycle.rebase(reapply ? "reapply" : "reload", () => {
    setConfirmingRemoval(false);
    setAcknowledgedRemoval(false);
    save.reset();
  });
  const shortName = machineGroup(draft.name).shortLabel.trim();
  const milestoneError = (draft.milestoneLabel?.trim().length ?? 0) > PHASE_MILESTONE_LABEL_LIMIT
    ? "Use 12 characters or fewer for the milestone label." : undefined;
  const invalid = numeric.invalid || Boolean(endDateError || milestoneError);
  const removalBlock = !baseId ? null
    : snapshot.items.some(item => item.estimate?.values.allocations.some(allocation => allocation.phaseId === baseId))
      ? "Move or remove the estimate hours allocated to this phase before removing it."
      : snapshot.items.some(item => item.values.resourceAssignments.some(assignment => assignment.phaseId === baseId))
        ? "Move or remove the resource requirements assigned to this phase before removing it."
        : dirty || hasPendingDuration || invalid ? "Save your changes before removing this phase." : null;
  const directChildren = baseId ? currentPhases.filter(phase => phase.values.parentPhaseId === baseId) : [];
  const removalDisabled = !!removalBlock || save.busy || reloading || conflict.hasConflict;
  const reviewRemoval = () => {
    setConfirmingRemoval(true);
    requestAnimationFrame(() => removalNotice.current?.focus());
  };
  const cancelRemoval = () => {
    setConfirmingRemoval(false);
    setAcknowledgedRemoval(false);
    requestAnimationFrame(() => removeButton.current?.focus());
  };
  return <EditorModal primaryAction={<button data-editor-primary="" aria-keyshortcuts="Enter" title={(base ? "Save phase" : "Create phase") + " (Enter)"} form={formId} type="submit" className="tool-button primary-action" disabled={invalid || save.busy || reloading || !dirty || conflict.hasConflict || confirmingRemoval}>{save.busy ? "Saving…" : base ? "Save phase" : "Create phase"}</button>} eyebrow="Project-level editing" footerNote="Saving or Cancel returns to the phase list." title={base ? "Edit phase" : "Add phase"} dirty={dirty} busy={save.busy || reloading} busyLabel={reloading ? "Refreshing editing data…" : "Saving…"} onClose={onClose}>
    <p className="editing-context">{base ? base.values.name : "Create a project phase"}</p>
    {base && <details><summary>Technical details</summary><p className="detail-note">Phase revision {base.revisionNumber}</p></details>}
    <NumericValidationContext.Provider value={numeric.report}><EditorValidation sources={[{ error: save.error, submitted: save.submittedValues }]} draft={draft}><form id={formId} onSubmit={event => { event.preventDefault(); if (invalid || confirmingRemoval) return; save.save(base ? { action: "phase.revise", changeSetId, phaseId: base.id, baseRevisionId: base.revisionId, patch: lifecycle.patch() } : { action: "phase.create", changeSetId, values: draft }); }}>
      <fieldset className="editing-fields-reset" disabled={save.busy || reloading || !!conflict.values || confirmingRemoval}>
        <EditSection title="Phase details"><div className="editing-form-grid">
          <Field path={["name"]} label="Phase name" wide><input required maxLength={300} value={draft.name} onChange={event => set("name", event.target.value)} /></Field>
          <Field path={["phaseCode"]} helpKey="phaseCode" label="Phase code"><input value={draft.phaseCode ?? ""} onChange={event => set("phaseCode", optionalText(event.target.value))} /></Field>
          <Field path={["parentPhaseId"]} helpKey="parentPhase" label="Parent phase"><select value={draft.parentPhaseId ?? ""} onChange={event => set("parentPhaseId", event.target.value || null)}><option value="">No parent phase</option>{parents.map(row => <option key={row.id} value={row.id}>{row.values.name}</option>)}</select></Field>
          <Field path={["sortOrder"]} helpKey="phasePosition" label="Phase position"><NumericInput key={base?.revisionId ?? "new"} integer maxIntegerDigits={16} required value={draft.sortOrder} onValueChange={text => set("sortOrder", Number(text))} /></Field>
          <Field path={["startDate"]} label="Start date"><input type="date" value={draft.startDate ?? ""} onChange={event => {
            const next = onStartDateEdited(linkState, draft.finishDate, optionalText(event.target.value));
            setLinkState(next.state);
            setDraft(current => ({ ...current, startDate: next.startDate, finishDate: next.finishDate }));
          }} /></Field>
          <Field path={["finishDate"]} label="End date" error={endDateError}><input type="date" min={draft.startDate ?? undefined} value={draft.finishDate ?? ""} onChange={event => {
            const next = onEndDateEdited(linkState, draft.startDate, optionalText(event.target.value));
            setLinkState(next.state);
            setDraft(current => ({ ...current, finishDate: next.finishDate }));
          }} /></Field>
          <Field helpKey="phaseDuration" label="Phase duration (days)" help="Mon–Fri working days, counting both start and end dates. Public holidays are not taken off. Only the dates are saved."><NumericInput key={`${base?.revisionId ?? "new"}-${syncedGeneration}-${linkState.syncKey}`} integer maxIntegerDigits={6} value={linkState.durationText} validate={text => durationValidationError(text, linkState.lastEdited, draft.startDate)} onValueChange={text => {
            const next = onDurationEdited(linkState, draft.startDate, draft.finishDate, text);
            setLinkState(next.state);
            setDraft(current => ({ ...current, finishDate: next.finishDate }));
          }} /></Field>
          <label className="editing-check"><input type="checkbox" checked={draft.endsWithMilestone}
            onChange={event => set("endsWithMilestone", event.target.checked)} />Ends with milestone</label>
          <Field path={["milestoneLabel"]} label="Milestone label" error={milestoneError}
            help="Optional. The milestone uses the phase’s end date and defaults to its short name.">
            <input value={draft.milestoneLabel ?? ""} placeholder={shortName || undefined}
              onChange={event => set("milestoneLabel", optionalText(event.target.value))} />
          </Field>
          <Field path={["calendarName"]} helpKey="calendarName" label="Calendar name"><input value={draft.calendarName ?? ""} onChange={event => set("calendarName", optionalText(event.target.value))} /></Field>
          <Field path={["notes"]} label="Phase notes" wide><textarea rows={3} value={draft.notes ?? ""} onChange={event => set("notes", optionalText(event.target.value))} /></Field>
        </div></EditSection>
      </fieldset>
      <p className="editing-notice">Current allocations and staffing automatically use these updated phase details. Only the dates are saved. Changing dates updates resource demand hours (Mon–Fri working days × {PHASE_DEMAND_HOURS_PER_WORKING_DAY} h/day × FTE) but not estimate or allocation hours, and saves no items. Use a Change Set with a clear reason. Saved baselines stay as they were.</p>
      {base && <EditSection title="Remove phase">
        {removalBlock && <p id={removeReasonId} role="alert" className="editing-notice">{removalBlock}</p>}
        {confirmingRemoval ? <>
          <div ref={removalNotice} tabIndex={-1} className="editing-notice editing-notice--destructive">
            <CircleAlert size={16} aria-hidden="true" />
            <p><strong>Removing this phase is permanent.</strong> Saved baselines and history keep it.
              {directChildren.length > 0 && " Any sub-phases directly under it will move up one level."}</p>
          </div>
          <label className="editing-check editing-check--destructive">
            <input type="checkbox" checked={acknowledgedRemoval} disabled={removalDisabled}
              onChange={event => setAcknowledgedRemoval(event.target.checked)} />I understand that this phase removal cannot be undone.
          </label>
          <button type="button" className="tool-button" disabled={save.busy} onClick={cancelRemoval}>Cancel removal</button>{" "}
          <button type="button" className="tool-button danger-action" disabled={removalDisabled || !acknowledgedRemoval}
            onClick={() => save.save({ action: "phase.retire", changeSetId, phaseId: base.id, baseRevisionId: base.revisionId,
              childBaseRevisionIds: Object.fromEntries(directChildren.map(child => [child.id, child.revisionId])) })}>
            Confirm removal
          </button>
        </> : <button ref={removeButton} type="button" className="tool-button danger-action" disabled={removalDisabled}
          aria-describedby={removalBlock ? removeReasonId : undefined} onClick={reviewRemoval}>Remove phase</button>}
      </EditSection>}
      <EditorError error={save.error} /><EditorError error={loadError} />
      {base ? <ConflictPanel error={save.error} original={baseValues} proposed={draft} current={conflict.values} onReload={() => void rebase(false)} onReapply={() => void rebase(true)} busy={reloading} /> : null}

    </form></EditorValidation></NumericValidationContext.Provider>
  </EditorModal>;
}
