"use client";
import { contractTypes, contractTypeLabels, type ContractType } from "@/shared/enumerations";
import { useEditorRowKeys } from "./editor-row-keys";
import { NumericInput, NumericValidationContext, useNumericValidation } from "./numeric-input";
import { completionFormatMessage } from "@/contracts/completion-percent";
import { phaseOptionLabels } from "@/features/editing/phase-labels";
import { vocabularyChoiceLabel } from "@/shared/plain-language";

import { FieldHelp } from "@/features/help/field-help-trigger";
import { DepartmentField, type DepartmentChoice } from "@/features/editing/department-field";
import { useId, useMemo, useState } from "react";
import type { EditingMutationResult, EditingResourceAssignment, EditingScopeItem, EditingScopeValues, EditingSnapshot } from "@/contracts/editing";
import { optionalText, useEditingSave } from "@/features/editing/api";
import { ConflictPanel } from "@/features/editing/conflict-panel";
import { createScopeDraftAdapter } from "@/features/editing/draft-lifecycle";
import { EditSection, EditorError, EditorModal, EditorValidation, Field, RequiredMarker, ValidationGroup, focusAfterRowRemoval } from "@/features/editing/editor-modal";
import { indexChildren, subtreeIds } from "@/features/editing/tree-traversal";
import { preserveStoredTitle } from "@/features/editing/title-drafts";
import { useDraftLifecycle } from "@/features/editing/use-draft-lifecycle";
import { useEditorHost } from "./editor-session";
import { InlineVocabularyActions, InlineVocabularyDialog, useInlineVocabulary, type CreatedChoice } from "./inline-vocabulary";

/** A new work package starts with the Department/Expertise of the last sibling work package, if any. */
function siblingDepartment(snapshot: EditingSnapshot, parent: string | null): string | null {
  const active = new Set(snapshot.departments.filter(row => row.lifecycleState !== "RETIRED").map(row => row.id));
  const siblings = snapshot.items.filter(item => item.values.parentScopeItemId === parent && item.values.nodeType === "WORK_PACKAGE" && item.values.departmentId && active.has(item.values.departmentId));
  return siblings.sort((a, b) => b.values.sortOrder - a.values.sortOrder)[0]?.values.departmentId ?? null;
}

/** D-222 / ADR-118: the billing package an item would inherit from its nearest assigned ancestor group. */
function inheritedBillingPackage(snapshot: EditingSnapshot, parent: string | null): string | null {
  const byId = new Map(snapshot.items.map(item => [item.id, item]));
  const seen = new Set<string>();
  for (let current = parent ? byId.get(parent) : undefined; current && !seen.has(current.id); current = current.values.parentScopeItemId ? byId.get(current.values.parentScopeItemId) : undefined) {
    seen.add(current.id);
    if (current.values.billingPackageId) return current.values.billingPackageId;
  }
  return null;
}

function initialValues(snapshot: EditingSnapshot, nodeType: EditingScopeValues["nodeType"], parentId?: string): EditingScopeValues {
  const selected = snapshot.items.find(item => item.id === parentId);
  const parent = selected?.values.nodeType === "GROUP" ? selected.id : selected?.values.parentScopeItemId ?? snapshot.items.find(item => item.values.parentScopeItemId === null)?.id ?? null;
  return { nodeType, parentScopeItemId: parent, title: "", outlineCode: null, description: null, actualEffortHours: null, completionPercent: null, contractType: null, departmentId: nodeType === "WORK_PACKAGE" ? siblingDepartment(snapshot, parent) : null, billingPackageId: null, statusCode: null,
    sortOrder: Math.max(-1, ...snapshot.items.filter(item => item.values.parentScopeItemId === parent).map(item => item.values.sortOrder)) + 1,
    tagIds: [], dimensionValueIds: [], resourceAssignments: [] };
}

function ResourcePercentageField({ units, index, noteId, onChange }: {
  units: string | null; index: number; noteId: string; onChange: (value: string) => void;
}) {
  return <Field required={units !== null} path={["resourceAssignments", index, "assignmentUnits"]} hideLabel helpKey="assignmentPercent" label={`Assignment ${index + 1} · %`}
    help="Enter a percentage above 0 (up to 2 decimal places) for the chosen phase. Blank and 0 are not allowed.">
    <NumericInput aria-describedby={noteId} percentage positive maxIntegerDigits={7} maxDecimals={2}
      required={units !== null} disabled={units === null} value={units ?? ""} onValueChange={onChange} placeholder="20" />
  </Field>;
}

