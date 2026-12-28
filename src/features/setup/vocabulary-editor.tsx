"use client";
import { FieldHelp } from "@/features/help/field-help-trigger";
import { useId, useState } from "react";
import type { EditingMutationResult, VocabularyKind, VocabularyState } from "@/contracts/editing";
import { EditingRequestError, loadEditing, useEditingSave } from "@/features/editing/api";
import { EditorError, EditorModal, EditorValidation, Field } from "@/features/editing/editor-modal";
import { vocabularyRenameHelp, vocabularyRetireHelp } from "@/shared/plain-language";

export interface VocabularyEntry extends VocabularyState { id: string; name: string; kind: VocabularyKind }
export function VocabularyEditor({ projectId, entry: initial, action, changeSetId, onClose, onSaved }: {
  projectId: string; entry: VocabularyEntry; action: "rename" | "retire"; changeSetId: string;
  onClose: () => void; onSaved: (result: EditingMutationResult) => void;
}) {
  const formId = useId();
  const [entry, setEntry] = useState(initial), [name, setName] = useState(initial.name), [acknowledged, setAcknowledged] = useState(false);
  const [reloading, setReloading] = useState(false), [loadError, setLoadError] = useState<Error | null>(null);
  const save = useEditingSave(projectId, onSaved), conflict = save.error instanceof EditingRequestError && save.error.status === 409;
  async function reload() {
    setReloading(true); setLoadError(null);
    try {
      const snapshot = await loadEditing(projectId);
      const row = entry.kind === "TAG" ? snapshot.tags.find(row => row.id === entry.id)
        : entry.kind === "RESOURCE_TYPE" ? snapshot.resourceTypes.find(row => row.id === entry.id)
        : entry.kind === "DEPARTMENT" ? snapshot.departments.find(row => row.id === entry.id)
        : snapshot.dimensions.flatMap(row => row.values).find(row => row.id === entry.id);
      if (!row) throw new Error("This choice is no longer available. Close this editor and refresh the project.");
      setEntry({ ...row, name: "label" in row ? row.label : row.name, kind: entry.kind });
      setAcknowledged(false); save.reset();
    } catch (error) { setLoadError(error instanceof Error ? error : new Error("Could not load the latest saved values.")); }
    finally { setReloading(false); }
  }
  const retired = entry.lifecycleState === "RETIRED";
  return <EditorModal primaryAction={<button data-editor-primary={action === "rename" ? "" : undefined} aria-keyshortcuts={action === "rename" ? "Enter" : undefined} title={action === "rename" ? "Save name (Enter)" : undefined} form={formId} className="tool-button primary-action" type="submit" disabled={save.busy || reloading || conflict || retired || (action === "rename" ? !name.trim() || name.trim() === entry.name : !acknowledged)}>{save.busy ? "Saving…" : action === "rename" ? "Save name" : "Retire choice"}</button>} title={action === "rename" ? "Rename choice" : "Retire choice"} dirty={name !== initial.name || acknowledged} busy={save.busy || reloading} busyLabel={reloading ? "Refreshing editing data…" : "Saving…"} onClose={onClose}>
    <p><strong>{entry.name}</strong>{retired ? " · Retired" : ""}</p>
    <p>{action === "rename" ? vocabularyRenameHelp : vocabularyRetireHelp}</p>
    <EditorValidation sources={[{ error: save.error, submitted: save.submittedValues }]} draft={{ name }}><form id={formId} onSubmit={event => {
      event.preventDefault(); const base = { changeSetId, kind: entry.kind, id: entry.id, baseRevisionId: entry.currentRevisionId ?? null };
      save.save(action === "rename" ? { action: "vocabulary.rename", ...base, name } : { action: "vocabulary.retire", ...base });
    }}>
      <fieldset className="editing-fields-reset" disabled={save.busy || reloading || conflict || retired}>
        {action === "rename" ? <Field label="New name" helpKey="vocabularyRename" path={["name"]}><input required maxLength={200} value={name} onChange={event => setName(event.target.value)} /></Field>
          : <div className="editing-field"><div className="field-label-row"><span>Final retirement</span><FieldHelp id="vocabularyRetire" label="Final retirement" /></div><label className="editing-check"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} />I understand this cannot be undone.</label></div>}
      </fieldset>
      <EditorError error={save.error} /><EditorError error={loadError} />
      {conflict ? <button className="tool-button" type="button" disabled={reloading} onClick={() => void reload()}>Reload current choice</button> : null}

    </form></EditorValidation>
  </EditorModal>;
}
