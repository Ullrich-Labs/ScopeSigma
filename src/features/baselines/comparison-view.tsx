"use client";
import { contractTypeLabel } from "@/shared/enumerations";
import { PRODUCT_FILE_PREFIX } from "@/shared/product-name";
import { countLabel, uniqueLabels } from "@/shared/display-text";
import { customerMetrics } from "@/shared/plain-language";
import { plainFieldValue, changesOverlapNote, ownLabel, commercialModeLabel, plainLabel, reasonLabel, tagsOverlapNote } from "@/shared/plain-language";
import { branchLabel, branchScopeIds, retypeLabel, phaseAnnotationLabels, resourceDemandNote, resourceLabels, summaryPresentations, scopeSearchText, componentSearchText, changeContextSearchText, resourceSearchText } from "./presentation";

import { phaseResolutionText as phaseResolutionLabel } from "@/shared/plain-language";
import { renderResourceCsv } from "@/domain/delta/resource-csv";

import { useDeferredValue, useMemo, useState } from "react";
import { Search } from "lucide-react";
import type { BaselineComparison, BaselineScopeItem, DeltaSummary, ScopeItemDelta } from "@/contracts/baseline-delta";
import type { WorkspacePhase } from "@/contracts/scope-workspace";
import { renderBaselineReport } from "@/domain/delta/baseline-report";
import { isBranch, isWorkPackage, retypeMark, workPackageAmounts } from "@/domain/delta/branch-rows";
import { phaseDurationLabel } from "@/features/editing/phase-duration";
import { SavedState } from "@/features/shell/saved-state";
import { formatBaselineHours as formatHours } from "@/features/baselines/format-baseline";
import { DeltaNumber, PagedTable, readable, zeroAmount, type LedgerSelection } from "./comparison-ledger";

const tabs = ["Summary", "Work packages", "Components", "Phases", "Resources", "Change Sets"] as const;
type Tab = typeof tabs[number];
type Group = keyof BaselineComparison["summaries"];
const groups: Array<{ key: Group; label: string }> = [
  { key: "drivers", label: "Change by type" }, { key: "hierarchy", label: "Hierarchy branch" },
  { key: "disciplines", label: "Department/Expertise" }, { key: "machines", label: "Machine" },
  { key: "tags", label: "Tags (overlapping)" }, { key: "profiles", label: "Calculator profile" },
  { key: "changeSets", label: "Changes (overlapping)" },
];
const metrics = customerMetrics;

function Paths({ item }: { item: ScopeItemDelta }) {
  return <div className="delta-paths"><small><strong>A:</strong> {item.beforePath ?? "Absent"}</small><small><strong>B:</strong> {item.afterPath ?? "Absent"}</small></div>;
}

export function HistoricalBasis({ item, side }: { item: BaselineScopeItem | null; side: "A" | "B" }) {
  return <article className="delta-basis-side"><h3 className="delta-basis-heading">Baseline {side}</h3>{item ? <>
    {item.nodeType === "GROUP" && <p className="muted">This item is a group in baseline {side}.</p>}
    <dl className="detail-list">{item.nodeType === "WORK_PACKAGE" ? <div><dt>Contract type</dt><dd>{contractTypeLabel(item.contractType)}</dd></div> : null}<div><dt>Department/Expertise / status</dt><dd>{item.discipline ?? "Unassigned"} · {item.status ?? "Unassigned"}</dd></div>
      <div><dt>Tags</dt><dd>{item.tags.length ? item.tags.map(tag => `${tag.category}: ${tag.name}`).join(" · ") : "Unassigned"}</dd></div>
      <div><dt>Dimensions</dt><dd>{item.dimensions.length ? item.dimensions.map(value => `${value.name}: ${value.label}`).join(" · ") : "Unassigned"}</dd></div>
      <div><dt>Calculation method</dt><dd>{item.estimate ? <>{item.estimate.modelName}<small>{plainLabel(item.estimate.modelFamilyKey)} · {item.estimate.modelVersion}</small></> : "No estimate"}</dd></div>
      {item.estimate && <><div><dt>Saved reference values</dt><dd>{item.estimate.lookups.length ? item.estimate.lookups.map(lookup => <small key={lookup.id}>{lookup.name} · {lookup.version}</small>) : "No lookups"}</dd></div>
        <div><dt>Commercial mode</dt><dd>{typeof item.estimate.inputs.commercialMode === "string" ? commercialModeLabel(item.estimate.inputs.commercialMode, item.estimate.modelFamilyKey) : "Not set"}</dd></div><div><dt>Override</dt><dd>{item.estimate.overrideSummary ?? "No override"}</dd></div></>}
    </dl>
    {item.estimate && <><details><summary>Technical details: inputs in {side}</summary><pre className="record-json">{JSON.stringify(item.estimate.inputs, null, 2)}</pre></details>
      <details><summary>Technical details: estimate in {side}</summary><dl className="detail-list"><div><dt>Estimate</dt><dd className="stable-id">{item.estimate.id}</dd></div>
        <div><dt>Estimate revision {item.estimate.revisionNumber}</dt><dd className="stable-id">{item.estimate.revisionId}</dd></div>
        <div><dt>Model version</dt><dd className="stable-id">{item.estimate.modelVersionId}</dd></div>{item.estimate.lookups.map(lookup => <div key={lookup.id}><dt>{lookup.name} · reference version ID</dt><dd className="stable-id">{lookup.id}</dd></div>)}</dl></details></>}
  </> : <p className="muted">This work package was not in this baseline.</p>}</article>;
}

