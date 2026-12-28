"use client";
import { Plus } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { EditingMutationResult, EditingSnapshot } from "@/contracts/editing";
import { ChangeSetEditor } from "@/features/editing/change-set-editor";
import { EditSection, EditorModal } from "@/features/editing/editor-modal";
import { useEditorSaveGate } from "@/features/editing/editor-session";
import { changeSetExplanation } from "@/features/help/field-help";
import { FieldHelp } from "@/features/help/field-help-trigger";
import { reasonLabel } from "@/shared/plain-language";

/** The short name of a Change Set: its code, otherwise its reason. */
export function changeSetName(change: EditingSnapshot["changeSets"][number]) {
  return change.code ?? reasonLabel(change.reasonCode);
}

/**
 * The Change Set chooser, a details-pane activity (D-137 / ADR-075 §3.5): choose one of the project's Change Sets
 * that accept manual edits, or create a new one with a reason. It opens from the amber bar's **Choose reason** or **Change**, or first
 * when an edit action starts without a chosen Change Set (`resume` names that action). Choosing never saves; the
 * choice applies to this and later editor sessions. Creating saves the new Change Set and selects it.
 *
 * New Change Set's Cancel returns to the chooser. Abandoning a creation is different (R2 review 2): leaving a
 * read-only New Change Set (Edit ended by a profile change while the creation was pending or unresolved) ends the
 * chooser session, and a creation whose New Change Set was closed in any way only reports and refreshes when it
 * finishes later (`onAbandoned`): it never becomes the working Change Set or resumes the action.
 */
export function ChangeSetChooser({ snapshot, chosenId, resume, waiting = false, lost = false, onChoose, onCreated, onAbandoned, onCancel }: {
  snapshot: EditingSnapshot;
  /** The current working Change Set, preselected. */
  chosenId: string;
  /** The edit action that opened the chooser and resumes after the choice, for example "Edit item". */
  resume?: string;
  /** A Change Set was chosen or created for `resume`; the editor opens once editing information is current. */
  waiting?: boolean;
  /** The chosen or created Change Set is no longer offered for manual edits; the chooser says so. */
  lost?: boolean;
  onChoose: (id: string) => void;
  onCreated: (result: EditingMutationResult) => void;
  /** A creation finished after its New Change Set was closed: report and refresh only. */
  onAbandoned: (result: EditingMutationResult) => void;
  onCancel: () => void;
}) {
  const gate = useEditorSaveGate();
  const formId = useId(), noteId = useId(), reasonRequiredId = useId();
  const [selection, setSelection] = useState(chosenId);
  // A sole option is a suggestion in the settled chooser. After a loss, the
  // user explicitly chooses again before confirming.
  const onlyOption = !waiting && !lost && snapshot.changeSets.length === 1 ? snapshot.changeSets[0]?.id : undefined;
  const selected = snapshot.changeSets.find(change => change.id === selection)?.id ?? onlyOption;
  const reasonRequired = !selected && !waiting;
  const nextAction = resume ? `Then: ${resume}.` : undefined;
  const [creating, setCreating] = useState(0);
  // Back from New Change Set (Cancel), focus returns to New Change Set rather than the first radio.
  const [backFromNew, setBackFromNew] = useState(false);
  // The open New Change Set: `creating` holds its attempt number (0 when none) and `attempt` the live one. A completion
  // is the chooser's only while its New Change Set is still open; the ref survives unmounting, so a late completion
  // after the session ended also sees that it was abandoned.
  const attempt = useRef(0);
  if (creating) {
    const mine = creating;
    return <ChangeSetEditor key={mine} snapshot={snapshot} resume={resume}
      onClose={() => {
        attempt.current = 0;
        // Read-only, the only ways out are Leave without checking and Discard changes: abandon the session itself.
        if (gate.readOnly) { onCancel(); return; }
        setCreating(0); setBackFromNew(true);
      }}
      onCreated={result => {
        if (attempt.current !== mine) { onAbandoned(result); return; }
        attempt.current = 0;
        setCreating(0); setSelection(result.entityId); onCreated(result);
      }} />;
  }
  return <EditorModal eyebrow="Editing" title="Choose a Change Set" navigationForm="text" busy={false}
    footerNote={reasonRequired
      ? <><span id={reasonRequiredId}>{snapshot.changeSets.length ? "Choose a Change Set first" : "Choose New Change Set first"}</span>{nextAction ? ` · ${nextAction}` : null}</>
      : nextAction ?? "Choosing a Change Set saves nothing. You save in each editor."}
    primaryAction={<button form={formId} type="submit" className="tool-button primary-action" disabled={!selected || waiting}
      aria-describedby={reasonRequired ? reasonRequiredId : undefined}>{waiting ? "Opening…" : resume ? "Use and continue" : "Use Change Set"}</button>}
    onClose={onCancel}>
    <form id={formId} onSubmit={event => {
      event.preventDefault();
      if (!selected || waiting) return;
      setSelection(selected);
      onChoose(selected);
    }}>
      <EditSection title="Which reason do these edits belong to?" note={changeSetExplanation} noteId={noteId}>
        {lost && !waiting ? <p className="editing-notice change-set-waiting" role="alert">The chosen Change Set can no longer be used for manual edits. Nothing was assigned. Choose another Change Set or create one.</p> : null}
        {waiting ? <p className="editing-notice change-set-waiting" role="status">Refreshing editing data… {resume ? `${resume} opens when it is up to date.` : null}</p> : null}
        {snapshot.changeSets.length ? <fieldset className="change-set-options" aria-describedby={noteId}>
          <legend><span>Change Sets open for manual edits</span><FieldHelp id="changeSetCode" label="Change Set" /></legend>
          {snapshot.changeSets.map(change => <label key={change.id} className="change-set-option">
            {/* Named by its code; the reason and the internal reason describe it. */}
            <input type="radio" name={`${formId}-change-set`} value={change.id} checked={selected === change.id} disabled={waiting}
              aria-labelledby={`${formId}-${change.id}-name`} aria-describedby={`${formId}-${change.id}-reason ${formId}-${change.id}-internal`}
              data-autofocus={!backFromNew && (selected === change.id || (!selected && change === snapshot.changeSets[0])) ? "" : undefined}
              onChange={() => setSelection(change.id)} />
            <span className="change-set-option__text"><strong id={`${formId}-${change.id}-name`}>{changeSetName(change)}</strong>
              <span className="change-set-option__reason" id={`${formId}-${change.id}-reason`}>{reasonLabel(change.reasonCode)}</span>
              <span className="change-set-option__internal" id={`${formId}-${change.id}-internal`}>{change.internalReason}</span></span>
          </label>)}
        </fieldset> : <p className="muted">This project has no Change Set for manual edits yet. Choose New Change Set to create one with a reason.</p>}
        <div className="editing-actions change-set-actions">
          <button type="button" className="tool-button" disabled={waiting} data-autofocus={backFromNew || !snapshot.changeSets.length ? "" : undefined}
            onClick={() => { const next = Date.now(); attempt.current = next; setCreating(next); }}><Plus size={14} aria-hidden="true" />New Change Set</button>
        </div>
      </EditSection>
    </form>
  </EditorModal>;
}
