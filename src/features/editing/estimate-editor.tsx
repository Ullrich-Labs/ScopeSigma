"use client";
import type { ContractType } from "@/shared/enumerations";
import { PertCalculatorInputs, blankPertLine } from "./pert-calculator-inputs";
import { Adr108CalculatorInputs, blankAdr108Inputs } from "./adr108-calculator-inputs";
import { ConfiguredCalculatorInputs } from "@/features/calculators/configured-calculator-inputs";
import { defaultConfiguredInputs } from "@/domain/calculators/configured-definition";
import { autoAllocation, defaultCalculatorId, directFollowHours, followPreviewDraft, keepsAllocationFollow } from "./estimate-defaults";
import { useEditorRowKeys } from "./editor-row-keys";
import { NumericInput, NumericValidationContext, useNumericValidation } from "./numeric-input";
import { legacyInputGuard, legacyInputNotice } from "@/domain/calculators/legacy-input-guard";
import { phaseOptionLabels } from "@/features/editing/phase-labels";
import { allocationTargetName, codeWords, commercialModeLabel, plainMessage } from "@/shared/plain-language";
import { calculatorInputLabels } from "@/shared/calculator-input-labels";
import { CalculationWarning } from "@/features/calculations/calculation-warning";
import { FieldHelp } from "@/features/help/field-help-trigger";
import { formatHoursDisplay } from "@/domain/workspace/project-view";

import { useMutation } from "@tanstack/react-query";
import { decimal } from "@/domain/decimal";
import { allocationBalance, splitAllocationEvenly } from "@/domain/estimation/allocation-draft";
import { AllocationAmounts } from "./allocation-amounts";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { EditingAllocation, EditingEstimateValues, EditingModel, EditingMutationResult, EditingPreview, EditingScopeItem, EditingSnapshot } from "@/contracts/editing";
import { BASE_HOURS } from "@/domain/calculators/versions/260722-v1/legacy-lookups";
import { editingCommand, hasChanges, optionalText, useEditingSave } from "@/features/editing/api";
import { ConflictPanel } from "@/features/editing/conflict-panel";
import { createEstimateDraftAdapter, emptyEstimate } from "@/features/editing/draft-lifecycle";
import { EditSection, EditorError, EditorModal, EditorValidation, Field, RequiredMarker, ValidationGroup, focusAfterRowRemoval } from "@/features/editing/editor-modal";
import { estimateDraft, numericSizeError, savedOverrideHours } from "@/features/editing/decimal-drafts";
import { useDraftLifecycle } from "@/features/editing/use-draft-lifecycle";

const legacyFields = [
  ["novelty", calculatorInputLabels.novelty, "Weight of 0 or more. Adds base hours × weight × 0.3. Leave blank for 0."],
  ["integration", calculatorInputLabels.integration, "Weight of 0 or more. Adds base hours × weight × 0.2. Leave blank for 0."],
  ["safety", calculatorInputLabels.safety, "Weight of 0 or more. Adds base hours × weight × 0.2. Leave blank for 0."],
  ["reusePercent", calculatorInputLabels.reusePercent, "0 to 100%. Cuts base hours and weight additions by this percentage. Leave blank for 0."], ["overheadHours", calculatorInputLabels.overheadHours, "0 or more extra hours added after reuse. Leave blank for 0."], ["documentationHours", calculatorInputLabels.documentationHours, "0 or more extra hours added after reuse. Leave blank for 0."],
  ["officeTestingHours", calculatorInputLabels.officeTestingHours, "0 or more extra hours added after reuse. Leave blank for 0."], ["machineTestingHours", calculatorInputLabels.machineTestingHours, "0 or more extra hours added after reuse. Leave blank for 0."],
  ["riskLikelihood", calculatorInputLabels.riskLikelihood, "0 or more. Uncertainty = likelihood × impact / 25. Leave blank to turn off uncertainty."], ["riskImpact", calculatorInputLabels.riskImpact, "0 or more. Risk bias = impact / 5. Leave blank to turn off uncertainty and bias. Changes scenarios only when likelihood is above 0."],
] as const;
function defaultInputs(model: EditingModel, contractType: ContractType | null): Record<string, unknown> {
  const family = model.familyKey;
  if (model.configuredDefinition) return defaultConfiguredInputs(model.configuredDefinition);
  if (family === "pert") return { confidenceLevel: "P80", lines: [blankPertLine()] };
  const commercialMode = contractType === "FIXED_PRICE" ? "FIXED" : "EFFORT_DRIVEN";
  if (family === "service" || family === "admin_duration") return { ...blankAdr108Inputs(family), commercialMode };
  return family === "direct_hours"
    ? { directEffortHours: "", commercialMode, commercialBufferRate: null, sourceFormula: null, sourceKind: "DIRECT" }
    : { workPackageType: "Programming logic (per module/sequence)", sizeOrDirectHours: "M", novelty: "0", integration: "0", safety: "0", reusePercent: "0", overheadHours: "0", documentationHours: "0", officeTestingHours: "0", machineTestingHours: "0", riskLikelihood: null, riskImpact: null, commercialMode, commercialBufferRate: null, selectedEffortOverride: null };
}
function fieldValue(value: unknown) { return value == null ? "" : String(value); }
function displayHours(value: string | null) { if (value === null) return "—"; try { return formatHoursDisplay(value, false); } catch { return value; } }

