"use client";
import { VocabularyEditor, type VocabularyEntry } from "@/features/setup/vocabulary-editor";
import { StaffingSettingEditor } from "@/features/setup/staffing-setting-editor";
import { WeeklyHoursSettingEditor } from "@/features/setup/weekly-hours-setting-editor";
import { BillingPackageEditor, type BillingPackageChoice } from "@/features/setup/billing-package-editor";
import { vocabularyChoiceLabel } from "@/shared/plain-language";
import { useId, useState } from "react";
import type { EditingMutationResult, EditingSnapshot, ProjectSetupValues } from "@/contracts/editing";
import { useEditingSave } from "@/features/editing/api";
import { normalizeControlledName } from "@/domain/project-vocabulary";
import { removeStaged } from "@/features/setup/setup-draft";
import { TriangleAlert } from "lucide-react";
import { DEPARTMENT_LABEL } from "@/domain/department";
import { groupBy } from "@/shared/group-by";
import { EditSection, EditorError, EditorModal, EditorValidation, Field, ValidationGroup } from "@/features/editing/editor-modal";

const empty = (): ProjectSetupValues => ({ tags: [], dimensions: [], dimensionValues: [], resourceTypes: [], departments: [] });
const slug = (name: string) => name.normalize("NFKC").trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
export function ProjectSetupEditor({ snapshot, changeSetId, onClose, onSaved }: {
  snapshot: EditingSnapshot; changeSetId: string; onClose: () => void; onSaved: (result: EditingMutationResult) => void;
}) {
  const formId = useId();
  const [selected, setSelected] = useState<{ entry: VocabularyEntry; action: "rename" | "retire" } | null>(null);
  const [draft, setDraft] = useState<ProjectSetupValues>(empty);
  const [staffingOpen, setStaffingOpen] = useState(false);
  const [weeklyOpen, setWeeklyOpen] = useState(false);
  const [billingEdit, setBillingEdit] = useState<{ entry: BillingPackageChoice | null; action: "add" | "change" | "retire" } | null>(null);
  const categoryList = useId();
  const save = useEditingSave(snapshot.project.id, onSaved);
  const count = Object.values(draft).reduce((sum, rows) => sum + rows.length, 0);
  // Migration 0032 kept converted entries that differ only in case or spacing; show them until fixed.
  const similarDepartments = [...groupBy(snapshot.departments.filter(row => row.lifecycleState !== "RETIRED"), row => normalizeControlledName(row.name)).values()]
    .filter(group => group.length > 1).map(group => group.map(row => row.name).join(" / "));
  function update<K extends keyof ProjectSetupValues>(list: K, index: number, patch: Partial<ProjectSetupValues[K][number]>) {
    setDraft(current => ({ ...current, [list]: current[list].map((row, i) => i === index ? { ...row, ...patch } : row) }));
  }
  function remove(list: keyof ProjectSetupValues, index: number) {
    setDraft(current => removeStaged(current, list, index));
  }
  const addValue = (reference: { dimensionId: string } | { newDimensionIndex: number }) => setDraft(current => ({ ...current, dimensionValues: [...current.dimensionValues, { ...reference, key: "", label: "" }] }));
  const renderValues = (reference: { dimensionId: string } | { newDimensionIndex: number }) => draft.dimensionValues.map((row, i) => {
    if ("dimensionId" in reference ? row.dimensionId !== reference.dimensionId : row.newDimensionIndex !== reference.newDimensionIndex) return null;
    return <ValidationGroup key={i} label={`Staged value ${i + 1}`} path={["dimensionValues", i]}><div className="setup-row">
      <Field label="Value label" help="The choice users see on a scope item, such as Line A." path={["dimensionValues", i, "label"]}><input required maxLength={200} value={row.label} onChange={event => update("dimensionValues", i, { label: event.target.value, ...(row.key === row.label ? { key: event.target.value } : {}) })} /></Field>
      <Field helpKey="valueKey" label="Value key" path={["dimensionValues", i, "key"]}><input required maxLength={100} value={row.key} onChange={event => update("dimensionValues", i, { key: event.target.value })} /></Field>
      <button type="button" className="text-action" onClick={() => remove("dimensionValues", i)}>Remove value</button>
    </div><ValidationGroup label="Dimension reference" path={["dimensionValues", i, "dimensionId"]} aliases={[["dimensionValues", i, "newDimensionIndex"]]} /></ValidationGroup>;
  });
  if (billingEdit) return <BillingPackageEditor snapshot={snapshot} changeSetId={changeSetId} entry={billingEdit.entry} action={billingEdit.action} onClose={() => setBillingEdit(null)} onSaved={onSaved} />;
  if (weeklyOpen) return <WeeklyHoursSettingEditor snapshot={snapshot} changeSetId={changeSetId} onClose={() => setWeeklyOpen(false)} onSaved={onSaved} />;
  if (staffingOpen) return <StaffingSettingEditor snapshot={snapshot} changeSetId={changeSetId} onClose={() => setStaffingOpen(false)} onSaved={onSaved} />;
  if (selected) return <VocabularyEditor projectId={snapshot.project.id} entry={selected.entry} action={selected.action} changeSetId={changeSetId} onClose={() => setSelected(null)} onSaved={onSaved} />;
  const actions = (entry: VocabularyEntry) => entry.lifecycleState !== "RETIRED" ? <span className="setup-entry-actions">
    <button type="button" className="text-action" disabled={count > 0} aria-label={`Rename ${entry.name}`} onClick={() => setSelected({ entry, action: "rename" })}>Rename</button>{" "}
    <button type="button" className="text-action" disabled={count > 0} aria-label={`Retire ${entry.name}`} onClick={() => setSelected({ entry, action: "retire" })}>Retire</button>
  </span> : null;
  return <EditorModal primaryAction={<button data-editor-primary="" aria-keyshortcuts="Enter" title="Save setup (Enter)" form={formId} type="submit" className="tool-button primary-action" disabled={save.busy || count === 0 || count > 200}>{save.busy ? "Saving…" : "Save setup"}</button>} footerNote={<span role={count > 200 ? "alert" : undefined}>{count} / 200 new entries{count > 200 ? " · remove entries to save" : ""}</span>} title="Project setup" eyebrow="Project choices" dirty={count > 0} busy={save.busy} onClose={onClose}>
    <p>Add choices for {snapshot.project.name}. Rename or retire existing choices one at a time. Saved baselines keep the names they were saved with, and retirement cannot be undone. Internal keys and dimensions cannot be changed.</p>
    {count > 0 ? <p role="note">Save or remove your new entries below before renaming or retiring existing choices.</p> : null}
    <EditorValidation sources={[{ error: save.error, submitted: save.submittedValues }]} draft={draft}>
      <form id={formId} onSubmit={event => { event.preventDefault(); save.save({ action: "projectSetup.add", changeSetId, values: draft }); }}>
        <fieldset className="editing-fields-reset" disabled={save.busy}>
          <EditSection title="Staffing" note="Set the productive hours a full-time person works in a day. Staffing uses this to convert phase hours into full-time equivalents (FTE).">
            <p className="detail-note" data-testid="setup-productive-hours">Productive hours per FTE day: <strong>{snapshot.staffingSetting.productiveHoursPerDay} h</strong>{snapshot.staffingSetting.revisionId ? "" : " (default)"}{" "}
              <button type="button" className="text-action" disabled={count > 0} onClick={() => setStaffingOpen(true)}>Change</button></p>
          </EditSection>
          <EditSection title="Weekly hours import" note="Turn on weekly reporting in Progress. The Jira import then asks which week its hours cover.">
            <p className="detail-note" data-testid="setup-weekly-hours">Weekly hours import: <strong>{snapshot.weeklyHoursSetting.enabled ? "On, due Tuesday" : "Off"}</strong>{" "}
              <button type="button" className="text-action" disabled={count > 0} onClick={() => setWeeklyOpen(true)}>Change</button></p>
          </EditSection>
          <EditSection title="Billing packages" note="The customer's units for billing and monthly reporting (ID, name, Modul). Assign groups or work packages in the item editor; Progress shows planned, spent and remaining hours per package. Not copied or transferred to other projects.">
            {(snapshot.billingPackages ?? []).length === 0 ? <p className="detail-note">No billing packages yet.</p> : null}
            <div data-testid="setup-billing-packages">{(snapshot.billingPackages ?? []).map(row => <div className="detail-note" key={row.id}>
              <strong>{row.code}</strong> · {row.name}{row.modul ? ` · Modul ${row.modul}` : ""}{row.lifecycleState === "RETIRED" ? " (retired)" : ""}
              {row.lifecycleState !== "RETIRED" ? <span className="setup-entry-actions">{" "}
                <button type="button" className="text-action" disabled={count > 0} aria-label={`Change ${row.code}`} onClick={() => setBillingEdit({ entry: row, action: "change" })}>Change</button>{" "}
                <button type="button" className="text-action" disabled={count > 0} aria-label={`Retire ${row.code}`} onClick={() => setBillingEdit({ entry: row, action: "retire" })}>Retire</button>
              </span> : null}
            </div>)}</div>
            <button type="button" className="tool-button" disabled={count > 0} onClick={() => setBillingEdit({ entry: null, action: "add" })}>Add billing package</button>
          </EditSection>
          <EditSection title="Tags" note="Labels you can attach to scope items to find related work. Use the FEATURE category for tags you want in the Feature filter.">
            {snapshot.tags.map(row => <p className="detail-note" key={row.id}>{row.category} · {vocabularyChoiceLabel(row.name, row.lifecycleState)} {actions({ ...row, kind: "TAG" })}</p>)}
            <datalist id={categoryList}>{[...new Set(snapshot.tags.map(row => row.category).concat("FEATURE"))].map(category => <option key={category} value={category} />)}</datalist>
            <ValidationGroup label="New tags" path={["tags"]}>{draft.tags.map((row, i) => <ValidationGroup key={i} label={`Staged tag ${i + 1}`} path={["tags", i]}><div className="setup-row">
              <Field helpKey="tagCategory" label="Tag category" path={["tags", i, "category"]}><input required list={categoryList} maxLength={100} value={row.category} onChange={event => update("tags", i, { category: event.target.value })} /></Field>
              <Field label="Tag name" help="The label users select on a scope item, such as Safety review." path={["tags", i, "name"]}><input required maxLength={200} value={row.name} onChange={event => update("tags", i, { name: event.target.value })} /></Field>
              <button type="button" className="text-action" onClick={() => remove("tags", i)}>Remove tag</button>
            </div></ValidationGroup>)}</ValidationGroup>
            <button type="button" className="tool-button" onClick={() => setDraft({ ...draft, tags: [...draft.tags, { category: "FEATURE", name: "" }] })}>Add tag</button>
          </EditSection>
          <EditSection title="Dimensions" note="A dimension is a named list of choices for classifying scope items. For example, create a Machine dimension with Line A and Line B as its values. The key machine enables the Machine column, filter and baseline summaries.">
            {snapshot.dimensions.map(dimension => <div className="setup-dimension" key={dimension.id}>
              <strong>{dimension.name} · {dimension.isMultiValue ? "multiple values allowed" : "one value per item"}</strong><details><summary>Technical details</summary>Key: {dimension.key}</details>
              {dimension.values.map(value => <div className="detail-note" key={value.id}>{vocabularyChoiceLabel(value.label, value.lifecycleState)} {actions({ ...value, name: value.label, kind: "DIMENSION_VALUE" })}<details><summary>Technical details</summary>Key: {value.key}</details></div>)}
              {renderValues({ dimensionId: dimension.id })}<button type="button" className="tool-button" onClick={() => addValue({ dimensionId: dimension.id })}>Add value to {dimension.name}</button>
            </div>)}
            <ValidationGroup label="New dimensions" path={["dimensions"]}>{draft.dimensions.map((row, i) => <ValidationGroup key={i} label={`Staged dimension ${i + 1}`} path={["dimensions", i]}><div className="setup-dimension">
              <div className="setup-row"><Field label="Dimension name" help="The name users see above the choices, such as Machine." path={["dimensions", i, "name"]}><input required maxLength={200} value={row.name} onChange={event => update("dimensions", i, { name: event.target.value, ...(row.key === slug(row.name) ? { key: slug(event.target.value) } : {}) })} /></Field>
                <Field helpKey="dimensionKey" label="Dimension key" path={["dimensions", i, "key"]}><input required maxLength={100} value={row.key} onChange={event => update("dimensions", i, { key: event.target.value })} /></Field>
                <Field helpKey="valueSelection" label="Value selection" path={["dimensions", i, "isMultiValue"]}><select value={String(row.isMultiValue)} onChange={event => update("dimensions", i, { isMultiValue: event.target.value === "true" })}><option value="false">Single-value</option><option value="true">Multi-value</option></select></Field>
                <button type="button" className="text-action" onClick={() => remove("dimensions", i)}>Remove dimension</button></div>
              {normalizeControlledName(row.key) === "machine" && row.isMultiValue ? <p role="note" className="warning-note">Machine normally uses single-value choices.</p> : null}
              {renderValues({ newDimensionIndex: i })}<button type="button" className="tool-button" onClick={() => addValue({ newDimensionIndex: i })}>Add value to {row.name || "new dimension"}</button>
            </div></ValidationGroup>)}</ValidationGroup>
            <ValidationGroup label="New dimension values" path={["dimensionValues"]} />
            <button type="button" className="tool-button" onClick={() => {
              const machineAbsent = ![...snapshot.dimensions, ...draft.dimensions].some(row => normalizeControlledName(row.key) === "machine");
              setDraft({ ...draft, dimensions: [...draft.dimensions, { name: machineAbsent ? "Machine" : "", key: machineAbsent ? "machine" : "", isMultiValue: false }] });
            }}>Add dimension</button>
          </EditSection>
          <EditSection title={DEPARTMENT_LABEL} note="Every work package must pick one entry from this list. Retired entries stay on existing items, but cannot be picked for new ones.">
            {snapshot.departments.map(row => <div className="detail-note" key={row.id}>{vocabularyChoiceLabel(row.name, row.lifecycleState)} {actions({ ...row, kind: "DEPARTMENT" })}</div>)}
            {similarDepartments.length ? <div role="note" className="warning-note"><TriangleAlert size={16} aria-hidden="true" /><span>These entries only differ in letter case or spacing: {similarDepartments.join("; ")}. Rename or retire one to avoid confusion.</span></div> : null}
            <ValidationGroup label="New departments" path={["departments"]}>{draft.departments.map((row, i) => <ValidationGroup key={i} label={`Staged department ${i + 1}`} path={["departments", i]}><div className="setup-row">
              <Field label="Department/Expertise name" help="The team or specialty responsible for the work, such as Controls engineering." path={["departments", i, "name"]}><input required maxLength={200} value={row.name} onChange={event => update("departments", i, { name: event.target.value })} /></Field>
              <button type="button" className="text-action" onClick={() => remove("departments", i)}>Remove department</button>
            </div></ValidationGroup>)}</ValidationGroup>
            <button type="button" className="tool-button" onClick={() => setDraft({ ...draft, departments: [...draft.departments, { name: "" }] })}>Add department</button>
          </EditSection>
          <EditSection title="Resource types" note="Define the kinds of people or equipment that work packages can request for a phase.">
            {snapshot.resourceTypes.map(row => <div className="detail-note" key={row.id}>{vocabularyChoiceLabel(row.name, row.lifecycleState)} {actions({ ...row, kind: "RESOURCE_TYPE" })}<details><summary>Technical details</summary>Key: {row.key}</details></div>)}
            <ValidationGroup label="New resource types" path={["resourceTypes"]}>{draft.resourceTypes.map((row, i) => <ValidationGroup key={i} label={`Staged resource type ${i + 1}`} path={["resourceTypes", i]}><div className="setup-row">
              <Field label="Resource type name" help="The name users select when recording resource demand, such as PLC engineer." path={["resourceTypes", i, "name"]}><input required maxLength={200} value={row.name} onChange={event => update("resourceTypes", i, { name: event.target.value })} /></Field>
              <Field helpKey="resourceTypeKey" label="Resource type key" path={["resourceTypes", i, "key"]}><input required maxLength={100} value={row.key} onChange={event => update("resourceTypes", i, { key: event.target.value })} /></Field>
              <button type="button" className="text-action" onClick={() => remove("resourceTypes", i)}>Remove resource type</button>
            </div></ValidationGroup>)}</ValidationGroup>
            <button type="button" className="tool-button" onClick={() => setDraft({ ...draft, resourceTypes: [...draft.resourceTypes, { key: "", name: "" }] })}>Add resource type</button>
          </EditSection>
        </fieldset>
        <EditorError error={save.error} />

      </form>
    </EditorValidation>
  </EditorModal>;
}
