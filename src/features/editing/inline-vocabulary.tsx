import { Plus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { EditingMutationResult, ProjectSetupValues } from "@/contracts/editing";
import { useEditingSave } from "./api";
import { EditorError, EditorValidation, Field } from "./editor-modal";
import { useEditorReport } from "./editor-session";

type ChoiceKind = "tag" | "resourceType" | "department";
type ChoiceDraft = { kind: ChoiceKind; name: string; resourceKey: string };
const labels = { tag: "tag", resourceType: "resource type", department: "department" };
const tagCategory = "FEATURE"; // Same default as Project Setup.

export type CreatedChoice = { id: string; name: string; sequence: number } & (
  { kind: "tag"; category: string } | { kind: "resourceType"; key: string } | { kind: "department" }
);

function setupValues(entry: ChoiceDraft): ProjectSetupValues {
  return {
    tags: entry.kind === "tag" ? [{ category: tagCategory, name: entry.name }] : [],
    dimensions: [], dimensionValues: [], departments: entry.kind === "department" ? [{ name: entry.name }] : [],
    resourceTypes: entry.kind === "resourceType" ? [{ key: entry.resourceKey, name: entry.name }] : [],
  };
}

export function useInlineVocabulary(projectId: string, changeSetId: string, onCreated: (choice: CreatedChoice, result: EditingMutationResult) => void) {
  const [entry, setEntry] = useState<ChoiceDraft | null>(null);
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  const applied = useRef(new Set<string>());
  const save = useEditingSave(projectId, (result, command) => {
    if (command.action !== "projectSetup.add" || applied.current.has(result.entityId)) return;
    applied.current.add(result.entityId);
    const identity = { id: result.entityId, sequence: result.committedSequence };
    const [tag] = command.values.tags;
    const [type] = command.values.resourceTypes;
    if (tag) onCreated({ ...identity, ...tag, name: tag.name.trim(), kind: "tag" }, result);
    if (type) onCreated({ ...identity, ...type, name: type.name.trim(), kind: "resourceType" }, result);
    const [department] = command.values.departments;
    if (department) onCreated({ ...identity, name: department.name.trim(), kind: "department" }, result);
    setOpener(null);
    setEntry(null);
  });
  useEditorReport({ dirty: !!opener && !!entry?.name });
  const launch = (kind: ChoiceKind, button: HTMLButtonElement) => {
    // An uncertain write can be retried with its original payload.
    if (save.uncertain && entry?.kind !== kind) return;
    if (!save.uncertain) {
      save.reset();
      setEntry({ kind, name: "", resourceKey: kind === "resourceType" ? crypto.randomUUID() : "" });
    }
    setOpener(button);
  };
  const close = () => {
    if (!save.busy) setOpener(null);
  };
  const setName = (name: string) => {
    if (!entry || save.uncertain) return;
    if (save.error) save.reset();
    setEntry({ ...entry, name });
  };
  const submit = () => {
    if (!entry?.name.trim() || save.busy) return;
    save.save({ action: "projectSetup.add", changeSetId, values: setupValues(entry), returnCreatedChoice: true });
  };
  return { entry, opener, open: !!opener, busy: save.busy, error: save.error, uncertain: save.uncertain,
    submittedValues: save.submittedValues, launch, close, setName, submit };
}

type InlineVocabulary = ReturnType<typeof useInlineVocabulary>;

export function InlineVocabularyActions({ kind, creation, onOpenSetup, disabled, setupReady }: {
  disabled: boolean; setupReady: boolean; kind: ChoiceKind; creation: InlineVocabulary; onOpenSetup: () => void;
}) {
  return <>
    <button type="button" className="tool-button" aria-haspopup="dialog"
      disabled={disabled || (creation.uncertain && creation.entry?.kind !== kind)} onClick={event => creation.launch(kind, event.currentTarget)}>
      <Plus size={14} aria-hidden="true" />New {labels[kind]}…
    </button>
    <button type="button" className="text-action" disabled={!setupReady} onClick={onOpenSetup}>Open Project Setup</button>
  </>;
}

export function InlineVocabularyDialog({ creation }: { creation: InlineVocabulary }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const formId = useId();
  const titleId = useId();
  const { opener } = creation;
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    element?.querySelector("input")?.focus();
    return () => {
      element?.close();
      // When React removes the dialog, the browser can lose its stored return focus.
      requestAnimationFrame(() => {
        if (!element?.open && opener?.isConnected && !opener.disabled) opener.focus({ preventScroll: true });
      });
    };
  }, [opener]);
  const { entry, busy, uncertain, error, close, setName, submit, submittedValues } = creation;
  if (!entry) return null;
  const label = labels[entry.kind];
  const list = entry.kind === "tag" ? "tags" : entry.kind === "department" ? "departments" : "resourceTypes";
  return <dialog ref={dialog} className="editing-dialog" data-size="standard" aria-labelledby={titleId}
    onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header className="editing-dialog-header">
      <div><span className="editing-eyebrow">Project choices</span><h2 id={titleId}>New {label}</h2></div>
      <button type="button" className="icon-button" aria-label="Close" disabled={busy} onClick={close}><X size={16} aria-hidden="true" /></button>
    </header>
    <div className="editing-dialog-body">
      <EditorValidation sources={[{ error, submitted: submittedValues }]} draft={setupValues(entry)}>
        <form id={formId} onSubmit={event => { event.preventDefault(); submit(); }}>
          <Field label="Name" path={[list, 0, "name"]} help={entry.kind === "tag" ? "The tag will be created in the FEATURE category." : undefined}>
            <input required maxLength={200} readOnly={busy || uncertain} value={entry.name} onChange={event => setName(event.target.value)} />
          </Field>
          {uncertain ? <p className="editing-notice" role="alert">It is not clear whether the {label} was created. Try again to check.</p> : <EditorError error={error} />}
        </form>
      </EditorValidation>
    </div>
    <footer className="editing-dialog-footer">
      <span className="editing-footer-note">This saves the {label} to the project immediately.</span>
      <div className="editing-footer-actions">
        <button type="button" className="tool-button" disabled={busy} onClick={close}>Cancel</button>
        <button type="submit" form={formId} className="tool-button primary-action" disabled={busy || !entry.name.trim()}>
          {busy ? "Saving…" : uncertain ? "Retry save" : `Create ${label}`}
        </button>
      </div>
    </footer>
  </dialog>;
}