export function PhaseVersion({ phase }: { phase: WorkspacePhase | null }) {
  if (!phase) return <span className="muted">Absent</span>;
  const duration = phaseDurationLabel(phase.workingDurationMinutes);
  return <><strong>{phase.code ? `${phase.code} · ` : ""}{phase.name}</strong>
    <small>{phase.startDate ?? "No start date"} → {phase.finishDate ?? "No finish date"}</small>
    <small title={phase.workingDurationMinutes && /\.[0-9]*[1-9]/.test(phase.workingDurationMinutes) ? `Recorded duration: ${duration}` : undefined}>{duration}</small>
    <small>{phase.calendarName ?? "No calendar"}</small>
    <details><summary>Technical details</summary><small>Phase revision {phase.revisionNumber}</small><span className="stable-id">{phase.revisionId}</span></details></>;
}

/** Export ▾ → Download comparison report (.md): the unchanged Markdown evidence file. */
export function downloadComparisonReport(comparison: BaselineComparison) {
  const blob = new Blob([renderBaselineReport(comparison)], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${comparison.project.code.replace(/[^a-zA-Z0-9_-]/g, "_")}-baseline-delta-${comparison.baselineA.snapshotSequence}-${comparison.baselineB.snapshotSequence}-${comparison.metric.toLowerCase()}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Export ▾ → Download resource CSV: the unchanged resource-demand file. */
export function downloadResourceCsv(comparison: BaselineComparison) {
  const url = URL.createObjectURL(new Blob([renderResourceCsv(comparison)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a"); link.href = url; link.download = `${PRODUCT_FILE_PREFIX}-resource-demand.csv`; link.click(); URL.revokeObjectURL(url);
}

/** The customer report page for the selected direction and metric (ADR-055; opened in a new tab). */
export function customerReportHref(comparison: BaselineComparison) {
  return `/projects/${comparison.project.id}/baselines/report?${new URLSearchParams({ a: comparison.baselineA.id, b: comparison.baselineB.id, metric: comparison.metric })}`;
}

interface ComparisonViewProps {
  comparison: BaselineComparison; initialTab?: Tab; initialGroup?: Group; initialBranch?: string; initialSearch?: string; initialChangedOnly?: boolean;
  /** Shows a summary's exact contributions in the details pane (bound there to project, A, B, metric and selection). */
  onContributions: (selection: LedgerSelection) => void;
}
export function ComparisonView(props: ComparisonViewProps) {
  return <ComparisonContents key={`${props.comparison.baselineA.id}/${props.comparison.baselineB.id}/${props.comparison.metric}`} {...props} />;
}

function ComparisonContents({ comparison: c, initialTab = "Summary", initialGroup = "drivers", initialBranch = "", initialSearch = "", initialChangedOnly = true, onContributions: setSelection }: ComparisonViewProps) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [group, setGroup] = useState<Group>(initialGroup);
  const [search, setSearch] = useState(initialSearch);
  const [changedOnly, setChangedOnly] = useState(initialChangedOnly);
  const [branch, setBranch] = useState(initialBranch);
  const query = useDeferredValue(search.trim().toLocaleLowerCase());
  const items = useMemo(() => new Map(c.items.map(item => [item.scopeItemId, item])), [c.items]);
  const workPackageRows = useMemo(() => {
    // Index own contributions once, so preparing rows stays linear in items and ledger legs.
    const ownLegs = new Map<string, BaselineComparison["legs"]>();
    for (const leg of c.legs) {
      if (!ownLegs.has(leg.scopeItemId)) ownLegs.set(leg.scopeItemId, []);
      ownLegs.get(leg.scopeItemId)!.push(leg);
    }
    return c.items.filter(isWorkPackage).map(item => ({ item, amounts: workPackageAmounts(item, ownLegs.get(item.scopeItemId) ?? []) }));
  }, [c.items, c.legs]);
  const branchIds = useMemo(() => branch ? branchScopeIds(c.legs, branch, c.items) : null, [branch, c.legs, c.items]);
  const displays = useMemo(() => summaryPresentations(c), [c]);
  const labelFor = (row: DeltaSummary) => displays.get(row)?.label ?? row.label;
  const noteFor = (row: DeltaSummary) => displays.get(row)?.note;
  const summaryMatches = (row: DeltaSummary) => matching(displays.get(row)?.search ?? `${row.label} ${row.note ?? ""}`);
  const branchItems = c.items.filter(isBranch);
  const matching = (text: string) => !query || text.toLocaleLowerCase().includes(query);
  const scopeMatches = (item: ScopeItemDelta) => matching(scopeSearchText(item));
  const scopeChanged = (item: ScopeItemDelta) => item.classifications.some(value => value !== "UNCHANGED") || item.estimateChanges.length > 0 || !zeroAmount(item.delta);
  const workPackages = workPackageRows.filter(({ item }) => (!branchIds || branchIds.has(item.scopeItemId)) && scopeMatches(item) && (!changedOnly || scopeChanged(item)));
  const summaries = c.summaries[group].filter(row => summaryMatches(row) && (!changedOnly || !zeroAmount(row.delta)));
  const components = c.components.filter(row => (!branchIds || branchIds.has(row.scopeItemId)) && (!changedOnly || row.classification !== "UNCHANGED" || row.causes.length > 0)
    && (matching(componentSearchText(row)) || (!!items.get(row.scopeItemId) && scopeMatches(items.get(row.scopeItemId)!))));
  const phaseSummaries = c.phaseLedger.summaries.filter(row => summaryMatches(row) && (!changedOnly || !zeroAmount(row.delta)));
  const phaseChanges = c.phaseChanges.filter(row => matching(`${row.before?.name ?? ""} ${row.after?.name ?? ""} ${row.before?.code ?? ""} ${row.after?.code ?? ""} ${row.classification} ${plainLabel(row.classification)}`) && (!changedOnly || row.classification !== "UNCHANGED"));
  const phaseAnnotations = useMemo(() => phaseAnnotationLabels(c), [c]);
  const annotation = (text: string) => phaseAnnotations.get(text)?.label ?? text;
  const technicalAnnotation = (text: string) => phaseAnnotations.get(text)?.technical ?? text;
  const resourceNames = useMemo(() => resourceLabels(c), [c]);
  const resources = c.resourceLedger.summaries.filter(row => matching(resourceSearchText(row, resourceNames.get(row.id)!, phaseAnnotations)) && (!changedOnly || !zeroAmount(row.deltaUnits) || row.deltaHours === null || !zeroAmount(row.deltaHours) || row.qualitativeCount > 0 || row.beforePhaseAnnotations.join(";") !== row.afterPhaseAnnotations.join(";") || row.realChangeHours === null || !zeroAmount(row.realChangeHours)));
  const context = c.changeContext.filter(row => matching(changeContextSearchText(row)));
  const pageKey = `${tab}/${group}/${query}/${changedOnly}/${branch}`;
  const openSummary = (row: DeltaSummary, kind: "effort" | "phase" = "effort") => setSelection({ kind, title: `Contributions: ${labelFor(row)}`, legIds: row.legIds, expected: row.delta,
    note: noteFor(row), savedState: displays.get(row)?.savedState });
  const summaryTable = (rows: DeltaSummary[], caption: string, kind: "effort" | "phase" = "effort") => <PagedTable key={`${pageKey}/${caption}`} rows={rows} caption={caption} rowKey={row => row.id} numericColumns={[1, 2, 3]}
    headings={["Summary / exact contributions", "A · h", "B · h", "Delta · h"]} render={row => {
      const savedState = displays.get(row)?.savedState;
      const stateId = savedState === undefined ? undefined : `contribution-state-${row.id}`;
      return <>
        <td><button className="text-action delta-drill" aria-describedby={stateId} onClick={() => openSummary(row, kind)}>{labelFor(row)}</button>
          {savedState !== undefined && <span id={stateId}><SavedState sequence={savedState} /></span>}
          {row.mode === "NON_ADDITIVE" && <small className="delta-non-additive">{plainLabel("NON_ADDITIVE")}</small>}{noteFor(row) && <small>{noteFor(row)}</small>}</td>
        <td className="numeric">{formatHours(row.before)}</td><td className="numeric">{formatHours(row.after)}</td><td className="numeric"><DeltaNumber value={row.delta} /></td>
      </>;
    }} />;

  return <section className="delta-comparison" aria-label="Baseline comparison">
    {/* The metric is named in the toolbar and the status bar; the comparison keeps a heading for its structure. */}
    <h2 className="sr-only">{ownLabel(metrics, c.metric) ?? c.metric} comparison</h2>
    <div role="tablist" aria-label="Comparison views" className="delta-tabs">{tabs.map((name, index) => <button key={name} role="tab" id={`comparison-tab-${index}`}
      aria-controls={`comparison-panel-${index}`} aria-selected={tab === name} tabIndex={tab === name ? 0 : -1} onClick={() => setTab(name)} onKeyDown={event => {
        let next = index;
        if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
        else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = tabs.length - 1; else return;
        event.preventDefault(); setTab(tabs[next]!); document.getElementById(`comparison-tab-${next}`)?.focus();
      }}>{name}</button>)}</div>
    <div className="delta-filters"><label className="search-box delta-search"><Search size={15} aria-hidden="true" /><span className="sr-only">Search comparison</span><input aria-label="Search comparison" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Name, code, path or change…" /></label>
      <label className="delta-checkbox"><input type="checkbox" checked={changedOnly} onChange={event => setChangedOnly(event.target.checked)} /> Changed only</label>
      {tab === "Summary" && <label className="delta-select"><span>Group comparison</span><select aria-label="Group comparison" value={group} onChange={event => setGroup(event.target.value as Group)}>{groups.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}</select></label>}
      {(tab === "Work packages" || tab === "Components") && <label className="delta-select"><span>Comparison branch</span><select aria-label="Comparison branch" value={branch} onChange={event => setBranch(event.target.value)}><option value="">All branches</option>{branchItems.map(item => <option key={item.scopeItemId} value={item.scopeItemId}>{branchLabel(item)}</option>)}</select></label>}
    </div>
    <p className="detail-note delta-filter-note">Filters only change which rows are shown below. Project totals and each summary&apos;s full breakdown stay the same.{branch && (tab === "Work packages" || tab === "Components") ? " Filtering by branch shows a work package if it was in that branch in either baseline." : ""}</p>
    <div role="tabpanel" id={`comparison-panel-${tabs.indexOf(tab)}`} aria-labelledby={`comparison-tab-${tabs.indexOf(tab)}`} className="delta-panel" tabIndex={0}>
      {tab === "Summary" && <>
        {(group === "tags" || group === "changeSets") && <p className="warning-note">{group === "tags" ? tagsOverlapNote : changesOverlapNote}</p>}
        {group === "hierarchy" && <p className="detail-note">Each group adds up the work packages inside it. Parent and child groups overlap, so do not add them together. Moving an item removes its hours from its old parent groups and adds them to its new ones.</p>}
        {group === "drivers" && <p className="detail-note">These rows add up to the total change. When one estimate changed in several ways, those changes are grouped together. Click any row to see the work packages behind it.</p>}
        {summaryTable(summaries, "Comparison summaries")}
        {group === "hierarchy" && <><h3>Group structure changes</h3><PagedTable key={`${pageKey}/structure`} rows={branchItems.filter(item => scopeMatches(item) && (!changedOnly || scopeChanged(item)))}
          caption="Group structure changes" rowKey={item => item.scopeItemId} numericColumns={[2]} headings={["Group / A and B paths", "Classifications", "Delta · h"]} render={item => <>
            <td><button className="text-action" onClick={() => setSelection({ kind: "effort", title: `Contributions: ${item.after?.title ?? item.before?.title}`, legIds: item.legIds, expected: item.delta,
              note: retypeMark(item) ? "This item is a group in one baseline and a work package in the other. The group side adds up the work packages inside it; the other side uses the work package's own estimate. Parent and child groups overlap." : "This group adds up the work packages inside it. Parent and child groups overlap." })}>{item.after?.title ?? item.before?.title}</button><Paths item={item} /></td><td>{[...item.classifications.map(readable), ...(retypeLabel(item) ? [retypeLabel(item)!] : [])].join(" · ")}</td><td className="numeric"><DeltaNumber value={item.delta} /></td>
          </>} /></>}
      </>}
      {tab === "Work packages" && <PagedTable key={pageKey} rows={workPackages} caption="Work package changes" rowKey={({ item }) => item.scopeItemId} numericColumns={[2, 3, 4]}
        headings={["Work package / A and B paths", "Changes", "A · h", "B · h", "Delta · h"]} render={({ item, amounts }) => <>
          <td><button className="text-action delta-drill" onClick={() => setSelection({ kind: "effort", title: `Contributions: ${item.after?.title ?? item.before?.title}`, legIds: amounts.legIds, expected: amounts.delta })}>{item.after?.title ?? item.before?.title}</button><Paths item={item} />
            <details><summary>Technical details</summary><span className="stable-id">{item.scopeItemId}</span></details>
            <details className="delta-basis"><summary>Estimate and marker details</summary><div className="delta-basis-grid"><HistoricalBasis item={item.before} side="A" /><HistoricalBasis item={item.after} side="B" /></div></details></td>
          <td><strong>{item.classifications.map(readable).join(" · ")}</strong>{uniqueLabels(item.estimateChanges.map(readable)).map(label => <small key={label}>{label}</small>)}
            {retypeLabel(item) && <><small>{retypeLabel(item)}</small><small>Shows this item&apos;s own estimate only. If it was a group in the other baseline, check Summary → Hierarchy branch for its group total.</small></>}
            {!retypeMark(item) && item.classifications.some(value => ["MOVED", "RENAMED", "RENUMBERED"].includes(value)) && <small className="delta-identity-note">Same work package in both baselines</small>}</td>
          <td className="numeric">{item.before?.nodeType === "GROUP" ? "Group in A" : formatHours(amounts.before)}</td><td className="numeric">{item.after?.nodeType === "GROUP" ? "Group in B" : formatHours(amounts.after)}</td><td className="numeric"><DeltaNumber value={amounts.delta} /></td>
        </>} />}
      {tab === "Components" && <PagedTable key={pageKey} rows={components} caption="Component changes" rowKey={row => row.id} numericColumns={[2, 3, 4]}
        headings={["Work package / component", "Type of change / related changes", "A · h", "B · h", "Delta · h"]} render={row => {
          const item = items.get(row.scopeItemId);
          return <><td><strong>{item?.after?.title ?? item?.before?.title}</strong><button className="text-action delta-drill" onClick={() => setSelection({ kind: "effort", title: `Contributions: ${row.label}`, legIds: row.legIds, expected: row.delta })}>{row.label}</button><small>{readable(row.classification)}</small><details><summary>Technical details</summary>{row.componentKey}</details>{item && <Paths item={item} />}</td>
            <td><strong>{readable(row.driver)}</strong>{row.causes.map(cause => <small key={cause}>{readable(cause)}</small>)}</td><td className="numeric">{formatHours(row.before)}</td><td className="numeric">{formatHours(row.after)}</td><td className="numeric"><DeltaNumber value={row.delta} /></td></>;
        }} />}
      {tab === "Phases" && <>
        <h3>Phase allocations</h3><p className="detail-note">This tracks how expected hours are split across phases. Moving hours between phases does not change total project effort. Each baseline uses the phase names and dates that were saved with it.</p>
        {c.phaseLedger.available ? summaryTable(phaseSummaries, "Phase allocation changes", "phase") : <p className="warning-note">{c.phaseLedger.reason}</p>}
        <h3>Phase revision changes</h3><PagedTable key={`${pageKey}/phases`} rows={phaseChanges} caption="Phase revision changes" rowKey={row => row.phaseId}
          headings={["Change", "Baseline A phase", "Baseline B phase"]} render={row => <><td>{readable(row.classification)}<details><summary>Technical details</summary><span className="stable-id">{row.phaseId}</span></details></td><td><PhaseVersion phase={row.before} /></td><td><PhaseVersion phase={row.after} /></td></>} />
      </>}
      {tab === "Resources" && <>
        <p>Phases in A: {phaseResolutionLabel(c.baselineA.phaseResolutionMode)} · Phases in B: {phaseResolutionLabel(c.baselineB.phaseResolutionMode)}</p>
        <p className="warning-note">{resourceDemandNote}</p><p className="detail-note">Each row shows one resource in one phase, using the dates and durations saved in A and B. Older baselines keep their saved phase details. Phases without dates stay shown as unknown.</p>
        <PagedTable key={pageKey} rows={resources} caption="Resource demand changes" rowKey={row => row.id} numericColumns={[1, 2, 3, 4, 5, 6]}
          headings={["Resource / phase", "A FTE", "B FTE", "Delta FTE", "A demand h", "B demand h", "Delta demand h"]} render={row => <>
            <td><button className="text-action delta-drill" onClick={() => setSelection({ kind: "resource", title: `Contributions: ${resourceNames.get(row.id)}`, legIds: row.legIds, expectedUnits: row.deltaUnits, expectedHours: row.deltaHours, note: resourceDemandNote })}>{resourceNames.get(row.id)}</button>
              <small>A: {row.beforePhaseAnnotations.map(annotation).join("; ") || "Absent"}</small><small>B: {row.afterPhaseAnnotations.map(annotation).join("; ") || "Absent"}</small>
              <details><summary>Technical details: phase-version calculation</summary><small>A: {row.beforePhaseAnnotations.map(technicalAnnotation).join("; ") || "Absent"}</small><small>B: {row.afterPhaseAnnotations.map(technicalAnnotation).join("; ") || "Absent"}</small><small>Legacy pinning effect bridge: {row.beforeHours ?? "Unknown"} + {row.beforePinningEffectHours ?? "Unknown"} + {row.realChangeHours ?? "Unknown"} − {row.afterPinningEffectHours ?? "Unknown"} = {row.afterHours ?? "Unknown"} h ({row.bridgeReconciled === null ? "Unknown" : row.bridgeReconciled ? "Reconciled" : "Mismatch"})</small></details>
              {row.qualitativeCount > 0 && <small>{countLabel(row.qualitativeCount, "qualitative entry", "qualitative entries")} excluded from numeric totals</small>}</td>
            <td className="numeric">{formatHours(row.beforeUnits)}</td><td className="numeric">{formatHours(row.afterUnits)}</td><td className="numeric"><DeltaNumber value={row.deltaUnits} /></td>
            <td className="numeric">{row.beforeHours === null ? "Unknown" : formatHours(row.beforeHours)}</td><td className="numeric">{row.afterHours === null ? "Unknown" : formatHours(row.afterHours)}</td><td className="numeric"><DeltaNumber value={row.deltaHours} /></td>
          </>} />
      </>}
      {tab === "Change Sets" && <>
        <p className="warning-note">{changesOverlapNote} Phase and resource changes are shown in their own tabs.</p>
        {summaryTable(c.summaries.changeSets.filter(row => summaryMatches(row) && (!changedOnly || !zeroAmount(row.delta))), "Change Set contribution context")}
        <h3>Recorded change context</h3><PagedTable key={`${pageKey}/context`} rows={context} caption="Recorded Change Sets" rowKey={row => `${row.changeSetId}/${row.sequence}/${row.scopeItemId ?? row.phaseId ?? "project"}`}
          headings={["Change Set", "Reason / explanation", "Source / affected item"]} render={row => <><td><strong>{row.code ?? "Unlabelled Change Set"}</strong><details><summary>Technical details</summary><small>Sequence {row.sequence}</small><span className="stable-id">{row.changeSetId}</span></details></td>
            <td><strong>{reasonLabel(row.reasonCode)}</strong><p>{row.internalReason}</p>{row.customerExplanation && <small>Customer explanation: {row.customerExplanation}</small>}</td>
            <td>{plainFieldValue("sourceType", row.sourceType)}<small>{row.sourceReference ? <details><summary>Technical details: source</summary>{row.sourceReference}</details> : "No source reference"}</small><small>{row.scopeItemId ? items.get(row.scopeItemId)?.after?.title ?? items.get(row.scopeItemId)?.before?.title ?? "Work package" : row.phaseId ? c.phaseChanges.find(phase => phase.phaseId === row.phaseId)?.after?.name ?? c.phaseChanges.find(phase => phase.phaseId === row.phaseId)?.before?.name ?? "Phase context" : "Project context"}</small></td></>} />
      </>}
    </div>
  </section>;
}
