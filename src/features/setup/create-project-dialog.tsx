"use client";
import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { browserActorHeaders } from "@/features/attribution/browser-actor";
import { EditingRequestError } from "@/features/editing/api";
import { useTemplateLibrary } from "@/features/projects/template-library";
import { EditorError, EditorModal, EditorValidation, Field } from "@/features/editing/editor-modal";

export function CreateProjectDialog({ fromTemplate = false, onClose, onCreated }: { fromTemplate?: boolean; onClose: () => void; onCreated: (projectId: string) => Promise<void> }) {
  const formId = useId();
  const [requestId] = useState(() => crypto.randomUUID());
  const templates = useTemplateLibrary(fromTemplate);
  const [draft, setDraft] = useState({ code: "", name: "", templateProjectId: "" });
  const templateReady = !fromTemplate || (templates.isSuccess && templates.data.some(project => project.id === draft.templateProjectId));
  const save = useMutation({ mutationFn: async (values: typeof draft) => {
    const response = await fetch("/api/projects", { method: "POST", headers: { "Content-Type": "application/json", ...browserActorHeaders() }, body: JSON.stringify({ requestId, code: values.code, name: values.name, ...(fromTemplate ? { templateProjectId: values.templateProjectId } : {}) }) });
    const result = await response.json();
    if (!response.ok) throw new EditingRequestError(response.status, result.error);
    await onCreated(result.projectId);
  } });
  return <EditorModal primaryAction={<button data-editor-primary="" aria-keyshortcuts="Enter" title="Create project (Enter)" form={formId} type="submit" className="tool-button primary-action" disabled={save.isPending || !templateReady}>{save.isPending ? "Creating…" : "Create project"}</button>} title={fromTemplate ? "New project from template" : "Create project"} eyebrow="New project" dirty={!!(draft.code || draft.name || draft.templateProjectId)} busy={save.isPending} busyLabel="Creating…" onClose={onClose}>
    <p>Project code and name cannot be changed later. Check the spelling before creating the project.</p>
    {!fromTemplate && <p>The first group uses the project name as its starting title. You can edit the group title separately.</p>}
    <EditorValidation sources={[{ error: save.error, submitted: save.variables }]} draft={draft}>
      <form id={formId} onSubmit={event => { event.preventDefault(); if (templateReady && !save.isPending) save.mutate(draft); }}>
        <fieldset className="editing-fields-reset editing-form-grid" disabled={save.isPending}>
          {fromTemplate ? <>
            {templates.isPending ? <p role="status">Loading templates…</p> : null}
            {templates.isError ? <div><EditorError error={templates.error} />
              <button type="button" className="tool-button" onClick={() => void templates.refetch()}>Retry loading templates</button>
            </div> : null}
            {templates.isSuccess && !templates.data.length ? <p>No visible template projects are available.</p> : null}
            <Field label="Template project" wide required>
              <select data-autofocus="" value={draft.templateProjectId} onChange={event => setDraft({ ...draft, templateProjectId: event.target.value })}>
                <option value="">Choose a template</option>
                {templates.data?.map(project => <option key={project.id} value={project.id}>{project.code} · {project.name}</option>)}
              </select>
            </Field>
          </> : null}
          <Field helpKey="projectCode" label="Project code" path={["code"]}><input autoFocus={!fromTemplate} required maxLength={100} value={draft.code} onChange={event => setDraft({ ...draft, code: event.target.value })} /></Field>
          <Field label="Project name" path={["name"]}><input required maxLength={300} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></Field>
        </fieldset>
        <EditorError error={save.error} />

      </form>
    </EditorValidation>
  </EditorModal>;
}