export function CalculatorInputs({ model, values, originalType, preservedValues, onChange, autoFocusFirst = false }: { autoFocusFirst?: boolean; preservedValues?: Record<string, unknown>; model: EditingModel; values: Record<string, unknown>; originalType?: unknown; onChange: (value: Record<string, unknown>) => void }) {
  const formatNoteId = useId(), overrideNoteId = useId();
  if (model.configuredDefinition) return <ConfiguredCalculatorInputs definition={model.configuredDefinition} values={values} onChange={onChange} />;
  if (model.familyKey === "pert") return <PertCalculatorInputs values={values} onChange={onChange} autoFocusFirst={autoFocusFirst} />;
  if (model.familyKey === "service" || model.familyKey === "admin_duration") return <Adr108CalculatorInputs familyKey={model.familyKey} values={values} preservedValues={preservedValues} onChange={onChange} autoFocusFirst={autoFocusFirst} />;
  const direct = model.familyKey === "direct_hours";
  const sizeError = direct ? null : legacyInputGuard(values);
  const sizePrecisionError = direct ? null : numericSizeError(values.sizeOrDirectHours, preservedValues?.sizeOrDirectHours);
  const set = (key: string, value: unknown) => onChange({ ...values, [key]: value });
  const override = values.selectedEffortOverride && typeof values.selectedEffortOverride === "object" ? values.selectedEffortOverride as { hours: string; reason: string; sourceFormula: string | null } : null;
  return <>
    <EditSection title="Calculation inputs" noteId={formatNoteId} note="Use digits and a dot (.) for decimals, with up to 2 decimal places. Commercial buffer is a percentage from 0 to 999.99; the % sign is added for you. A blank field can mean something different from 0, so enter 0 when you mean zero."><div className="editing-form-grid">
      {model.familyKey === "direct_hours" ? <Field width="hours" wide path={["inputsJson", "directEffortHours"]} helpKey="directEffortHours" label={calculatorInputLabels.directEffortHours} help="Enter expected hours directly (0 is allowed; blank is not). The buffer option adds commercial buffer on top."><NumericInput data-autofocus={autoFocusFirst ? "" : undefined} maxDecimals={2} preservedValue={preservedValues ? fieldValue(preservedValues.directEffortHours) : undefined} aria-describedby={formatNoteId} required value={fieldValue(values.directEffortHours)} onValueChange={text => set("directEffortHours", text)} /></Field> : <>
        <Field width="select-lg" path={["inputsJson", "workPackageType"]} helpKey="workPackageType" label={calculatorInputLabels.workPackageType}><select value={fieldValue(values.workPackageType)} onChange={event => set("workPackageType", event.target.value)}><option value="">Blank (no type)</option>{[...new Set([fieldValue(originalType), fieldValue(values.workPackageType)])].filter(type => type && !Object.hasOwn(BASE_HOURS, type)).map(type => <option key={type} value={type}>{type}</option>)}{Object.keys(BASE_HOURS).map(type => <option key={type} value={type}>{type}</option>)}</select></Field>
        <Field width="hours" error={sizeError?.message ?? sizePrecisionError} path={["inputsJson", "sizeOrDirectHours"]} helpKey="sizeOrDirectHours" label={calculatorInputLabels.sizeOrDirectHours} help="Enter XS, S, M, L, XL, or 0 or more base hours. Leave blank for 0 base and planning hours (extra hours still apply). Entering a number adds no planning hours."><input data-autofocus={autoFocusFirst ? "" : undefined} list="editing-sizes" value={fieldValue(values.sizeOrDirectHours)} onChange={event => set("sizeOrDirectHours", event.target.value)} /><datalist id="editing-sizes">{["XS", "S", "M", "L", "XL"].map(size => <option key={size} value={size} />)}</datalist></Field>
        {legacyFields.map(([key, label, help]) => <Field width={key.endsWith("Hours") ? "hours" : key === "reusePercent" ? "percent" : "weight"} key={key} path={["inputsJson", key]} helpKey={key} label={label} help={help}><NumericInput maxDecimals={2} maxIntegerDigits={key === "reusePercent" ? 3 : 12} preservedValue={preservedValues ? fieldValue(preservedValues[key]) : undefined} aria-describedby={formatNoteId} value={fieldValue(values[key])} onValueChange={text => set(key, key === "riskLikelihood" || key === "riskImpact" ? optionalText(text) : text)} /></Field>)}
      </>}
      <Field width="select-md" path={["inputsJson", "commercialMode"]} helpKey={direct ? "commercialModeDirect" : "commercialMode"} label={calculatorInputLabels.commercialMode} help={direct ? undefined : "The buffer option uses weighted expected effort (PERT) even at 0% buffer. The no-buffer option uses likely effort. An approved override replaces this choice."}><select value={fieldValue(values.commercialMode)} onChange={event => set("commercialMode", event.target.value)}><option value="EFFORT_DRIVEN">{commercialModeLabel("EFFORT_DRIVEN", model.familyKey)}</option><option value="FIXED">{commercialModeLabel("FIXED", model.familyKey)}</option></select></Field>
      {values.commercialMode === "FIXED" ? <Field width="percent" path={["inputsJson", "commercialBufferRate"]} helpKey="commercialBufferRate" label={calculatorInputLabels.commercialBufferRate} help={direct ? "Enter 20 to add 20% to entered effort. 0 adds no buffer." : "Enter 20 to add 20% to expected effort. 0 adds no buffer, while still using PERT effort."}><NumericInput aria-describedby={formatNoteId} percentage maxIntegerDigits={3} maxDecimals={2} preservedValue={preservedValues ? fieldValue(preservedValues.commercialBufferRate) : undefined} required value={fieldValue(values.commercialBufferRate)} onValueChange={text => set("commercialBufferRate", optionalText(text))} /></Field> : null}
    </div></EditSection>
    {model.familyKey === "legacy_psp" ? <EditSection title="Approved effort override" noteId={overrideNoteId} note="Replaces the calculated expected effort. Enter 0 or more hours and a reason. Commercial mode still controls whether a buffer is added.">
      <ValidationGroup label="Approved effort override" path={["inputsJson", "selectedEffortOverride"]}><label className="editing-check"><input aria-describedby={overrideNoteId} type="checkbox" checked={override !== null} onChange={event => set("selectedEffortOverride", event.target.checked ? { hours: "", reason: "", sourceFormula: null } : null)} />Use approved effort override</label><FieldHelp id="selectedEffortOverride" />
      {override ? <div className="editing-form-grid"><Field width="hours" path={["inputsJson", "selectedEffortOverride", "hours"]} helpKey="overrideHours" label={calculatorInputLabels.overrideHours}><NumericInput maxDecimals={2} preservedValue={savedOverrideHours(preservedValues)} aria-describedby={`${formatNoteId} ${overrideNoteId}`} required value={override.hours} onValueChange={text => set("selectedEffortOverride", { ...override, hours: text })} /></Field>
        <Field path={["inputsJson", "selectedEffortOverride", "reason"]} helpKey="overrideReason" label={calculatorInputLabels.overrideReason}><input aria-describedby={overrideNoteId} required maxLength={2000} value={override.reason} onChange={event => set("selectedEffortOverride", { ...override, reason: event.target.value })} /></Field></div> : null}
    </ValidationGroup></EditSection> : null}
    {values.sourceFormula || override?.sourceFormula ? <details className="editing-advanced"><summary>Original source provenance</summary><p className="detail-note">Kept from the current estimate for reference. You cannot edit this formula here.</p><pre className="record-json">{fieldValue(values.sourceFormula ?? override?.sourceFormula)}</pre></details> : null}
  </>;
}

