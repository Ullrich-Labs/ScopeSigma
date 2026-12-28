"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { CopyCommitRequest, CopyPreview, CopyPreviewRequest, CopyResult } from "@/contracts/project-copy";
import type { ScopeWorkspace, WorkspaceProject } from "@/contracts/scope-workspace";
import type { CopyChoices, CopyMapping, NamedCopyChoice } from "@/domain/project-copy/plan";
import { storedTagName } from "@/domain/project-vocabulary";
import { indexWorkspace } from "@/domain/workspace/project-view";
import { browserActorHeaders, getWriteActorKey } from "@/features/attribution/browser-actor";
import { EditingRequestError, isUncertainSaveError } from "@/features/editing/api";
import { EditorError, EditorModal, Field } from "@/features/editing/editor-modal";
import { useEditorReport, useEditorSaveGate } from "@/features/editing/editor-session";
import { readWorkspace } from "@/features/scope/api";
import { mappingState } from "./copy-mapping-state";
import { useTemplateLibrary } from "./template-library";
import { countLabel } from "@/shared/display-text";
import type { ScopeNodeType } from "@/shared/enumerations";

type Source = { projectId: string; id: string; title: string; nodeType: ScopeNodeType };
type Attempt = { projectId: string; payload: CopyCommitRequest; actorKey: string | null; headers: Record<string, string> };
const root = "project-root";
const drop = "drop";
const mappingPageSize = 25;

