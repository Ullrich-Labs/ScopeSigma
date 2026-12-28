"use client";
import { contractTypeLabel } from "@/shared/enumerations";
import { SavedState } from "@/features/shell/saved-state";
import { fullyVisibleInScrollers } from "@/features/shell/focus-after-layout";
import { legacyInputNotice } from "@/domain/calculators/legacy-input-guard";
import { countLabel } from "@/shared/display-text";
import { vocabularyChoiceLabel } from "@/shared/plain-language";
import { CalculationWarning } from "@/features/calculations/calculation-warning";
import { reasonLabel, allocationLabel, ownLabel, fieldLabel, hasTechnicalValue, plainFieldValue, plainLabel } from "@/shared/plain-language";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, CircleDot, EyeOff, Sigma, TriangleAlert } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ScopeItemDetail, ScopeWorkspace, WorkspaceItem } from "@/contracts/scope-workspace";
import { aggregateFteDemand } from "@/domain/resources/aggregate-fte";
import { PHASE_DEMAND_HOURS_PER_WORKING_DAY, resolvePhaseDemandDuration } from "@/domain/resources/demand-context";
import { formatExactHours, formatExactPercent, formatPercent, formatUnits, type DailyRow } from "@/domain/workspace/project-view";
import { formatPhaseWorkingDays, phaseDemandBasisLabel } from "@/features/editing/phase-duration";
import { isDecimalInputKey } from "@/features/editing/decimal-drafts";
import { significantDecimal } from "@/shared/decimal-text";
import { readWorkspace } from "@/features/scope/api";
import { useShortcuts } from "@/features/help/shortcuts-preference";
import { shortcutHints } from "@/features/shell/shortcuts";
import { ItemHistory } from "@/features/scope/item-history";
import { focusWithoutInteraction, interactedSince, type InteractionStamp } from "@/features/shell/user-interaction";

const tabs = ["Overview", "Calculation", "Phases", "Tags & Dimensions", "Resources", "History"] as const;
export type DetailsTab = typeof tabs[number];
const labels: Record<string, string> = {
  directEffortHours: "Direct expected effort · h", workPackageType: "Work package type", sizeOrDirectHours: "Size / direct hours",
  novelty: "Novelty", integration: "Integration", safety: "Safety", reusePercent: "Reuse · %",
  overheadHours: "Overhead · h", documentationHours: "Documentation · h", officeTestingHours: "Office testing · h",
  machineTestingHours: "Machine testing · h", riskLikelihood: "Risk likelihood", riskImpact: "Risk impact",
  commercialMode: "Commercial mode", commercialBufferRate: "Commercial buffer · %", selectedEffortOverride: "Approved effort override",
  sourceKind: "Input provenance", sourceFormula: "Source formula",
};
const readable = plainLabel;
function Value({ value, field, modelFamily }: { value: unknown; field: string; modelFamily?: string }) {
  if (value === null || value === "" || value === undefined) return <span className="muted">Not set</span>;
  if (hasTechnicalValue(value, field)) return <details><summary>Technical details: saved value</summary><pre className="record-json">{typeof value === "object" ? JSON.stringify(value, null, 2) : String(value)}</pre></details>;
  return <>{plainFieldValue(field, String(value), modelFamily)}</>;
}
/** Saved hours, minutes and plain decimal inputs show their significant digits only (#925); other values are as saved. */
function recordValue(key: string, value: unknown): unknown {
  if (typeof value !== "string" || !/^-?\d+(?:\.\d+)?$/.test(value)) return value;
  return /(?:hours|minutes)$/i.test(key) ? formatExactHours(value, false) : isDecimalInputKey(key) ? significantDecimal(value) : value;
}
function RecordTable({ values, input = false, modelFamily }: { values: Record<string, unknown>; input?: boolean; modelFamily?: string }) {
  return <dl className="detail-list">{Object.entries(values).map(([key, value]) => <div key={key}>
    <dt>{input ? ownLabel(labels, key) ?? fieldLabel(key) : fieldLabel(key)}</dt><dd><Value modelFamily={modelFamily} field={key} value={recordValue(key, value)} /></dd>
  </div>)}</dl>;
}
function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="details-section"><h3>{title}</h3>{children}</section>;
}
function ResourceTable({ resources }: { resources: WorkspaceItem["resources"] }) {
  if (!resources.length) return <p className="muted">No resource requirements added yet.</p>;
  return <div className="detail-table-wrap" data-tour="resources-read"><table className="detail-table"><caption className="sr-only">Resource requirements and assignments</caption>
    <thead><tr><th scope="col">Resource / phase</th><th scope="col">Units</th><th scope="col">Demand · h</th></tr></thead>
    <tbody>{resources.map((resource, index) => <tr key={`${resource.resourceTypeId}-${resource.phase?.revisionId ?? "qualitative"}-${index}`}>
      <td><strong>{vocabularyChoiceLabel(resource.name, resource.lifecycleState)}</strong><small>{resource.phase ? resource.phase.name : "No phase bucket"}</small>{resource.savedPhaseRevisionId !== undefined && <details><summary>Technical details</summary><p>Saved phase revision: {resource.savedPhaseRevisionId ?? "No phase"}</p><p>Effective phase revision: {resource.phase?.revisionId ?? "No phase"}</p></details>}</td>
      <td>{resource.assignmentUnits === null ? <span className="muted">Qualitative</span> : <>{formatUnits(resource.assignmentUnits)} FTE<small>{formatPercent(resource.assignmentUnits)} assignment</small></>}</td>
      <td>{resource.resourceDemandHours === null ? <span className="muted">{resource.assignmentUnits === null ? "Excluded" : "Set phase dates"}</span> : <>{formatExactHours(resource.resourceDemandHours)}<small>{phaseDemandBasisLabel(resource.phase)}</small></>}</td>
    </tr>)}</tbody></table></div>;
}