function Preview({ preview, current }: { preview: EditingPreview; current: boolean }) {
  const c = preview.calculation;
  return <section className="editing-preview" aria-label="Calculation preview"><h3>{current ? "Proposed calculation" : "Previous preview (update needed)"}</h3>
    {!current ? <p className="editing-notice">You changed inputs or phase allocations. Click Validate calculation again before saving.</p> : null}
    <div className="editing-total-strip" data-tour="estimate-preview" role="group" aria-label="Proposed effort totals"><div><span>Expected · h</span><strong>{displayHours(c.expectedEffortHours)}</strong></div><div><span>Contingency · h</span><strong>{displayHours(c.contingencyHours)}</strong></div><div><span>Buffer · h</span><strong>{displayHours(c.commercialBufferHours)}</strong></div><div><span>Quoted · h</span><strong>{displayHours(c.quotedEffortHours)}</strong></div></div>
    {c.warnings.length ? <ul className="editing-notice">{c.warnings.map((warning, index) => <li key={`${warning.code}-${index}`}><CalculationWarning warning={warning} /></li>)}</ul> : null}
    {typeof c.trace.machineTimeHours === "string" && c.trace.machineTimeHours !== "0.000000" ? <p className="detail-note">Machine time (for reference only): {displayHours(c.trace.machineTimeHours)} h. Not included in effort totals.</p> : null}
    {preview.issues.length ? <ul className="editing-error" role="alert">{preview.issues.map((issue, index) => <li key={`${issue.code}-${index}`}>{plainMessage(issue.message)}</li>)}</ul> : <p className="editing-success">Allocation validation passed.</p>}
    {c.trace.engine === "component-build-up-v1" ? <div className="editing-table-scroll"><table className="detail-table" aria-label="Calculated components"><thead><tr><th scope="col">Component</th><th scope="col">Measure</th><th scope="col" className="numeric">Person-hours</th></tr></thead><tbody>{c.components.map(component => <tr key={component.componentKey}><th scope="row">{component.label}</th><td>{component.metricCategory === "EXPECTED" ? "Expected effort" : "Contingency"}</td><td className="numeric">{displayHours(component.hours)}</td></tr>)}</tbody></table></div> : null}
    <div className="editing-table-scroll"><table className="detail-table"><thead><tr><th scope="col">Allocation target</th><th scope="col" className="numeric">Total · h</th><th scope="col" className="numeric">Allocated · h</th><th scope="col" className="numeric">Unallocated · h</th></tr></thead><tbody>{preview.allocationSummary.map(row => <tr key={row.target}><th scope="row">{allocationTargetName(row.target)}</th><td className="numeric">{displayHours(row.totalHours)}</td><td className="numeric">{displayHours(row.allocatedHours)}</td><td className="numeric">{displayHours(row.unallocatedHours)}</td></tr>)}</tbody></table></div>
    <details className="editing-advanced"><summary>Proposed breakdown and calculation details</summary><table className="detail-table"><thead><tr><th scope="col">Component</th><th scope="col" className="numeric">Hours</th><th scope="col">Source</th></tr></thead><tbody>{c.components.map(component => <tr key={component.componentKey}><td>{component.label}</td><td className="numeric">{displayHours(component.hours)}</td><td>{codeWords(component.sourceKind)}{component.overrideReason ? <small>{component.overrideReason}</small> : null}</td></tr>)}</tbody></table><pre className="record-json">{JSON.stringify(c.trace, null, 2)}</pre></details>
  </section>;
}