async function send<T>(projectId: string, phase: "preview" | "commit", body: CopyPreviewRequest | CopyCommitRequest, headers: Record<string, string>): Promise<T> {
  const response = await fetch(`/api/projects/${projectId}/copy/${phase}`, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  const value = await response.json();
  if (!response.ok) throw new EditingRequestError(response.status, value.error ?? {
    code: "COPY_UNAVAILABLE", message: "Could not complete the copy. Try again.", retryable: true,
  });
  return value as T;
}

function MappingSection({ title, singular, rows, choices, options, onChange, unmatchedLabel = "No match · choose a target or drop it" }: {
  title: string; singular: string; rows: CopyMapping[]; choices: CopyChoices;
  options: Array<NamedCopyChoice & { label?: string }>; onChange: (choices: CopyChoices) => void; unmatchedLabel?: string;
}) {
  const [page, setPage] = useState(0);
  const ordered = useMemo(() => [...rows].sort((a, b) => Number(a.outcome === "matched") - Number(b.outcome === "matched")), [rows]);
  if (!rows.length) return null;
  const pages = Math.ceil(rows.length / mappingPageSize);
  const selectedPage = Math.min(page, pages - 1);
  return <section className="editing-section" aria-label={title}>
    <h3>{title}</h3>
    {ordered.slice(selectedPage * mappingPageSize, (selectedPage + 1) * mappingPageSize).map(row => {
      const matches = options.filter(target => storedTagName(target.name) === storedTagName(row.source.name));
      const state = mappingState(row, options, unmatchedLabel);
      const selection = choices[row.source.id] === null ? drop : choices[row.source.id] ?? "";
      return <Field key={row.source.id} label={`${singular} ${row.source.label ?? row.source.name}`} wide>
        <select value={selection} onChange={event => {
          const value = event.target.value;
          const next = { ...choices };
          if (value === "") delete next[row.source.id];
          else next[row.source.id] = value === drop ? null : value;
          onChange(next);
        }}>
          <option value="">{state}</option>
          {options.map(option => <option key={option.id} value={option.id}>{option.label ?? option.name}</option>)}
          {!matches.length ? <option value={drop}>Drop {singular.toLowerCase()}</option> : null}
        </select>
      </Field>;
    })}
    {pages > 1 ? <div className="editing-actions">
      <button type="button" className="tool-button" disabled={selectedPage === 0} onClick={() => setPage(selectedPage - 1)}>Previous</button>
      <span>Page {selectedPage + 1} of {pages}</span>
      <button type="button" className="tool-button" disabled={selectedPage + 1 === pages} onClick={() => setPage(selectedPage + 1)}>Next</button>
    </div> : null}
  </section>;
}

export function CopyProjectDialog({ source: selectedSource, destinations, canInsert = true, onClose, onCopied, registerReload }: {
  source?: Source; destinations: WorkspaceProject[]; canInsert?: boolean; onClose: () => void;
  onCopied: (result: CopyResult, projectName: string, projectCode: string) => void;
  registerReload: (reload: (() => Promise<unknown>) | null) => void;
}) {
  const libraryMode = !selectedSource;
  const library = useTemplateLibrary(libraryMode);
  const [search, setSearch] = useState("");
  const [libraryGroupId, setLibraryGroupId] = useState("");
  const groupsInLibrary = useMemo(() => (library.data ?? []).flatMap(project => project.groups.map(group => ({
    ...group, projectId: project.id, projectLabel: `${project.code} · ${project.name}`, nodeType: "GROUP" as const,
  }))), [library.data]);
  const searchText = search.trim().toLocaleLowerCase();
  const libraryMatches = groupsInLibrary.filter(group => `${group.title} ${group.projectLabel}`.toLocaleLowerCase().includes(searchText));
  const source = selectedSource ?? groupsInLibrary.find(group => group.id === libraryGroupId);
  const [targetId, setTargetId] = useState("");
  const [parentId, setParentId] = useState("");
  const [preview, setPreview] = useState<CopyPreview | null>(null);
  const [phaseChoices, setPhaseChoices] = useState<CopyChoices>({});
  const [resourceChoices, setResourceChoices] = useState<CopyChoices>({});
  const [departmentChoices, setDepartmentChoices] = useState<CopyChoices>({});
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const [changed, setChanged] = useState(false);
  const [uncertain, setUncertain] = useState<Attempt | null>(null);
  const [checked, setChecked] = useState(false);
  const gate = useEditorSaveGate();
  const availableTargets = destinations.filter(project => project.id !== source?.projectId);
  const destination = availableTargets.find(project => project.id === targetId);
  const scope = useQuery({
    queryKey: ["scope", targetId],
    queryFn: ({ signal }) => readWorkspace<ScopeWorkspace>(`/api/projects/${targetId}/scope`, signal),
    enabled: !!destination,
  });
  const { refetch } = scope;
  useEffect(() => {
    registerReload(targetId ? () => refetch({ throwOnError: true }) : null);
    return () => registerReload(null);
  }, [registerReload, refetch, targetId]);
  const groups = useMemo(() => {
    if (!scope.data) return [];
    const index = indexWorkspace(scope.data.items);
    return index.groups.map(id => ({ id, path: index.paths.get(id)! })).sort((a, b) => a.path.localeCompare(b.path));
  }, [scope.data]);

  const analyze = useMutation({ mutationFn: (input: CopyPreviewRequest) => send<CopyPreview>(targetId, "preview", input, browserActorHeaders()),
    onSuccess: result => { setPreview(result); setChanged(false); setAcknowledged([]); },
  });
  const commit = useMutation({
    mutationFn: (attempt: Attempt) => send<CopyResult>(attempt.projectId, "commit", attempt.payload, attempt.headers),
    onSuccess: result => {
      setUncertain(null);
      onCopied(result, destination?.name ?? "the target project", destination?.code ?? "the target project");
    },
    onError: (error, attempt) => {
      const outcomeUnknown = isUncertainSaveError(error) || (error instanceof EditingRequestError && error.status >= 500);
      setUncertain(outcomeUnknown ? attempt : null);
      setChecked(false);
    },
  });
  const retry = () => {
    if (uncertain && !commit.isPending && !gate.readOnly && uncertain.actorKey === getWriteActorKey()) commit.mutate(uncertain);
  };
  useEditorReport({ uncertain: !!uncertain, uncertainChecked: checked, retry, acknowledge: () => setChecked(true) });

  const clearPreview = () => {
    setPreview(null); setPhaseChoices({}); setResourceChoices({}); setDepartmentChoices({}); setAcknowledged([]); setChanged(false); analyze.reset(); commit.reset();
  };
  const updateMappings = (update: () => void) => {
    update(); setChanged(true); setAcknowledged([]); commit.reset();
  };
  const input = (): CopyPreviewRequest => ({
    sourceProjectId: source!.projectId, sourceItemId: source!.id, ...(libraryMode ? { fromTemplateLibrary: true as const } : {}), targetParentId: parentId === root ? null : parentId,
    phaseChoices, resourceChoices, departmentChoices,
  });
  const stale = commit.error instanceof EditingRequestError
    && ["COPY_PREVIEW_STALE", "COPY_WARNINGS_CHANGED"].includes(commit.error.failure.code);
  const latestTargetSequence = scope.data?.sequence;
  const targetChanged = !!preview && latestTargetSequence !== undefined && latestTargetSequence > preview.targetSequence;
  const needsPreview = changed || stale || targetChanged;
  const awaitingWarnings = !!preview?.warnings.some(warning => !acknowledged.includes(warning.id));
  const busy = analyze.isPending || commit.isPending;
  const rootAvailable = source?.nodeType === "GROUP" && !!scope.data && !scope.data.items.some(item => item.parentId === null);
  const ready = canInsert && !!source && !!destination && !!scope.data && (parentId === root ? rootAvailable : groups.some(group => group.id === parentId));
  const canPreview = ready && !busy && !uncertain && !gate.readOnly;
  const canCommit = canPreview && !!preview?.canCommit && !needsPreview && !awaitingWarnings && !analyze.error;
  const doPreview = () => {
    if (!canPreview) return;
    commit.reset();
    analyze.mutate(input());
  };
  const doCommit = () => {
    if (uncertain) { retry(); return; }
    if (!preview || !canCommit) return;
    const { sourceSequence, targetSequence, fingerprint } = preview;
    commit.mutate({ projectId: targetId, actorKey: getWriteActorKey(), headers: browserActorHeaders(),
      payload: { ...input(), requestId: crypto.randomUUID(), sourceSequence, targetSequence, fingerprint, acknowledgedWarningIds: acknowledged } });
  };

  const previewStatus = needsPreview ? "Update the preview before copying." : preview
    ? `${countLabel(preview.itemCount, "item", "items")} and ${countLabel(preview.estimateCount, "estimate", "estimates")} will be copied.`
    : ready ? "Click Preview copy to check how phases, departments and resources will match." : "";
  const resetDestination = () => { setTargetId(""); setParentId(""); clearPreview(); };

  return <EditorModal title={libraryMode ? "Template library" : "Copy to another project"}
    eyebrow={libraryMode ? "Insert group" : source?.nodeType === "GROUP" ? "Copy group" : "Copy work package"}
    onClose={onClose} dirty={!!targetId} busy={busy} busyLabel={commit.isPending ? "Copying items…" : "Preparing copy preview…"}
    secondaryActions={!libraryMode || (canInsert && availableTargets.length > 0) ? <button type="button" className={`tool-button${needsPreview || !preview ? " primary-action" : ""}`}
      aria-disabled={!canPreview} onClick={doPreview}>{preview ? "Update preview" : "Preview copy"}</button> : null}
    primaryAction={preview ? <button type="button" className={needsPreview ? "tool-button" : "tool-button primary-action"}
      aria-disabled={uncertain ? busy || gate.readOnly : !canCommit} onClick={doCommit}>{uncertain ? "Retry copy" : "Copy items"}</button> : null}>
    <fieldset className="editing-fields-reset editing-form-grid" disabled={busy || !!uncertain}>
      {libraryMode ? <>
        <Field label="Search templates" wide>
          <input type="search" data-autofocus="" value={search} onChange={event => {
            setSearch(event.target.value); setLibraryGroupId(""); resetDestination();
          }} />
        </Field>
        {library.isPending ? <p role="status">Loading template groups…</p> : null}
        {library.isError ? <div><EditorError error={library.error} />
          <button type="button" className="tool-button" onClick={() => void library.refetch()}>Retry loading templates</button>
        </div> : null}
        {library.isSuccess && !libraryMatches.length ? <p role="status">No template groups found.</p> : null}
        {libraryMatches.length ? <Field label="Template group" wide required>
          <select value={libraryGroupId} onChange={event => {
            setLibraryGroupId(event.target.value); resetDestination();
          }}>
            <option value="">Choose a group</option>
            {libraryMatches.map(group => <option key={group.id} value={group.id}>{group.title} · {group.projectLabel}</option>)}
          </select>
        </Field> : null}
      </> : <p>{source?.title}</p>}
      {source && canInsert && availableTargets.length > 0 ? <>
        <Field label="Target project" wide required><select value={targetId} onChange={event => {
          setTargetId(event.target.value); setParentId(""); clearPreview();
        }}>
          <option value="">Choose a project</option>
          {availableTargets.map(project => <option value={project.id} key={project.id}>{project.code} · {project.name}</option>)}
        </select></Field>
        <Field label="Target parent" wide required><select value={parentId} disabled={!destination || scope.isPending || scope.isError} onChange={event => {
          setParentId(event.target.value); clearPreview();
        }}>
          <option value="">{source.nodeType === "GROUP" ? "Choose a location" : "Choose a group"}</option>
          {rootAvailable ? <option value={root}>Project root</option> : null}
          {groups.map(group => <option value={group.id} key={group.id}>{group.path}</option>)}
        </select></Field>
        {destination && scope.isPending ? <p role="status">Loading target groups…</p> : null}
        {destination && scope.isError ? <div><EditorError error={scope.error} /><button type="button" className="tool-button" onClick={() => void refetch()}>Retry loading groups</button></div> : null}
        {scope.data && !groups.length && source.nodeType === "WORK_PACKAGE" ? <p>That project has no groups yet. Pick a project that has at least one group.</p> : null}
      </> : null}
      {source && !availableTargets.length ? <p>There are no other active projects you can edit.</p> : null}
      {libraryMode && source && availableTargets.length > 0 && !canInsert ? <p>Open an editable project in Edit mode to insert a group.</p> : null}
    </fieldset>

    <p role="status" className={previewStatus ? "editing-notice" : "sr-only"}>{previewStatus}</p>
    <EditorError error={analyze.error} />
    <EditorError error={commit.error} />
    {uncertain ? <p role="alert">The copy may already have gone through. Choose Retry copy to check before trying anything else.</p> : null}

    {preview ? <fieldset className="editing-fields-reset" disabled={busy || !!uncertain}>
      {preview.errors.length ? <ul className="editing-error" aria-label="Copy issues">{preview.errors.map(issue => <li key={issue.id}>{issue.message}</li>)}</ul> : null}
      <p>Actual effort, completion, status and outline codes are not copied; they start blank in the target project.</p>
      {!preview.canCommit && !preview.errors.length && !needsPreview ? <p>For each entry without a match, choose a target or drop it. Entries with more than one possible match need a target.</p> : null}
      <MappingSection title="Phase mappings" singular="Phase" rows={preview.phaseMappings} options={preview.targetPhases}
        choices={phaseChoices} onChange={choices => updateMappings(() => setPhaseChoices(choices))} />
      <MappingSection title="Resource type mappings" singular="Resource type" rows={preview.resourceMappings} options={preview.targetResourceTypes}
        choices={resourceChoices} onChange={choices => updateMappings(() => setResourceChoices(choices))} />
      <MappingSection title="Department/Expertise mappings" singular="Department/Expertise" rows={preview.departmentMappings} options={preview.targetDepartments}
        choices={departmentChoices} onChange={choices => updateMappings(() => setDepartmentChoices(choices))}
        unmatchedLabel="Name used by a retired or similar entry · choose a target or drop it" />
      {preview.additions.length ? <details><summary>{countLabel(preview.additions.length, "choice", "choices")} will be added</summary>
        <ul>{preview.additions.map((addition, index) => <li key={`${addition}-${index}`}>{addition}</li>)}</ul>
      </details> : null}
      {preview.warnings.length ? <fieldset className="editing-fields-reset" disabled={needsPreview}>
        <legend>Acknowledge the warnings</legend>
        {preview.warnings.map(warning => <label key={warning.id} className="import-warning">
          <input type="checkbox" checked={acknowledged.includes(warning.id)} onChange={event => {
            const checked = event.target.checked;
            setAcknowledged(current => checked ? [...current, warning.id] : current.filter(id => id !== warning.id));
          }} />
          <span>{warning.message}</span>
        </label>)}
      </fieldset> : null}
    </fieldset> : null}
  </EditorModal>;
}