export function ScopeEditor({ snapshot: initial, item, nodeType = "WORK_PACKAGE", parentId, changeSetId, onClose, onSaved, vocabulary }: {
  snapshot: EditingSnapshot; item?: EditingScopeItem; nodeType?: EditingScopeValues["nodeType"]; parentId?: string;
  changeSetId: string; onClose: () => void; onSaved: (result: EditingMutationResult) => void;
  vocabulary?: { setupReady: boolean; onOpenSetup: () => void; onSaved: (result: EditingMutationResult) => void };
}) {
  const staffingNoteId = useId(), qualitativeHelpId = useId();
  const formId = useId();
  const numeric = useNumericValidation();
  const createValues = useMemo(() => initialValues(initial, nodeType, parentId), [initial, nodeType, parentId]);
  const adapter = useMemo(() => createScopeDraftAdapter(createValues), [createValues]);
  const lifecycle = useDraftLifecycle({ adapter, initialSnapshot: initial, initialBase: item ?? null });
  const { snapshot, base, draft, reloading, loadError, baseValues, dirty, setDraft } = lifecycle;
  const rowKeys = useEditorRowKeys(draft.resourceAssignments.length);
  const save = useEditingSave(snapshot.project.id, onSaved);
  const conflict = lifecycle.conflict(save.error);
  const session = useEditorHost().state;
  const canCreateChoice = draft.nodeType === "WORK_PACKAGE" && !!vocabulary && !session?.readOnly && !session?.blocker;
  const [createdChoices, setCreatedChoices] = useState<CreatedChoice[]>([]);
  const appendResource = (resourceTypeId: string) => {
    rowKeys.append();
    setDraft(current => ({ ...current, resourceAssignments: [...current.resourceAssignments,
      { resourceTypeId, phaseId: null, phaseRevisionId: null, assignmentUnits: null, sortOrder: current.resourceAssignments.length }] }));
  };
  const inline = useInlineVocabulary(snapshot.project.id, changeSetId, (choice, result) => {
    setCreatedChoices(current => [...current, choice]);
    if (choice.kind === "tag") setDraft(current => ({ ...current, tagIds: [...current.tagIds, choice.id] }));
    else if (choice.kind === "department") setDraft(current => ({ ...current, departmentId: choice.id }));
    else appendResource(choice.id);
    vocabulary?.onSaved(result);
  });
  // Use current vocabulary without adopting a newer scope revision or replacing the draft.
  // The receipt bridges the time until the refreshed query includes the new choice.
  const vocabularySnapshot = initial.sequence >= snapshot.sequence ? initial : snapshot;
  const awaitingRefresh = createdChoices.filter(choice => choice.sequence > vocabularySnapshot.sequence);
  const tags = [
    ...vocabularySnapshot.tags.filter(tag => tag.lifecycleState !== "RETIRED" || base?.values.tagIds.includes(tag.id) || draft.tagIds.includes(tag.id)),
    ...awaitingRefresh.filter(choice => choice.kind === "tag")
      .filter(choice => !vocabularySnapshot.tags.some(tag => tag.id === choice.id))
      .map(choice => ({ ...choice, lifecycleState: "ACTIVE" as const })),
  ];
  const resourceTypes = [
    ...vocabularySnapshot.resourceTypes.filter(type => type.lifecycleState !== "RETIRED" ||
      base?.values.resourceAssignments.some(row => row.resourceTypeId === type.id) ||
      draft.resourceAssignments.some(row => row.resourceTypeId === type.id)),
    ...awaitingRefresh.filter(choice => choice.kind === "resourceType")
      .filter(choice => !vocabularySnapshot.resourceTypes.some(type => type.id === choice.id))
      .map(choice => ({ ...choice, lifecycleState: "ACTIVE" as const })),
  ];
  const defaultResource = resourceTypes.find(type => type.lifecycleState !== "RETIRED");
  // D-208: retired entries stay listed only while this item still uses them.
  const departments: DepartmentChoice[] = [
    ...vocabularySnapshot.departments.filter(row => row.lifecycleState !== "RETIRED" || row.id === base?.values.departmentId),
    ...awaitingRefresh.flatMap(choice => choice.kind === "department" && !vocabularySnapshot.departments.some(row => row.id === choice.id)
      ? [{ id: choice.id, name: choice.name, lifecycleState: "ACTIVE" as const }] : []),
  ];
  const busy = save.busy || inline.busy || reloading;
  const itemSaveBlocked = numeric.invalid || busy || inline.open || inline.uncertain || !dirty || conflict.hasConflict;
  const set = <K extends keyof EditingScopeValues>(key: K, value: EditingScopeValues[K]) => setDraft(current => ({ ...current, [key]: value }));
  const children = useMemo(() => indexChildren(snapshot.items, row => row.values.parentScopeItemId), [snapshot.items]);
  const baseId = base?.id;
  const parents = useMemo(() => {
    const descendants = subtreeIds(children, baseId);
    return snapshot.items.filter(row => row.values.nodeType === "GROUP" && !descendants.has(row.id));
  }, [snapshot.items, children, baseId]);
  const statuses = useMemo(() => [...new Set(snapshot.items.flatMap(row => row.values.statusCode ? [row.values.statusCode] : []))], [snapshot.items]);
  const longStoredTitle = (base?.values.title.length ?? 0) > 500;
  const multilineTitle = longStoredTitle || /[\r\n]/.test(base?.values.title ?? "");
  const titleError = draft.title !== base?.values.title && draft.title.trim().length > 500
    ? "Use 500 characters or fewer when changing the title." : null;
  const rebase = (reapply: boolean) => lifecycle.rebase(reapply ? "reapply" : "reload", ({ nextDraft }) => {
    rowKeys.reset(nextDraft.resourceAssignments.length);
    save.reset();
  });
  const resource = (index: number, patch: Partial<EditingResourceAssignment>) => set("resourceAssignments", draft.resourceAssignments.map((row, i) => i === index ? { ...row, ...patch } : row));
  // D-208: a new work package takes its siblings' department until one is chosen by hand.
  const moveTo = (parent: string | null) => setDraft(current => {
    const defaulted = !base && current.nodeType === "WORK_PACKAGE"
      && (current.departmentId === null || current.departmentId === siblingDepartment(snapshot, current.parentScopeItemId));
    return { ...current, parentScopeItemId: parent, ...(defaulted ? { departmentId: siblingDepartment(snapshot, parent) ?? current.departmentId } : {}) };
  });
  const phaseLabels = phaseOptionLabels(snapshot.phases);
  // D-222: retired billing packages stay listed only while this item still uses them.
  const billingPackages = snapshot.billingPackages ?? [];
  const billingChoices = billingPackages.filter(row => row.lifecycleState !== "RETIRED" || row.id === base?.values.billingPackageId);
  const inheritedEntry = billingPackages.find(row => row.id === inheritedBillingPackage(snapshot, draft.parentScopeItemId));
  const billingHelp = draft.nodeType === "GROUP"
    ? "Everything below this group follows this billing package unless a sub-group or work package has its own."
    : "Leave it on the inherited value unless this work package is billed separately.";
  const departmentNames = new Map([...vocabularySnapshot.departments, ...departments].map(row => [row.id, row.name]));
  const departmentNamed = <T extends { departmentId: string | null }>(values: T) => ({ ...values, departmentId: values.departmentId ? departmentNames.get(values.departmentId) ?? values.departmentId : null });
  return <><EditorModal primaryAction={<button data-editor-primary="" aria-keyshortcuts="Enter" title={(base ? "Save item" : "Create item") + " (Enter)"} form={formId} type="submit" className="tool-button primary-action" disabled={itemSaveBlocked}>{save.busy ? "Saving…" : base ? "Save item" : "Create item"}</button>} footerNote={<span className="detail-note">Estimate inputs and allocations are saved separately.</span>} title={base ? "Edit item" : nodeType === "GROUP" ? "Add group" : "Add work package"} dirty={dirty} busy={busy} busyLabel={reloading ? "Refreshing editing data…" : "Saving…"} onClose={onClose}>
    <p className="editing-context">{base ? base.values.title : "Create one new scope item"} · {draft.nodeType === "GROUP" ? "Group / rollup" : "Work package"}</p>
    {base && <details><summary>Technical details</summary><p className="detail-note">Scope revision {base.revisionNumber}</p></details>}
    <NumericValidationContext.Provider value={numeric.report}><EditorValidation sources={[{ error: save.error, submitted: save.submittedValues }]} draft={draft}><form id={formId} onSubmit={event => { event.preventDefault(); if (itemSaveBlocked) return; save.save(base ? { action: "scope.revise", changeSetId, scopeItemId: base.id, baseRevisionId: base.revisionId, patch: lifecycle.patch() }
      : { action: "scope.create", changeSetId, values: draft }); }}>
      <fieldset disabled={save.busy || reloading || conflict.hasConflict} className="editing-fields-reset">
        <EditSection title="Item details"><div className="editing-form-grid">
          <Field path={["title"]} label="Title" wide error={titleError}
            help={longStoredTitle ? `This saved title is ${base!.values.title.length} characters long. Edited titles can be up to 500 characters. Leave it as-is, or shorten it to 500 characters or fewer.` : undefined}>
            {multilineTitle ? <textarea rows={3} required maxLength={longStoredTitle ? undefined : 500} value={draft.title}
              ref={input => { input?.setCustomValidity(titleError ?? ""); }} onChange={event => set("title", preserveStoredTitle(event.target.value, base?.values.title))} />
              : <input required maxLength={500} value={draft.title}
                ref={input => { input?.setCustomValidity(titleError ?? ""); }} onChange={event => set("title", event.target.value)} />}
          </Field>
          <Field path={["outlineCode"]} helpKey="outlineCode" label="Outline code"><input maxLength={200} value={draft.outlineCode ?? ""} onChange={event => set("outlineCode", optionalText(event.target.value))} /></Field>
          <Field path={["parentScopeItemId"]} helpKey="parentGroup" label="Parent group"><select value={draft.parentScopeItemId ?? ""} onChange={event => moveTo(event.target.value || null)} disabled={!!base && base.values.parentScopeItemId === null}>
            {draft.parentScopeItemId === null ? <option value="">Project root</option> : null}{parents.map(row => <option key={row.id} value={row.id}>{row.values.outlineCode} {row.values.title}</option>)}</select></Field>
          <Field path={["sortOrder"]} helpKey="position" label="Position" help="Display order inside this group (starts at 0)."><NumericInput key={base?.revisionId ?? "new"} integer maxIntegerDigits={16} required value={draft.sortOrder} onValueChange={text => set("sortOrder", Number(text))} /></Field>
          {draft.nodeType === "WORK_PACKAGE" ? <DepartmentField choices={departments} value={draft.departmentId} onChange={id => set("departmentId", id)}
            actions={canCreateChoice ? <InlineVocabularyActions kind="department" creation={inline} onOpenSetup={vocabulary.onOpenSetup} setupReady={vocabulary.setupReady} disabled={save.uncertain} /> : undefined} /> : null}
          {draft.nodeType === "WORK_PACKAGE" ? <Field path={["contractType"]} helpKey="contractType" label="Contract type">
            <select required value={draft.contractType ?? ""} onChange={event => set("contractType", (event.target.value || null) as ContractType | null)}>
              <option value="">Not set</option>
              {contractTypes.map(type => <option key={type} value={type}>{contractTypeLabels[type]}</option>)}
            </select>
          </Field> : null}
          <Field path={["billingPackageId"]} helpKey="billingPackage" label="Billing package" help={billingHelp}>
            <select value={draft.billingPackageId ?? ""} onChange={event => set("billingPackageId", event.target.value || null)}>
              <option value="">{inheritedEntry ? `Inherited: ${inheritedEntry.code} · ${inheritedEntry.name}` : "Not assigned"}</option>
              {billingChoices.map(row => <option key={row.id} value={row.id}>{row.code} · {row.name}{row.lifecycleState === "RETIRED" ? " (retired)" : ""}</option>)}
            </select>
          </Field>
          <Field path={["statusCode"]} helpKey="status" label="Status"><input list="editing-statuses" value={draft.statusCode ?? ""} onChange={event => set("statusCode", optionalText(event.target.value))} /><datalist id="editing-statuses">{statuses.map(value => <option key={value} value={value} />)}</datalist></Field>
          {draft.nodeType === "WORK_PACKAGE" ? <Field path={["actualEffortHours"]} helpKey="actualEffort" width="hours" label="Actual effort (h)"><NumericInput key={base?.revisionId ?? "new"} maxIntegerDigits={12} maxDecimals={2} preservedValue={base?.values.actualEffortHours ?? undefined} value={draft.actualEffortHours ?? ""} onValueChange={text => set("actualEffortHours", optionalText(text))} /></Field> : null}
          {draft.nodeType === "WORK_PACKAGE" ? <Field path={["completionPercent"]} helpKey="completionPercent" width="hours" label="Completion (%)"><NumericInput key={base?.revisionId ?? "new"} maxIntegerDigits={3} maxDecimals={2} maxValue={100} validate={completionFormatMessage} preservedValue={base?.values.completionPercent ?? undefined} value={draft.completionPercent ?? ""} onValueChange={text => set("completionPercent", optionalText(text))} /></Field> : null}
          <Field path={["description"]} label="Description" wide><textarea rows={3} value={draft.description ?? ""} onChange={event => set("description", optionalText(event.target.value))} /></Field>
        </div></EditSection>
        <EditSection title="Tags and dimensions"><ValidationGroup label="Tags" path={["tagIds"]} aliases={draft.tagIds.map((_, index) => ["tagIds", index])}>
          <div className="field-label-row">Tags<FieldHelp id="tags" /></div>
          <div className="editing-choices" role="group" aria-label="Item tags">
            {tags.length ? tags.map(tag => <label className="editing-check" key={tag.id}>
              <input type="checkbox" checked={draft.tagIds.includes(tag.id)} onChange={event => set("tagIds", event.target.checked ? [...draft.tagIds, tag.id] : draft.tagIds.filter(id => id !== tag.id))} />
              {tag.category}: {vocabularyChoiceLabel(tag.name, tag.lifecycleState)}
            </label>) : <p className="muted">{canCreateChoice ? "No tags yet. Create one here or in Project Setup." : "No tags have been set up for this project yet."}</p>}
          </div>
          {canCreateChoice ? <div className="editing-choices">
            <InlineVocabularyActions kind="tag" creation={inline} onOpenSetup={vocabulary.onOpenSetup} setupReady={vocabulary.setupReady} disabled={save.uncertain} />
          </div> : null}
        </ValidationGroup><ValidationGroup label="Dimensions" path={["dimensionValueIds"]} aliases={draft.dimensionValueIds.map((_, index) => ["dimensionValueIds", index])}><div className="editing-form-grid">{snapshot.dimensions.map(dimension => dimension.isMultiValue ? <fieldset className="editing-choice-set" key={dimension.id}><legend>{dimension.name}</legend><div className="editing-choice-set-help"><FieldHelp id="dimensions" label={dimension.name} /></div>{dimension.values.filter(value => value.lifecycleState !== "RETIRED" || (base?.values.dimensionValueIds ?? []).includes(value.id)).map(value => <label className="editing-check" key={value.id}><input type="checkbox" checked={draft.dimensionValueIds.includes(value.id)} onChange={event => set("dimensionValueIds", event.target.checked ? [...draft.dimensionValueIds, value.id] : draft.dimensionValueIds.filter(id => id !== value.id))} />{vocabularyChoiceLabel(value.label, value.lifecycleState)}</label>)}</fieldset>
            : <Field key={dimension.id} helpKey="dimensions" label={dimension.name}><select value={dimension.values.find(value => draft.dimensionValueIds.includes(value.id))?.id ?? ""} onChange={event => set("dimensionValueIds", [...draft.dimensionValueIds.filter(id => !dimension.values.some(value => value.id === id)), ...(event.target.value ? [event.target.value] : [])])}>
              <option value="">Unassigned</option>{dimension.values.filter(value => value.lifecycleState !== "RETIRED" || (base?.values.dimensionValueIds ?? []).includes(value.id)).map(value => <option key={value.id} value={value.id}>{vocabularyChoiceLabel(value.label, value.lifecycleState)}</option>)}</select></Field>)}</div></ValidationGroup>
        </EditSection>
        {draft.nodeType === "WORK_PACKAGE" ? <EditSection title="Resource requirements" noteId={staffingNoteId} note="Each percentage is an independent FTE need (20% = 0.2 FTE, 200% = 2 FTE). Rows do not need to add up to 100%, and they never change estimate hours. Demand hours use phase working days × 7.1 h/day (older undated phases keep their saved duration).">
          <ValidationGroup label="Resource requirements" path={["resourceAssignments"]}>{draft.resourceAssignments.length ? <div className="editing-column-headings editing-resource-headings" aria-hidden="true"><span>Resource<RequiredMarker /></span><span>Phase{draft.resourceAssignments.some(row => row.assignmentUnits !== null) ? <RequiredMarker /> : null}</span><span>Qualitative only</span><span>Assignment · %{draft.resourceAssignments.some(row => row.assignmentUnits !== null) ? <RequiredMarker /> : null}</span></div> : null}{draft.resourceAssignments.map((row, index) => <ValidationGroup key={rowKeys.keys[index]} label={`Resource requirement ${index + 1}`} path={["resourceAssignments", index]}><div className="editing-resource-row">
            <Field path={["resourceAssignments", index, "resourceTypeId"]} hideLabel helpKey="resource" label={`Resource ${index + 1}`}><select required value={row.resourceTypeId} onChange={event => resource(index, { resourceTypeId: event.target.value })}><option value="">Choose resource</option>{resourceTypes.map(type => <option key={type.id} value={type.id}>{vocabularyChoiceLabel(type.name, type.lifecycleState)}</option>)}</select></Field>
            <Field path={["resourceAssignments", index, "phaseRevisionId"]} aliases={[["resourceAssignments", index, "phaseId"]]} hideLabel helpKey="resourcePhase" label={`Phase for resource ${index + 1}`}><select required={row.assignmentUnits !== null} value={row.phaseRevisionId ?? ""} onChange={event => { const phase = snapshot.phases.find(phase => phase.revisionId === event.target.value); resource(index, { phaseId: phase?.id ?? null, phaseRevisionId: phase?.revisionId ?? null }); }}>
              <option value="">No phase</option>{snapshot.phases.filter(phase => phase.isCurrent || phase.revisionId === row.phaseRevisionId).map(phase => <option key={phase.revisionId} value={phase.revisionId}>{phaseLabels.get(phase.revisionId)}</option>)}</select></Field>
            <div className="editing-field editing-qualitative-field"><label className="editing-check"><input aria-describedby={`${qualitativeHelpId}-${index}`} type="checkbox" checked={row.assignmentUnits === null} onChange={event => resource(index, { assignmentUnits: event.target.checked ? null : "1" })} /><span className="sr-only">Qualitative only</span></label><small id={`${qualitativeHelpId}-${index}`}>Need without an FTE number.</small></div>
            <ResourcePercentageField units={row.assignmentUnits} index={index} noteId={staffingNoteId} onChange={assignmentUnits => resource(index, { assignmentUnits })} />
            <button type="button" className="text-action" aria-label={`Remove resource ${index + 1}`} onClick={event => { focusAfterRowRemoval(event.currentTarget, ".editing-resource-row", index); rowKeys.remove(index); set("resourceAssignments", draft.resourceAssignments.filter((_, i) => i !== index).map((assignment, sortOrder) => ({ ...assignment, sortOrder }))); }}>Remove</button>
          </div></ValidationGroup>)}
          {!resourceTypes.length ? <p className="muted">{canCreateChoice ? "No resource types yet. Create one here or in Project Setup." : "No resource types have been set up for this project yet."}</p> : null}
          <div className="editing-choices">
            <button type="button" className="tool-button" disabled={!defaultResource} onClick={() => { if (defaultResource) appendResource(defaultResource.id); }}>Add resource requirement</button>
            {canCreateChoice ? <InlineVocabularyActions kind="resourceType" creation={inline} onOpenSetup={vocabulary.onOpenSetup} setupReady={vocabulary.setupReady} disabled={save.uncertain} /> : null}
          </div>
          </ValidationGroup>
        </EditSection> : null}
      </fieldset>
      {inline.uncertain && !inline.open ? <p className="editing-notice" role="alert">Your new choice may not have been saved. Reopen it and retry before saving this work package.</p> : null}
      <EditorError error={save.error} /><EditorError error={loadError} />
      <ConflictPanel error={save.error} original={departmentNamed(baseValues)} proposed={departmentNamed(draft)} current={conflict.values && departmentNamed(conflict.values)} creating={conflict.creating} onReload={() => void rebase(false)} onReapply={() => void rebase(true)} busy={reloading} />

    </form></EditorValidation></NumericValidationContext.Provider>
  </EditorModal>
    {inline.open && !session?.readOnly ? <InlineVocabularyDialog creation={inline} /> : null}
  </>;
}