function initialEstimateDraft(snapshot: EditingSnapshot, item: EditingScopeItem): EditingEstimateValues {
  if (item.estimate) return estimateDraft(item.estimate.values);
  const calculatorId = defaultCalculatorId(snapshot);
  const model = snapshot.models.find(model => model.id === calculatorId);
  if (!model) return estimateDraft(emptyEstimate);
  const row = autoAllocation(snapshot, model);
  return { modelVersionId: model.id, inputsJson: defaultInputs(model, item.values.contractType), lookupSetVersionIds: [...model.lookupSetVersionIds], allocations: row ? [row] : [] };
}

// Allocation-only edits keep the calculation preview usable as the hours basis.
function calculationKey({ modelVersionId, inputsJson, lookupSetVersionIds }: EditingEstimateValues) {
  return JSON.stringify([modelVersionId, inputsJson, lookupSetVersionIds]);
}

export function EstimateEditor({ snapshot: initial, item: initialItem, changeSetId, onClose, onSaved }: {
  snapshot: EditingSnapshot; item: EditingScopeItem; changeSetId: string; onClose: () => void; onSaved: (result: EditingMutationResult) => void;
}) {
  const numeric = useNumericValidation();
  const adapter = useMemo(() => createEstimateDraftAdapter(initialEstimateDraft), []);
  const lifecycle = useDraftLifecycle({ adapter, initialSnapshot: initial, initialBase: initialItem });
  const { snapshot, base: item, openedDraft, draft, revisionGeneration, reloading, loadError, baseValues, dirty, openedDirty, setDraft } = lifecycle;
  const [follow, setFollow] = useState(!initialItem.estimate && openedDraft.allocations.length === 1);
  const rowKeys = useEditorRowKeys(draft.allocations.length);
  const form = useRef<HTMLFormElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  // The values the latest preview request actually sent (the Legacy PSP follow re-run sends an updated draft).
  const [previewSubmitted, setPreviewSubmitted] = useState<EditingEstimateValues | undefined>(undefined);
  const previewRegion = useRef<HTMLDivElement>(null);
  const formId = useId(), footerNoteId = useId();
  const [announcement, setAnnouncement] = useState("");
  const allocationNoteId = useId();
  const base = item.estimate, model = snapshot.models.find(model => model.id === draft.modelVersionId);
  const save = useEditingSave(snapshot.project.id, onSaved);
  const existingNotice = base ? legacyInputNotice(snapshot.models.find(row => row.id === base.values.modelVersionId)?.familyKey, base.values.inputsJson) : null;
  const inputBlocked = model?.familyKey === "legacy_psp" && (legacyInputGuard(draft.inputsJson) !== null || numericSizeError(draft.inputsJson.sizeOrDirectHours, baseValues.inputsJson.sizeOrDirectHours) !== null);
  const fingerprint = JSON.stringify(draft);
  const preview = useMutation({ mutationFn: async (values: EditingEstimateValues) => {
    const request = (proposal: EditingEstimateValues) => editingCommand<EditingPreview>(snapshot.project.id, { action: "estimate.preview", scopeItemId: item.id,
      ...(base ? { estimateId: base.id, baseRevisionId: base.revisionId } : {}),
      values: { ...proposal, ...(base && !hasChanges({ allocations: baseValues.allocations }, { allocations: proposal.allocations }) ? { allocations: undefined } : {}) } });
    setPreviewSubmitted(values);
    let result = await request(values);
    const followed = (model?.familyKey !== "direct_hours" && !!model) ? followPreviewDraft(values, follow, result.calculation.expectedEffortHours) : null;
    if (followed) { values = followed; setPreviewSubmitted(followed); setDraft(followed); result = await request(followed); }
    return { fingerprint: JSON.stringify(values), calculationKey: calculationKey(values), result };
  }, onSuccess: data => setAnnouncement(`Preview ready. Expected ${displayHours(data.result.calculation.expectedEffortHours)} h, quoted ${displayHours(data.result.calculation.quotedEffortHours)} h. ${data.result.valid ? "Allocation validation passed." : `${data.result.issues.length} allocation issues.`}`) });
  useEffect(() => {
    if (preview.data) {
      // The results come into view (D-134). When the whole preview is taller than the visible body (a very short
      // window), its totals go to the top instead, so they are never left below the fixed footer (WCAG 2.4.11).
      const region = previewRegion.current, scroller = region?.closest<HTMLElement>(".editing-dialog-body");
      const totals = region?.querySelector<HTMLElement>('[data-tour="estimate-preview"]');
      const fits = !region || !scroller || region.offsetHeight <= scroller.clientHeight;
      (fits ? region : totals ?? region)?.scrollIntoView({ block: fits ? "nearest" : "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
      if (document.activeElement === document.body) previewButton.current?.focus({ preventScroll: true });
    }
  }, [preview.data]);
  const previewCurrent = preview.data?.fingerprint === fingerprint;
  const conflict = lifecycle.conflict(save.error, preview.error);
  const conflictError = conflict.error;
  const busy = save.busy || preview.isPending || reloading;
  const set = <K extends keyof EditingEstimateValues>(key: K, value: EditingEstimateValues[K]) => setDraft(current => {
    const next = { ...current, [key]: value };
    if (key === "inputsJson" && follow && model?.familyKey === "direct_hours" && next.allocations.length === 1)
      next.allocations = [{ ...next.allocations[0]!, hours: directFollowHours(next.inputsJson.directEffortHours, next.allocations[0]!.hours) }];
    return next;
  });
  const chooseModel = (id: string) => {
    const next = snapshot.models.find(model => model.id === id);
    if (!next) return;
    const inputsJson = model?.id === next.id || (!next.configuredDefinition && model?.familyKey === next.familyKey) ? draft.inputsJson : defaultInputs(next, base ? null : item.values.contractType);
    let allocations = draft.allocations;
    const row = autoAllocation(snapshot, next);
    if (model?.id !== next.id && (model?.configuredDefinition || next.configuredDefinition)) {
      allocations = []; setFollow(false); rowKeys.reset(0);
    } else if (follow) {
      if (!row) setFollow(false);
      allocations = row ? [{ ...(draft.allocations[0] ?? row), allocationTargetKey: row.allocationTargetKey, hours: next.familyKey === "direct_hours" ? directFollowHours(inputsJson.directEffortHours, "0") : "0" }] : [];
      rowKeys.reset(allocations.length);
    } else if (!base && !draft.modelVersionId && !allocations.length && row) {
      allocations = [row]; setFollow(true); rowKeys.reset(1);
    }
    setDraft({ ...draft, modelVersionId: id, lookupSetVersionIds: [...next.lookupSetVersionIds], inputsJson, allocations });
    preview.reset();
  };
  const rebase = (reapply: boolean) => lifecycle.rebase(reapply ? "reapply" : "reload", ({ nextDraft }) => {
    setFollow(false);
    rowKeys.reset(nextDraft.allocations.length);
    save.reset();
    preview.reset();
  });
  const updateAllocation = (index: number, patch: Partial<EditingAllocation>) => set("allocations", draft.allocations.map((row, i) => index === i ? { ...row, ...patch } : row));
  const targets = model?.allocationTargets.filter(target => target.policy !== "NONE") ?? [];
  const draftCalculationKey = calculationKey(draft);
  const matchingPreview = preview.data?.calculationKey === draftCalculationKey ? preview.data.result.calculation : null;
  const matchingBase = base && calculationKey(baseValues) === draftCalculationKey ? base : null;
  const directHours = model?.familyKey === "direct_hours" && !model.configuredDefinition
    ? directFollowHours(draft.inputsJson.directEffortHours, "") || null : null;
  const expected = matchingPreview?.expectedEffortHours ?? matchingBase?.expectedEffortHours ?? directHours;
  const expectedHours = expected === null ? null : decimal(expected).toFixed();
  const contingencyHours = matchingPreview?.contingencyHours ?? matchingBase?.contingencyHours ?? (directHours !== null ? "0" : null);
  const targetMap = new Map(targets.map(target => [target.key, target]));
  const expectedRows = draft.allocations.filter(row => targetMap.get(row.allocationTargetKey)?.metricCategory === "EXPECTED");
  const balance = allocationBalance(expectedRows.map(row => row.hours), expectedHours);
  const overBy = balance?.remaining && decimal(balance.remaining).lt(0) ? decimal(balance.remaining).abs().toFixed() : null;
  const targetBalances = new Map(targets.map(target => {
    const hours = target.metricCategory === "EXPECTED" ? expectedHours : contingencyHours;
    const rows = draft.allocations.filter(row => row.allocationTargetKey === target.key);
    return [target.key, allocationBalance(rows.map(row => row.hours), hours)] as const;
  }));
  const fillHours = (row: EditingAllocation) => {
    const remaining = targetBalances.get(row.allocationTargetKey)?.remaining;
    if (!remaining || !decimal(remaining).gt(0)) return null;
    const amount = decimal(row.hours || "0").plus(remaining).toFixed();
    return amount.split(".")[0]!.length <= 12 ? amount : null;
  };
  const canSplit = expectedHours !== null && expectedRows.length === draft.allocations.length && expectedRows.length > 1
    && new Set(expectedRows.map(row => row.allocationTargetKey)).size === 1
    && new Set(expectedRows.map(row => row.phaseId)).size === expectedRows.length
    && expectedRows.every(row => snapshot.phases.some(phase => phase.isCurrent && phase.revisionId === row.phaseRevisionId));
  const phaseLabels = phaseOptionLabels(snapshot.phases);
  const footerNote = conflictError ? "Resolve the conflict above before continuing." : busy ? preview.isPending ? "Calculating…" : reloading ? "Refreshing editing data…" : "Saving…"
    : !model?.editable ? "Choose an available calculator to edit this estimate." : numeric.invalid || inputBlocked ? "Correct the highlighted entries."
    : !dirty ? "No changes to save." : !previewCurrent ? preview.data ? "Inputs changed. Click Validate calculation (Shift+Enter) before saving." : "Click Validate calculation (Shift+Enter) before saving."
    : !preview.data?.result.valid ? "Preview found allocation issues. Check Proposed calculation below."
    : `Preview current: expected ${displayHours(preview.data.result.calculation.expectedEffortHours)} h · quoted ${displayHours(preview.data.result.calculation.quotedEffortHours)} h.`;
  return <EditorModal size="standard" footerNote={<span id={footerNoteId}>{footerNote}</span>} footerAnnouncement={announcement}
    secondaryActions={<button data-editor-preview="" aria-keyshortcuts="Shift+Enter" title="Validate calculation (Shift+Enter)" ref={previewButton} type="button" className="tool-button" aria-describedby={footerNoteId} disabled={numeric.invalid || busy || inputBlocked || !model?.editable || !!conflictError} onClick={() => { if (form.current?.reportValidity()) { setAnnouncement(""); preview.mutate(structuredClone(draft)); } }}>{preview.isPending ? "Calculating…" : "Validate calculation"}</button>}
    primaryAction={<button data-editor-primary="" aria-keyshortcuts="Enter" title="Save estimate (Enter)" type="submit" form={formId} aria-describedby={footerNoteId} className="tool-button primary-action" disabled={numeric.invalid || busy || inputBlocked || !dirty || !previewCurrent || !preview.data?.result.valid || !model?.editable || !!conflictError}>{save.busy ? "Saving…" : "Save estimate"}</button>}
    title={base ? "Edit estimate" : "Create estimate"} dirty={openedDirty} busy={busy} busyLabel={preview.isPending ? "Calculating…" : reloading ? "Refreshing editing data…" : "Saving…"} onClose={onClose}>
    <p className="editing-context">{item.values.title}{base ? null : " · no estimate yet"}</p>
    {base && <details><summary>Technical details</summary><p className="detail-note">Estimate revision {base.revisionNumber}</p></details>}
    {existingNotice ? <p className="editing-notice">{existingNotice}</p> : null}
    <NumericValidationContext.Provider value={numeric.report}><EditorValidation sources={[{ error: preview.error, submitted: previewSubmitted ?? preview.variables }, { error: save.error, submitted: save.submittedValues }]} draft={draft}><form id={formId} ref={form} onSubmit={event => { event.preventDefault(); if (busy || !dirty || conflictError || numeric.invalid || inputBlocked || !previewCurrent || !preview.data?.result.valid || !model?.editable) return;
      save.save(base ? { action: "estimate.revise", changeSetId, estimateId: base.id, baseRevisionId: base.revisionId, patch: lifecycle.patch() }
        : { action: "estimate.create", changeSetId, scopeItemId: item.id, values: draft }); }}>
      <fieldset className="editing-fields-reset" disabled={busy || !!conflictError}>
        <EditSection title="Calculator"><Field width="select-lg" path={["modelVersionId"]} helpKey="calculatorVersion" label="Calculator version" help="Switching calculators creates a new version of this estimate when you save. Existing baselines keep their original calculation.">
          <select required value={draft.modelVersionId} onChange={event => chooseModel(event.target.value)}><option value="">Choose a calculator</option>{snapshot.models.filter(row => row.editable || row.id === draft.modelVersionId).map(row => <option key={row.id} value={row.id} disabled={!row.editable}>{row.name} · {row.version}{row.editable ? "" : " · historical / read only"}</option>)}</select></Field>
          {base && draft.modelVersionId !== base.values.modelVersionId ? <p className="editing-notice">You switched calculators. Check all inputs, phase allocations and the new calculation details before saving.</p> : null}
          {model && !model.editable ? <p className="editing-notice">This older calculator is read-only so you can inspect past numbers. Choose an available calculator to update this estimate.</p> : null}
        </EditSection>
        {model?.editable ? <><CalculatorInputs autoFocusFirst={!base && !!openedDraft.modelVersionId && draft.modelVersionId === openedDraft.modelVersionId} key={`${model.id}:${base?.revisionId ?? "new"}:${revisionGeneration}`} preservedValues={baseValues.inputsJson} model={model} originalType={base?.values.inputsJson.workPackageType} values={draft.inputsJson} onChange={value => set("inputsJson", value)} />
          <EditSection title="Manual phase allocations" noteId={allocationNoteId} note="Enter hours or a percentage of expected hours (up to 6 decimal places for hours). Only the hours are saved, so they stay fixed later. Click Allocate remaining to fill in leftover hours, or enter 0 for a zero-hour row.">
            <ValidationGroup label="Phase allocations" path={["allocations"]}>{draft.allocations.length ? <div className="editing-column-headings editing-allocation-headings" aria-hidden="true"><span>Target<RequiredMarker /></span><span>Phase<RequiredMarker /></span><span>Hours<RequiredMarker /></span></div> : null}{draft.allocations.map((row, index) => <ValidationGroup key={rowKeys.keys[index]} label={`Allocation ${index + 1}`} path={["allocations", index]}><div className="editing-allocation-row">
              <Field path={["allocations", index, "allocationTargetKey"]} hideLabel helpKey="allocationTarget" label={`Allocation ${index + 1} target`}><select required value={row.allocationTargetKey} onChange={event => updateAllocation(index, { allocationTargetKey: event.target.value })}>
                {!targets.some(target => target.key === row.allocationTargetKey) ? <option value={row.allocationTargetKey}>{allocationTargetName(row.allocationTargetKey)} · choose supported target</option> : null}{targets.map(target => <option key={target.key} value={target.key}>{allocationTargetName(target.key)}{target.policy === "REQUIRED" ? " · required" : ""}</option>)}</select></Field>
              <Field path={["allocations", index, "phaseRevisionId"]} aliases={[["allocations", index, "phaseId"]]} hideLabel helpKey="allocationPhase" label={`Allocation ${index + 1} phase`}><select required value={row.phaseRevisionId} onChange={event => { const phase = snapshot.phases.find(phase => phase.revisionId === event.target.value); if (phase) updateAllocation(index, { phaseId: phase.id, phaseRevisionId: phase.revisionId }); }}>
                <option value="">Choose phase</option>{snapshot.phases.filter(phase => phase.isCurrent || row.phaseRevisionId === phase.revisionId).map(phase => <option key={phase.revisionId} value={phase.revisionId}>{phaseLabels.get(phase.revisionId)}</option>)}</select></Field>
              <AllocationAmounts key={expectedHours} index={index} hours={row.hours} expected={expectedHours} remaining={fillHours(row)}
                noteId={allocationNoteId} onHoursChange={hours => { setFollow(false); updateAllocation(index, { hours }); }} />
              <button type="button" className="text-action" aria-label={`Remove allocation ${index + 1}`} onClick={event => { setFollow(keepsAllocationFollow(follow, "remove")); focusAfterRowRemoval(event.currentTarget, ".editing-allocation-row", index); rowKeys.remove(index); set("allocations", draft.allocations.filter((_, i) => i !== index).map((allocation, sortOrder) => ({ ...allocation, sortOrder }))); }}>Remove</button>
            </div></ValidationGroup>)}
            <div className="editing-actions"><button type="button" className="tool-button" disabled={!targets.length || !snapshot.phases.some(phase => phase.isCurrent)} onClick={() => { setFollow(!base && !draft.allocations.length); rowKeys.append(); const phase = snapshot.phases.find(phase => phase.isCurrent)!;
              set("allocations", [...draft.allocations, { allocationTargetKey: (draft.allocations.length ? targets[0] : targets.find(target => target.policy === "REQUIRED") ?? targets[0])!.key, phaseId: phase.id, phaseRevisionId: phase.revisionId, hours: !base && !draft.allocations.length && model?.familyKey === "direct_hours" ? directFollowHours(draft.inputsJson.directEffortHours, "0") : "0", sortOrder: draft.allocations.length }]); }}>Add allocation</button>
              {canSplit ? <button type="button" className="tool-button" onClick={() => {
                const split = splitAllocationEvenly(expectedHours, draft.allocations.length);
                setFollow(false);
                set("allocations", draft.allocations.map((row, index) => ({ ...row, hours: split[index]! })));
              }}>Split evenly</button> : null}
            </div>
            <p className="detail-note" aria-live="polite">Allocated: {balance ? `${balance.allocated} h` : "—"} · Expected: {expectedHours === null ? "—" : `${expectedHours} h`} · {overBy ? `Over-allocated by ${overBy} h` : `Remaining: ${balance?.remaining == null ? "—" : `${balance.remaining} h`}`}</p>
            {expectedHours === null ? <p className="detail-note">Click Validate calculation first to see expected hours and enter percentages.</p> : null}
            </ValidationGroup>{!snapshot.phases.some(phase => phase.isCurrent) ? <p className="editing-notice">No phases exist yet. Open Phases in the toolbar to add a phase before splitting hours here.</p> : null}
          </EditSection></> : null}
      </fieldset>
      <EditorError error={preview.error} /><EditorError error={save.error} />{!conflictError?.currentSnapshot ? <EditorError error={loadError} /> : null}
      {conflictError ? <ConflictPanel modelFamilies={new Map(snapshot.models.map(model => [model.id, model.familyKey]))} error={conflictError} reloadError={loadError} original={baseValues} proposed={draft} current={conflict.values} creating={conflict.creating} onReload={() => void rebase(false)} onReapply={() => void rebase(true)} busy={reloading}
        reapplyNote={draft.modelVersionId !== base?.values.modelVersionId ? "You switched calculators, so reapplying keeps all your new inputs and reference tables. Review the preview before saving." : model?.familyKey === "pert"
          ? "PERT lines are reapplied as a whole list. If both you and someone else edited the lines, copy your line edits before reloading. Phase allocations are also reapplied as a whole list."
          : "Each calculation input is checked on its own. If you changed phase allocations, your whole allocation list is reapplied."} /> : null}
      {preview.data ? <div ref={previewRegion}><Preview preview={preview.data.result} current={previewCurrent} /></div> : null}

    </form></EditorValidation></NumericValidationContext.Provider>
  </EditorModal>;
}