export interface PaneRequest {
  seq: number; tab?: DetailsTab; focusTab: boolean;
  /** `interactionStamp()` when the request was made: interaction after it drops the focus move (ADR-075 §5.3). */
  requestedAt?: InteractionStamp;
}

/**
 * Item or group details in the docked details pane (D-137 / ADR-075 §3; previously the modal item drawer).
 * The pane frame owns the landmark, the close button and the splitter; this component owns the item
 * header, the six tabs, the scrolling body and the fixed D-135 footer. It stays mounted across snapshot
 * refreshes of the same item, so the chosen tab and focus survive a save (keyed by item ID by its host).
 */
export function ItemDetails({ workspace, itemId, path, fullRow, hidden, phaseFiltered = false, request, onConsumed, initialTab = "Overview", onClose, onEdit, onCopy, onTabChange, editingDisabled = false, copyDisabled = false }: {
  workspace: ScopeWorkspace; itemId: string; path: string; fullRow: DailyRow; onClose: () => void; initialTab?: DetailsTab;
  /** Called once a request's tab and focus have been applied, so a later remount never replays them. */
  onConsumed: (seq: number) => void;
  /** The grid does not show this row with the current search, filters or calculator profile (ADR-075 §3.5). */
  hidden: boolean;
  /** True while a phase filter restricts grid hours so the pane headline marks its figure as whole work package (#1038). */
  phaseFiltered?: boolean;
  /** The latest open request for this item: the tab to show and whether keyboard focus moves to it. */
  request: PaneRequest | null;
  editingDisabled?: boolean;
  onCopy?: () => void;
  copyDisabled?: boolean;
  onEdit?: (kind: "scope" | "estimate" | "retire") => void;
  /** The shown tab, so an editor started from this footer returns to it after Cancel or a save (ADR-075 §4.10). */
  onTabChange?: (itemId: string, tab: DetailsTab) => void;
}) {
  const shortcutsOn = useShortcuts();
  const panel = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const tablist = useRef<HTMLDivElement>(null);
  const panelFocus = useRef<HTMLElement | null>(null);
  const [tab, setTab] = useState<DetailsTab>(request?.tab ?? initialTab);
  const [handled, setHandled] = useState(request?.seq ?? 0);
  // A new open request for the same item (a calculation cell, Enter on its row) selects its tab.
  if (request && request.seq !== handled) {
    setHandled(request.seq);
    if (request.tab) setTab(request.tab);
  }
  useEffect(() => {
    if (!request || (!request.focusTab && !request.tab)) return;
    // Enter on a row moves keyboard focus to the active tab; a pointer click keeps focus in the grid (§5.2).
    // A save's request waits for the refetched scope; if the user interacted or moved focus meanwhile (for example opened
    // the Export menu), focus stays where the user put it instead of closing that menu.
    if (request.focusTab && !interactedSince(request.requestedAt)) {
      const activeTab = tablist.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      focusWithoutInteraction(activeTab);
      // Short windows (#122, WCAG 2.4.11): the page or the pane body can leave the focused tab out of view. Bring the
      // pane to the top of the viewport, then the tab into the pane body; a no-op whenever the tab is already visible.
      if (activeTab && document.activeElement === activeTab && !fullyVisibleInScrollers(activeTab)) {
        const pane = activeTab.closest<HTMLElement>(".details-pane");
        if (pane && !fullyVisibleInScrollers(pane)) pane.scrollIntoView({ block: "start", inline: "nearest" });
        // Like selectTab: the sticky tabs go to the top of the pane body, so the panel content shows below them.
        const body = scroll.current, tabs = tablist.current;
        if (!fullyVisibleInScrollers(activeTab) && body && tabs) body.scrollTop = tabs.offsetTop;
        if (!fullyVisibleInScrollers(activeTab)) activeTab.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }
    // Each request applies once: remounting (Details toggle, Plan → Scope, project switch back) must not move
    // focus again or reopen a stale tab.
    onConsumed(request.seq);
  }, [request, onConsumed]);
  useEffect(() => { onTabChange?.(itemId, tab); }, [itemId, tab, onTabChange]);
  const itemQuery = useQuery({ queryKey: ["scope-item", workspace.project.id, workspace.sequence, itemId],
    queryFn: ({ signal }) => readWorkspace<ScopeItemDetail>(`/api/projects/${workspace.project.id}/scope/${itemId}?sequence=${workspace.sequence}`, signal) });
  useLayoutEffect(() => {
    // Replacing detail with loading/error content can remove the focused control.
    // Keep focus in the persistent panel without moving it from another control.
    if (panelFocus.current && !panelFocus.current.isConnected && document.activeElement === document.body) {
      panel.current?.focus({ preventScroll: true });
    }
  });
  const selectTab = (name: DetailsTab) => {
    setTab(name);
    // Keep the sticky tabs in place: a tab change shows the start of its panel, not the old scroll offset.
    const body = scroll.current, tabs = tablist.current;
    if (body && tabs && body.scrollTop > tabs.offsetTop) body.scrollTop = tabs.offsetTop;
  };
  const item = fullRow.item;
  const detail = itemQuery.data;
  const inputNotice = item.estimate ? legacyInputNotice(item.estimate.modelFamilyKey, item.estimate.review.inputs) : null;
  const group = item.nodeType === "GROUP";
  const byId = new Map(workspace.items.map(item => [item.id, item]));
  const descendantResources = group ? workspace.items.filter(candidate => {
    if (candidate.nodeType !== "WORK_PACKAGE") return false;
    let parent = candidate.parentId;
    while (parent) { if (parent === itemId) return true; parent = byId.get(parent)?.parentId ?? null; }
    return false;
  }).flatMap(candidate => candidate.resources) : item.resources;
  const resourceLabels = new Map(descendantResources.map(resource => [resource.resourceTypeId, vocabularyChoiceLabel(resource.name, resource.lifecycleState)]));
  const phaseLabels = new Map(descendantResources.flatMap(resource => resource.phase ? [[resource.phase.revisionId, resource.phase] as const] : []));
  const groupDemand = aggregateFteDemand(descendantResources.map(resource => ({ resourceTypeId: resource.resourceTypeId,
    phaseId: resource.phase?.id ?? null, phaseRevisionId: resource.phase?.revisionId ?? null,
    assignmentUnits: resource.assignmentUnits, workingDurationMinutes: resolvePhaseDemandDuration(resource.phase).minutes })));
  const groupResources = groupDemand.map(bucket => ({ ...bucket, name: resourceLabels.get(bucket.resourceTypeId)!, phase: phaseLabels.get(bucket.phaseRevisionId)! }));
  const estimated = group || !!item.estimate;
  const effort = (hours: string) => estimated ? `${formatExactHours(hours)} h` : "Not estimated";
  return <>
    <div className="details-pane__scroll" ref={scroll}>
      <header className="details-header">
        <p className="details-kind">{group ? <Sigma size={14} aria-hidden="true" /> : <CircleDot size={14} aria-hidden="true" />}{group ? "Group · rolled up" : "Work package · direct"}</p>
        <p className="details-code">{item.code ?? "No outline code"}</p>
        <h2 id="details-title">{item.title}</h2><p className="hierarchy-path">{path}</p>
        <p className="details-effort"><strong>{!group && !item.estimate ? "—" : formatExactHours(fullRow.totals.expectedEffortHours)}</strong><span>expected hours{phaseFiltered ? " · whole work package" : ""}{fullRow.missing ? " · partial" : ""}</span></p>
        {hidden ? <p className="details-hidden-note" role="note"><EyeOff size={14} aria-hidden="true" /><span><strong>Hidden by current filters.</strong> This item does not match your current search, filters or calculator profile, so it is hidden in the table.</span></p> : null}
        {inputNotice ? <p className="warning-note">{inputNotice}</p> : null}
      </header>
      <div role="tablist" aria-label="Item details" className="details-tabs" ref={tablist}>{tabs.map((name, index) => <button key={name} type="button"
        role="tab" id={`details-tab-${index}`} aria-controls={`details-panel-${index}`} aria-selected={tab === name} tabIndex={tab === name ? 0 : -1}
        onClick={() => selectTab(name)} onKeyDown={event => {
          let next = index;
          if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
          else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
          else if (event.key === "Home") next = 0;
          else if (event.key === "End") next = tabs.length - 1; else return;
          event.preventDefault(); selectTab(tabs[next]!); document.getElementById(`details-tab-${next}`)?.focus();
        }}>{name}</button>)}</div>
      <div ref={panel} role="tabpanel" id={`details-panel-${tabs.indexOf(tab)}`} aria-labelledby={`details-tab-${tabs.indexOf(tab)}`} className="details-content" tabIndex={0}
        aria-busy={itemQuery.isPending || undefined}
        onFocusCapture={event => { panelFocus.current = event.target; }}
        onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) panelFocus.current = null; }}>
        {itemQuery.isPending ? <p role="status" className="muted">Loading item details…</p> : itemQuery.isError ? <div role="alert" className="inline-error"><p>Item details could not be loaded.</p><p>{itemQuery.error.message}</p><button type="button" onClick={() => void itemQuery.refetch()}>Retry item details</button></div> : <>
          {tab === "Overview" && <>
            <Section title="Scope"><p>{item.description ?? "No description yet."}</p><dl className="detail-list">
              <div><dt>Department/Expertise</dt><dd>{item.discipline ?? "Unassigned"}</dd></div><div><dt>Status</dt><dd>{item.status ?? "Unassigned"}</dd></div>
              <div><dt>Actual effort</dt><dd>{fullRow.actual.recorded ? `${formatExactHours(fullRow.actual.hours)} h${fullRow.actual.missing ? ` · partial: not recorded for ${fullRow.actual.missing} work package${fullRow.actual.missing === 1 ? "" : "s"}` : ""}` : "Not recorded"}</dd></div>
              {group ? null : <div><dt>Contract type</dt><dd>{contractTypeLabel(item.contractType)}</dd></div>}
              {group ? null : <div><dt>Completion</dt><dd>{item.completionPercent === null ? "Not recorded" : `${formatExactPercent(item.completionPercent)} %`}</dd></div>}
              <div><dt>Estimate role</dt><dd>{group ? `${countLabel(fullRow.workPackages, "work package", "work packages")} inside this group (no direct estimate on groups)` : item.estimate ? "One direct estimate" : "No estimate"}</dd></div>
            </dl></Section>
            {/* Four separate amounts with exact precision (invariant 17); no difference is labelled "buffer". */}
            <Section title={group ? "Whole-group effort" : "Effort breakdown"}><dl className="detail-list numeric-list">
              <div><dt>Expected effort</dt><dd>{effort(fullRow.totals.expectedEffortHours)}</dd></div>
              <div><dt>Contingency</dt><dd>{effort(fullRow.totals.contingencyHours)}</dd></div>
              <div><dt>Commercial buffer</dt><dd>{effort(fullRow.totals.commercialBufferHours)}</dd></div>
              <div><dt>Quoted effort</dt><dd>{effort(fullRow.totals.quotedEffortHours)}</dd></div>
            </dl><p className="detail-note">Totals for this whole item as saved. Table filters do not change these numbers, and actual effort is not included.</p></Section>
            {fullRow.missing > 0 && <div className="warning-note"><TriangleAlert size={16} /><span>{fullRow.missing} work package{fullRow.missing > 1 ? "s have" : " has"} no estimate yet, so these totals are partial.</span></div>}
            <Section title="Latest change"><strong>{item.lastChange.code ?? reasonLabel(item.lastChange.reason)}</strong><p>{item.lastChange.explanation}</p><p className="detail-note">{item.lastChange.actorName}</p></Section>
            <details className="provenance"><summary>Technical details <ChevronRight size={13} /></summary><dl className="detail-list"><div><dt>Project state</dt><dd><SavedState sequence={workspace.sequence} /></dd></div><div><dt>Scope revision</dt><dd>{item.revisionNumber}</dd></div><div><dt>Latest change sequence</dt><dd>{item.lastChange.sequence}</dd></div><div><dt>Item ID</dt><dd>{item.id}</dd></div><div><dt>Scope revision ID</dt><dd>{item.revisionId}</dd></div>{item.estimate && <div><dt>Estimate revision ID</dt><dd>{item.estimate.revisionId}</dd></div>}</dl></details>
          </>}
          {tab === "Calculation" && <>
            {!detail?.calculation ? <p className="muted">{group ? "Groups only add up the work packages inside them. Open a work package in this group to see its calculation." : "This work package does not have a saved estimate yet."}</p> : <>
              <Section title="Calculation method"><strong>{item.estimate!.modelName}</strong><p className="detail-note">{item.estimate!.modelVersion} · results from this saved state.</p></Section>
              {!!item.estimate!.warnings.length && <Section title="Calculation warnings">{item.estimate!.warnings.map((warning, index) => <div className="warning-note" key={index}><TriangleAlert size={15} /><CalculationWarning warning={warning} /></div>)}</Section>}
              {item.estimate!.overrideSummary && <Section title="Manual override"><p>{item.estimate!.overrideSummary}</p></Section>}
              <Section title="Saved inputs"><RecordTable input modelFamily={item.estimate!.modelFamilyKey} values={detail.calculation.inputs} /></Section>
              <Section title="Saved breakdown"><table className="detail-table"><thead><tr><th scope="col">Component / source</th><th scope="col">Hours</th></tr></thead><tbody>{detail.calculation.components.map(component => <tr key={component.key}><td>{component.label}<small>{readable(component.category)} · {readable(component.source)}</small>{component.overrideReason && <small>Reason: {component.overrideReason}</small>}{component.trace && <details><summary>Component trace</summary><RecordTable modelFamily={item.estimate!.modelFamilyKey} values={component.trace} /></details>}</td><td className="numeric">{formatExactHours(component.hours)}</td></tr>)}</tbody></table></Section>
              <Section title="Saved reference values">{detail.calculation.lookups.length ? detail.calculation.lookups.map(lookup => <p key={lookup.id}>{lookup.name} · {lookup.version}</p>) : <p className="muted">This calculator does not use any reference tables.</p>}</Section>
              <details className="provenance"><summary>Technical details</summary><p className="detail-note">Estimate revision {item.estimate!.revisionNumber}</p></details>
              <details className="provenance"><summary>Rounding decisions</summary><RecordTable values={detail.calculation.rounding} /></details>
              <details className="provenance"><summary>Technical details: full calculation trace</summary><RecordTable modelFamily={item.estimate!.modelFamilyKey} values={detail.calculation.trace} /></details>
            </>}
          </>}
          {tab === "Phases" && <Section title="Phase allocations at this saved state">
            {item.estimate?.allocations.length ? <table className="detail-table"><thead><tr><th scope="col">Phase</th><th scope="col">Target</th><th scope="col">Hours</th></tr></thead><tbody>{item.estimate.allocations.map((allocation, index) => <tr key={index}><td><strong>{allocation.phase.name}</strong><small>{allocation.phase.code ?? "No phase code"}</small><details><summary>Technical details</summary><small>Phase revision {allocation.phase.revisionNumber}</small></details><small>{allocation.phase.startDate ?? "No start date"} → {allocation.phase.finishDate ?? "No finish date"}</small><small>{allocation.phase.calendarName ?? "No calendar"} · {formatPhaseWorkingDays(allocation.phase.startDate, allocation.phase.finishDate)}</small></td><td>{allocationLabel(allocation.target)}</td><td className="numeric">{formatExactHours(allocation.hours)}</td></tr>)}</tbody></table> : <p className="muted">{group ? "Groups do not have their own phase allocations. Open a work package inside this group." : "No hours allocated to phases yet."}</p>}
            <p className="detail-note">These allocations use the phase dates and names at this saved state. Older versions stay in History.</p>
          </Section>}
          {tab === "Tags & Dimensions" && <><Section title="Tags / literal feature markers">{item.tags.length ? item.tags.map(tag => <p key={tag.id}><span className="tag-chip">{vocabularyChoiceLabel(tag.name, tag.lifecycleState)}</span> <span className="muted">{tag.category}</span></p>) : <p className="muted">No tags added yet.</p>}</Section>
            <Section title="Controlled dimensions"><dl className="detail-list">{item.dimensions.map(value => <div key={value.valueId}><dt>{value.name}</dt><dd>{vocabularyChoiceLabel(value.label, value.lifecycleState)}<details><summary>Technical details</summary><small>{value.valueKey}</small></details></dd></div>)}</dl>{!item.dimensions.length && <p className="muted">No dimension values chosen yet.</p>}</Section></>}
          {tab === "Resources" && <><Section title={group ? "Descendant FTE demand by phase" : "Resource requirements & FTE assignments"}><ResourceTable resources={group ? groupResources : item.resources} /></Section>
            {group && <p className="detail-note">Resource needs without an FTE number are left out of these totals. Open individual work packages to see them.</p>}
            <p className="detail-note">Each percentage is an independent FTE need (20% = 0.2 FTE, 200% = 2 FTE) and rows do not need to add up to 100%. Demand hours use phase working days × {PHASE_DEMAND_HOURS_PER_WORKING_DAY} h/day (older undated phases use their saved duration). Saved baselines keep the phase dates they were saved with.</p></>}
          {tab === "History" && detail ? <ItemHistory detail={detail} /> : null}
        </>}
      </div>
    </div>
    {/* D-135 fixed footer: Close, then in Edit: Edit item · Edit/Create estimate · Copy · Retire item (9px gaps). */}
    <footer className="details-pane__footer dialog-workflow-footer">
      <button type="button" className="tool-button" onClick={onClose}>Close</button>
      {onEdit ? <>
        <button type="button" className="tool-button" disabled={editingDisabled} {...shortcutHints("item", shortcutsOn, "Edit item")} data-launcher="edit-scope" onClick={() => onEdit("scope")}>Edit item</button>
        {!group ? <button type="button" className="tool-button" disabled={editingDisabled} {...shortcutHints("estimate", shortcutsOn, item.estimate ? "Edit estimate" : "Create estimate")} data-launcher="edit-estimate" onClick={() => onEdit("estimate")}>{item.estimate ? "Edit estimate" : "Create estimate"}</button> : null}
      </> : null}
      {onCopy ? <button type="button" className="tool-button" disabled={copyDisabled} data-launcher="copy-scope" onClick={onCopy}>Copy…</button> : null}
      {onEdit ? <button type="button" className="tool-button danger-action" disabled={editingDisabled} data-launcher="retire" onClick={() => onEdit("retire")}>Retire item</button> : null}
    </footer>
  </>;
}
