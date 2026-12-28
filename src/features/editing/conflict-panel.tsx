"use client";
import { fieldLabel, ownLabel, hasTechnicalValue, plainFieldValue } from "@/shared/plain-language";

import type { ReactNode } from "react";
import { phaseDurationHours } from "./phase-duration";
import { EditorError } from "./editor-modal";
import { EditingRequestError } from "@/features/editing/api";

const names: Record<string, string> = {
  title: "Title", outlineCode: "Outline code", parentScopeItemId: "Parent group", sortOrder: "Position",
  contractType: "Contract type", description: "Description", departmentId: "Department/Expertise", billingPackageId: "Billing package", actualEffortHours: "Actual effort (h)", completionPercent: "Completion (%)", statusCode: "Status", tagIds: "Tags", dimensionValueIds: "Dimensions",
  resourceAssignments: "Resources", nodeType: "Item type", name: "Phase name", phaseCode: "Phase code", parentPhaseId: "Parent phase",
  startDate: "Start date", finishDate: "End date", workingDurationMinutes: "Working duration · h", calendarName: "Calendar", notes: "Notes",
  modelVersionId: "Calculator version", lookupSetVersionIds: "Lookup versions", inputsJson: "Calculation inputs", allocations: "Phase allocations",
  "inputsJson.directEffortHours": "Direct expected effort · h", "inputsJson.commercialMode": "Commercial mode", "inputsJson.commercialBufferRate": "Commercial buffer · %",
  "inputsJson.workPackageType": "Work package type", "inputsJson.sizeOrDirectHours": "Size or direct hours", "inputsJson.novelty": "Novelty",
  "inputsJson.integration": "Integration", "inputsJson.safety": "Safety", "inputsJson.reusePercent": "Reuse · %", "inputsJson.overheadHours": "Overhead · h",
  "inputsJson.documentationHours": "Documentation · h", "inputsJson.officeTestingHours": "Office testing · h", "inputsJson.machineTestingHours": "Machine testing · h",
  "inputsJson.riskLikelihood": "Risk likelihood", "inputsJson.riskImpact": "Risk impact", "inputsJson.sourceFormula": "Source formula", "inputsJson.sourceKind": "Input provenance",
  "inputsJson.selectedEffortOverride": "Approved effort override", "inputsJson.selectedEffortOverride.hours": "Override effort · h",
  "inputsJson.selectedEffortOverride.reason": "Override reason", "inputsJson.selectedEffortOverride.sourceFormula": "Override source formula",
};
function comparisonValues(value: object) {
  const values: Record<string, unknown> = Object.create(null);
  for (const [key, field] of Object.entries(value)) {
    if (key !== "inputsJson" || !field || typeof field !== "object") { values[key] = field; continue; }
    for (const [inputKey, input] of Object.entries(field)) {
      const path = `${key}.${inputKey}`;
      if (inputKey === "selectedEffortOverride" && input && typeof input === "object") {
        values[path] = "Enabled";
        for (const [overrideKey, overrideValue] of Object.entries(input)) values[`${path}.${overrideKey}`] = overrideValue;
      } else values[path] = input;
    }
  }
  return values;
}
function valueText(value: unknown, field: string, modelFamily?: string): ReactNode {
  if (value === null || value === undefined || value === "") return <span className="muted">Not set</span>;
  if (field === "workingDurationMinutes") return phaseDurationHours(String(value));
  if (hasTechnicalValue(value, field)) return <details><summary>Technical details</summary><pre className="editing-conflict-value">{typeof value === "object" ? JSON.stringify(value, null, 2) : String(value)}</pre></details>;
  return plainFieldValue(field, String(value), modelFamily);
}

export function ConflictPanel({ error, original, proposed, current, onReload, onReapply, busy = false, reloadError, reapplyNote, creating = false, modelFamilies }: {
  modelFamilies?: ReadonlyMap<string, string>; error: Error | null; original: object; proposed: object; current: object | null;
  onReload: () => void; onReapply: () => void; busy?: boolean; reloadError?: Error | null; reapplyNote?: string; creating?: boolean;
}) {
  if (!(error instanceof EditingRequestError) || error.status !== 409 || !error.currentSnapshot) return null;
  const a = comparisonValues(original), b = comparisonValues(proposed), c = current ? comparisonValues(current) : null;
  const family = (value: object | null) => value && Object.hasOwn(value, "modelVersionId") && "modelVersionId" in value && typeof value.modelVersionId === "string" ? modelFamilies?.get(value.modelVersionId) : undefined;
  const fields = Object.keys({ ...a, ...b, ...c }).filter(key => JSON.stringify(a[key]) !== JSON.stringify(b[key]) || JSON.stringify(a[key]) !== JSON.stringify(c?.[key])
    || key === "inputsJson.commercialMode" && (family(original) !== family(proposed) || family(original) !== family(current)));
  const phaseConflict = typeof error.failure.details?.phaseId === "string";
  return <section className="editing-conflict" role="alert" aria-label="Edit conflict">
    <h3>{phaseConflict ? "A phase changed while you were editing" : "This item changed while you were editing"}</h3><p>Your edits are still here. This save did not change the project.</p>
    <EditorError error={reloadError ?? null} />
    {creating && phaseConflict ? <>
      <p>This draft has not been saved yet. Click Reapply proposed changes to refresh the phase list and keep your draft with the latest phase dates, then review before saving.</p>
      <div className="editing-actions"><button type="button" className="tool-button" disabled={busy} onClick={onReapply}>Reapply proposed changes</button></div>
    </> : c ? <>
      {phaseConflict ? <p>Click Reapply proposed changes to update your allocations and resources to the latest phase dates and durations, then review them before saving.</p> : null}
      <div className="editing-table-scroll"><table className="detail-table editing-conflict-table"><thead><tr><th scope="col">Field</th><th scope="col">Originally loaded</th><th scope="col">Your proposal</th><th scope="col">Current saved value</th></tr></thead>
      <tbody>{fields.map(key => <tr key={key}><th scope="row">{ownLabel(names, key) ?? fieldLabel(key)}</th><td>{valueText(a[key], key, family(original))}</td><td>{valueText(b[key], key, family(proposed))}</td><td>{valueText(c[key], key, family(current))}</td></tr>)}</tbody></table></div>
      <p className="detail-note">Reload current discards your edits and loads the latest saved values. Reapply proposed changes loads the latest saved values and puts back only the fields you edited, so you can review before saving.</p>
      {reapplyNote ? <p className="detail-note">{reapplyNote}</p> : null}
      <div className="editing-actions"><button type="button" className="tool-button" disabled={busy} onClick={onReload}>Reload current</button>
        <button type="button" className="tool-button" disabled={busy} onClick={onReapply}>Reapply proposed changes</button></div></>
      : creating ? <p>This draft has not been saved yet. Close this editor, refresh the project to see the latest changes, and try again.</p>
      : <p>This item has been retired and cannot be edited again. Close this editor and refresh the project.</p>}
  </section>;
}
