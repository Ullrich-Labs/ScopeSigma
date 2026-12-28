"use client";
import { technicalDetails } from "@/features/shell/technical-details";
import { recordAction } from "@/features/diagnostics/capture";
import { PRODUCT_FILE_PREFIX } from "@/shared/product-name";
import type { ScopeWorkspace } from "@/contracts/scope-workspace";
import { reviewColumns, reviewCsv, reviewProfiles } from "@/domain/workspace/calculation-review";
import { deriveWorkspace, emptyFilters, formatExactHours, formatHours, formatUnits, hasNonPhaseFilters, indexWorkspace, isFiltered, phaseValues } from "@/domain/workspace/project-view";
import type { EditingTarget } from "@/features/editing/editing-workbench";
import { useEditorGuard } from "@/features/editing/editor-session";
import { ExportMenu, type ExportNotice } from "@/features/projects/export-project";
import { DailyGrid, type GridCursor, type GridOpen, type GridScroll } from "@/features/scope/daily-grid";
import { DetailsPaneFrame, DetailsPaneMessage, DetailsPanePortal, useDetailsPane } from "@/features/scope/details-pane";
import { ItemDetails, type DetailsTab, type PaneRequest } from "@/features/scope/item-details";
import { StatePanel } from "@/features/scope/state-panel";
import { coveragePercent } from "@/features/scope/summary-format";
import { TopLayerDetails } from "@/features/scope/top-layer-details";
import { FilterChips, FilterPanel, FiltersMenu } from "@/features/scope/workspace-filters";
import { MessageAction, MessageBar } from "@/features/shell/message-bar";
import { continueFocusFrom } from "@/features/shell/message-focus";
import { ToolbarEditSlot, ViewMessages, ViewStatus } from "@/features/shell/shell-slots";
import { PHASE_DEMAND_HOURS_PER_WORKING_DAY } from "@/domain/resources/demand-context";
import { countLabel } from "@/shared/display-text";
import { reasonLabel, vocabularyChoiceLabel } from "@/shared/plain-language";
import { ControlTip } from "@/features/shell/control-tip";
import { Columns3, ChevronDown, ChevronsDownUp, ChevronsUpDown, PanelRight, RefreshCw, Search, TriangleAlert, X } from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";

import { useWorkspaceFilterControls } from "./use-workspace-filter-controls";
import { EmptyProject } from "./workspace-empty-project";
import { focusAfterFrames, type FocusAfterOptions } from "./workspace-focus";
import { WorkspaceImportMenu } from "./workspace-import-menu";
import type { ViewState } from "./workspace-view-state";

export function LoadedWorkspace({ workspace, view, updateView, onOpen, refreshing, refresh, restoreScroll, saveScroll, paneRequest, onPaneRequestConsumed, retireFocus, onRetireFocusConsumed, savedSequence, editMode, editorsReady, editingError, copyFromViewer, onEdit, onStartEditing, paneEditor, onTabChange, onNewProject, onImportProject }: {
  workspace: ScopeWorkspace; view: ViewState; updateView: (update: (view: ViewState) => ViewState) => void;
  onOpen: (id: string, how?: GridOpen) => void; refreshing: boolean; refresh: () => void;
  restoreScroll: () => GridScroll; saveScroll: (value: GridScroll) => void; paneRequest: (PaneRequest & { itemId: string }) | null;
  onPaneRequestConsumed: (seq: number) => void;
  /** After this browser retired an item: where focus goes once the selection moved (ADR-075 §4.10, §5.3). */
  retireFocus: { seq: number; targetId: string | null } | null;
  onRetireFocusConsumed: (seq: number) => void;
  /** The latest sequence this browser committed; a snapshot behind it may not contain a just-created item yet. */
  savedSequence: number;
  editMode: boolean; editorsReady: boolean; editingError: boolean; copyFromViewer: boolean; onEdit: (target: EditingTarget) => void;
  /** Switches to Editing and opens the target (#767); absent when this person cannot edit the project. */
  onStartEditing?: (target: EditingTarget, opener: HTMLButtonElement) => void;
  /** An editor activity (Change Set chooser, item editor) occupies the pane; the viewing content steps aside. */
  paneEditor: boolean;
  onTabChange: (itemId: string, tab: DetailsTab) => void;
  onNewProject: () => void; onImportProject: () => void;
}) {
  const [widthsOpen, setWidthsOpen] = useState(false);
  // "5 of 13 columns in view" while grid columns are scrolled out of view (#768).
  const [columnsInView, setColumnsInView] = useState<{ inView: number; total: number } | null>(null);
  const widthsTrigger = useRef<HTMLButtonElement>(null);
  const widthsReasonId = useId();
  const navigationCursor = useRef<GridCursor>({ rowIndex: 0, columnId: null, id: null });
  const guard = useEditorGuard();
  const pane = useDetailsPane();
  const [exportNotice, setExportNotice] = useState<ExportNotice>(null);
  const index = useMemo(() => indexWorkspace(workspace.items), [workspace.items]);
  const filters = useDeferredValue(view.filters);
  const expanded = view.expanded ?? index.groups;
  const profiles = useMemo(() => reviewProfiles(workspace.items), [workspace.items]);
  const profile = profiles.some(profile => profile.key === view.profile) ? view.profile : profiles[0]?.key ?? "";
  const reviewing = view.mode === "review";
  const derived = useMemo(() => deriveWorkspace(workspace, index, filters, expanded, reviewing ? profile : undefined), [workspace, index, filters, expanded, reviewing, profile]);
  const gridShown = workspace.items.length > 0 && (!reviewing || profiles.length > 0) && derived.rows.length > 0;
  // Clear the request as well as hiding the dialog: returning rows must never reopen it.
  if (!gridShown && widthsOpen) setWidthsOpen(false);
  const columns = useMemo(() => reviewColumns(workspace.items, profile, view.reviewMode, derived.phaseFilter), [workspace.items, profile, view.reviewMode, derived.phaseFilter]);
  const sizingColumnIds = useMemo(() => ["code", "title", ...profiles.flatMap(profile => reviewColumns(workspace.items, profile.key, "All").map(column => column.key))], [profiles, workspace.items]);
  const full = useMemo(() => deriveWorkspace(workspace, index, emptyFilters, index.groups), [workspace, index]);
  const { options, tokenLabel, changeFilter, openFilter, filtersTrigger, searchInput, openChecklist, closeChecklist, applyFilter, removeFilter, clearFilters } = useWorkspaceFilterControls(workspace, view, updateView);
  // "Show missing" applies the existing validation filter (No estimate). It may replace the
  // editor's context, so it asks the editor guard first (ADR-075 4.3). Without a prompt the
  // message action's own focus rescue applies; after an accepted prompt the continuation moves
  // focus by the same message-stack rules.
  const showMissing = () => {
    const from = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    guard(() => {
      const prompted = from !== null && document.activeElement !== from;
      changeFilter("validation", ["missing"]);
      if (prompted) continueFocusFrom(from);
    });
  };
  const profileName = profiles.find(candidate => candidate.key === profile)?.name;
  // Estimates is scoped to one calculator profile (ADR-075 §2): its summary names the profile and says "filtered"
  // only for the user's own search and filters, never for the profile itself.
  const userFiltered = isFiltered(filters);
  const summaryFiltered = reviewing ? userFiltered : derived.filtered;
  const phaseFilter = derived.phaseFilter;
  const otherFiltered = hasNonPhaseFilters(filters);
  // Estimates totals cover the selected profile's estimates only: the tiles name it (R3 release review).
  const profileSuffix = reviewing && profileName ? ` · ${profileName}` : "";
  const expectedSummaryLabel = phaseFilter
    ? `${otherFiltered ? "Filtered expected effort" : "Expected effort"} ${phaseFilter.label}${profileSuffix}`
    : `${summaryFiltered ? "Filtered expected effort" : "Expected effort"}${profileSuffix}`;
  const quotedSummaryLabel = phaseFilter
    ? `Quoted effort · whole WP${profileSuffix}`
    : `${summaryFiltered ? "Filtered quoted effort" : "Quoted effort"}${profileSuffix}`;
  const demandHeading = `${summaryFiltered ? "Matching" : reviewing && profileName ? profileName : "Project"} phase-scoped demand${phaseFilter ? ` (${phaseFilter.label})` : ""}`;
  const partialTotals = !reviewing && derived.missing > 0;
  const toggle = (id: string) => updateView(current => {
    const open = new Set(current.expanded ?? index.groups);
    if (open.has(id)) open.delete(id); else open.add(id);
    return { ...current, expanded: [...open] };
  });
  const selectedId = view.selectedId;
  const selectedRow = selectedId ? full.rows.find(row => row.item.id === selectedId) ?? null : null;
  // Matching work packages and their ancestors: the rows that filters, search and the calculator profile let through.
  const shownIds = useMemo(() => {
    if (!derived.filtered) return null;
    const ids = new Set<string>();
    for (const item of derived.matching) {
      for (let cursor: typeof item | undefined = item; cursor && !ids.has(cursor.id); cursor = cursor.parentId ? index.byId.get(cursor.parentId) : undefined) ids.add(cursor.id);
    }
    return ids;
  }, [derived.filtered, derived.matching, index]);
  // Close returns focus to the selected row, then the Details toggle, then Search (ADR-075 §5.3). Focus that
  // stayed on a control (the toggle itself) is not moved.
  const toggleRef = useRef<HTMLButtonElement>(null);
  const focusAfter = useCallback((targetId: string | null, options: FocusAfterOptions = {}) => focusAfterFrames(targetId, () => toggleRef.current, options), []);
  const restoreFocus = () => focusAfter(selectedId);
  const returnWidthsFocus = useCallback(() => {
    if (widthsTrigger.current?.isConnected) widthsTrigger.current.focus({ preventScroll: true });
    else focusAfterFrames(navigationCursor.current.id, () => toggleRef.current, { force: true });
  }, []);
  // After this browser's retirement the editor's launcher is gone with the retired item: focus the surviving
  // ancestor's row (or the pane footer), or for a top-level item the Details toggle, then Search. It runs after
  // the retained modal returned focus to its fallback, so it is forced.
  const retireSeq = retireFocus?.seq ?? 0, retireTarget = retireFocus?.targetId ?? null;
  useEffect(() => {
    if (!retireSeq) return;
    const frame = requestAnimationFrame(() => { focusAfter(retireTarget, { force: true, paneFooter: true }); onRetireFocusConsumed(retireSeq); });
    return () => cancelAnimationFrame(frame);
  }, [retireSeq, retireTarget, focusAfter, onRetireFocusConsumed]);
  const closePane = (persist: boolean) => guard(() => { pane.hide(persist); restoreFocus(); });
  const requestFor = paneRequest && paneRequest.itemId === selectedId ? paneRequest : null;
  const resourceNames = new Map(workspace.items.flatMap(item => item.resources.map(resource => [resource.resourceTypeId, vocabularyChoiceLabel(resource.name, resource.lifecycleState)] as const)));
  const phaseNames = new Map(workspace.items.flatMap(item => phaseValues(item).map(phase => [phase.revisionId, phase] as const)));
  const exportReview = () => {
    const blob = new Blob([reviewCsv(workspace, derived.rows, columns, profile, view.reviewMode)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob); const link = document.createElement("a");
    link.href = url; link.download = `${PRODUCT_FILE_PREFIX}-review-${workspace.project.id}-s${workspace.sequence}-${view.reviewMode.toLowerCase()}.csv`;
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const coverage = coveragePercent(derived.matching.length - derived.missing, derived.matching.length);
  // The page-title row is gone (D-137 / ADR-075 §2): the tab names the page (sr-only h1), the status bar shows
  // the snapshot, and Refresh and Export ▾ sit at the right of the grid toolbar.
  const demandPhaseCount = new Set(derived.fteBuckets.map(bucket => bucket.phaseId)).size;
  return <>
    <h1 className="sr-only">{reviewing ? "Estimates" : "Scope"}</h1>
    <ViewMessages pinned>
      <MessageBar live shown={partialTotals} tone="warning" title={partialTotals ? "Totals are incomplete." : undefined} className="partial-totals-message"
        actions={view.filters.validation.length === 1 && view.filters.validation[0] === "missing" ? null : <MessageAction onClick={showMissing}>Show missing</MessageAction>}>
        {partialTotals ? `${derived.missing} of ${countLabel(derived.matching.length, derived.filtered ? "matching work package" : "work package", derived.filtered ? "matching work packages" : "work packages")} ${derived.missing === 1 ? "has" : "have"} no estimate.` : null}</MessageBar>
    </ViewMessages>
    <ViewMessages errors>{exportNotice?.kind === "error" ? <MessageBar tone="error" role="alert" onDismiss={() => setExportNotice(null)}>{exportNotice.message}</MessageBar> : null}</ViewMessages>
    <ViewMessages>
      <MessageBar live shown={exportNotice?.kind === "warning"} tone="warning" textClassName="project-export-notice" onDismiss={() => setExportNotice(null)}>{exportNotice?.kind === "warning" ? exportNotice.message : null}</MessageBar>
      {workspace.historicalPhaseNotice ? <MessageBar tone="warning" role="note">{workspace.historicalPhaseNotice}</MessageBar> : null}
      {/* One line at 1280×720 beside the pane (slice 13a): the profile-scoped summary already counts its work packages. */}
      {reviewing && profiles.length ? <MessageBar tone="info" role="note" className="estimates-note">{phaseFilter
        ? `Group rows add up only ${profileName ?? "matching"} expected effort ${phaseFilter.label}. Other columns show whole-work-package values and are not summed by phase.`
        : `Group rows add up only ${profileName ?? "matching"} estimates. Click a value to see how it was calculated.`}</MessageBar> : null}
    </ViewMessages>
    <ViewStatus>{countLabel(derived.rows.length, "row", "rows")} · {reviewing && profileName ? `${profileName}${userFiltered ? " · filtered" : ""}` : derived.filtered ? "filtered" : "whole project"}{gridShown && columnsInView && columnsInView.inView < columnsInView.total ? <span data-testid="status-columns-in-view"> · {columnsInView.inView} of {columnsInView.total} columns in view</span> : null}</ViewStatus>
    {/* Slim summary bar (ADR-075 §2): hours only, "partial" while totals are incomplete. The coverage bar only repeats
        the percentage and "n of m" text (invariant 20). */}
    <div className={`summary-bar scope-summary${reviewing ? " scope-summary--estimates" : ""}`} role="group" aria-label={reviewing ? "Estimates summary" : "Scope summary"}>
      <div className="summary-tile"><span>{/* "with <profile>": the denominator is every work package in the project (review O5). */}{reviewing && profileName ? `${userFiltered ? "Matching work packages" : "Work packages"} with ${profileName}` : derived.filtered ? "Matching work packages" : "Work packages"}</span><strong data-testid="matching-count">{derived.matching.length}<small> / {derived.workPackageCount}</small></strong></div>
      <div className="summary-tile"><span>{expectedSummaryLabel}</span><strong data-testid="expected-summary">{formatHours(derived.totals.expectedEffortHours)} <small>h{derived.missing > 0 ? " · partial" : ""}</small></strong></div>
      <div className="summary-tile"><span>{quotedSummaryLabel}</span><strong data-testid="quoted-summary">{phaseFilter ? <>— <small>Not split by phase</small></> : <>{formatHours(derived.totals.quotedEffortHours)} <small>h{derived.missing > 0 ? " · partial" : ""}</small></>}</strong></div>
      {/* Coverage is a Scope measure: within one calculator profile every work package has an estimate (always 100%). */}
      {reviewing ? null : <div className="summary-tile summary-coverage"><span>Estimate coverage</span><strong data-testid="coverage-summary">{coverage === null ? "—" : `${coverage}%`}<small>{derived.matching.length - derived.missing} of {derived.matching.length}</small>{derived.missing > 0 && <TriangleAlert size={14} aria-label="Some work packages have no estimate" />}</strong>
        <span className="coverage-bar" aria-hidden="true" data-complete={derived.missing === 0 || undefined}><span style={{ width: `${coverage ?? 0}%` }} /></span></div>}
      <TopLayerDetails className="summary-tile demand-summary" panelClassName="demand-popover" label={demandHeading}
        summary={<summary>{!demandPhaseCount && <span>FTE demand</span>}<strong>{demandPhaseCount
          ? (phaseFilter && phaseFilter.phaseIds.length === 1 && !phaseFilter.includeUnassigned ? `FTE demand ${phaseFilter.label}` : `FTE demand in ${countLabel(demandPhaseCount, "phase", "phases")}`)
          : `No FTE assignments${phaseFilter ? ` ${phaseFilter.label}` : ""}`}<ChevronDown size={14} aria-hidden="true" /></strong></summary>}><strong>{demandHeading}</strong>
        {derived.fteBuckets.length ? <table className="detail-table"><thead><tr><th scope="col">Resource / effective phase</th><th scope="col">FTE</th><th scope="col">Hours</th></tr></thead><tbody>{derived.fteBuckets.map(bucket => {
          const phase = phaseNames.get(bucket.phaseRevisionId);
          const change = phase?.change;
          return <tr key={`${bucket.phaseRevisionId}-${bucket.resourceTypeId}`}><td>{resourceNames.get(bucket.resourceTypeId)}<small>{phase?.name}</small><small>{phase?.startDate ?? "No start date"} → {phase?.finishDate ?? "No finish date"}</small>{change && <>
            <small>Phase Change Set {change.code ?? "Unlabelled"} · {reasonLabel(change.reason)}: {change.explanation}</small>
            {technicalDetails(<small>Phase change sequence {change.sequence}</small>)}
          </>}</td><td>{formatUnits(bucket.assignmentUnits)}</td><td>{bucket.resourceDemandHours === null ? "Set phase dates" : formatExactHours(bucket.resourceDemandHours)}</td></tr>;
        })}</tbody></table> : <p className="muted">No numeric FTE assignments{phaseFilter ? ` ${phaseFilter.label}` : " yet"}.</p>}
        <p className="detail-note">Each assignment is independent, and needs without an FTE number are left out. FTE in different phases does not add up to a headcount. Demand hours use phase working days × {PHASE_DEMAND_HOURS_PER_WORKING_DAY} h/day (older undated phases keep their saved duration).</p></TopLayerDetails>
    </div>
    <div className="grid-card">
      {/* Reason text for the unavailable Columns trigger, outside the toolbar groups (it is not a control). */}
      <span id={widthsReasonId} hidden>No columns to show or size</span>
      <div className={`grid-toolbar${reviewing ? " grid-toolbar--estimates" : ""}`} data-region="toolbar">
        <label className="search-box"><Search size={15} aria-hidden="true" /><span className="sr-only">Search scope</span><input ref={searchInput} aria-label="Search scope" placeholder="Search code, title or hierarchy…" value={view.filters.search} onChange={event => changeFilter("search", event.target.value)} />{view.filters.search && <button type="button" aria-label="Clear search" onClick={() => { changeFilter("search", ""); searchInput.current?.focus(); }}><X size={14} aria-hidden="true" /></button>}</label>
        <button type="button" className="tool-button icon-button has-tip" aria-label="Expand all" onClick={() => updateView(current => ({ ...current, expanded: index.groups }))}><ChevronsUpDown size={15} aria-hidden="true" /><ControlTip text="Expand all" /></button>
        <button type="button" className="tool-button icon-button has-tip" aria-label="Collapse all" onClick={() => updateView(current => ({ ...current, expanded: [] }))}><ChevronsDownUp size={15} aria-hidden="true" /><ControlTip text="Collapse all" /></button>
        {reviewing ? <>
          <span className="grid-toolbar__divider" aria-hidden="true" />
          <label className="review-profile"><span>Profile</span><select aria-label="Calculator profile" value={profile} disabled={!profiles.length} onChange={event => updateView(current => ({ ...current, profile: event.target.value }))}>
            {!profiles.length && <option value="">No calculated estimates</option>}{profiles.map(profile => <option key={profile.key} value={profile.key}>{profile.name}</option>)}
          </select></label>
          <div className="review-modes" role="group" aria-label="Review display">{(["Inputs", "Components", "Results", "All"] as const).map(mode => <button type="button" key={mode} aria-pressed={view.reviewMode === mode} onClick={() => updateView(current => ({ ...current, reviewMode: mode }))}>{mode}</button>)}</div>
        </> : null}
        {/* On Estimates this divider becomes the row break when the toolbar needs two rows (slice 13a). */}
        <span className="grid-toolbar__divider grid-toolbar__divider--filters" aria-hidden="true" />
        <FiltersMenu filters={view.filters} triggerRef={filtersTrigger} onOpen={(key, anchor) => openChecklist(key, anchor, false)} />
        <FilterChips filters={view.filters} options={options} label={tokenLabel} openKey={openFilter?.key ?? null}
          emptyHint={reviewing ? "No filters. Use Filters to filter." : "No filters. Use the column headers to filter."}
          onEdit={openChecklist} onRemove={removeFilter} onClearAll={clearFilters} />
        <div className="grid-toolbar__end">
          <ToolbarEditSlot className="grid-toolbar__edit" />
          {/* Native names stay available when the inline labels are hidden. The labels and tips can be visible together (#868). */}
          <button type="button" className="tool-button icon-button has-tip labelled-icon-button" ref={widthsTrigger}
            aria-disabled={!gridShown} aria-describedby={!gridShown ? widthsReasonId : undefined} aria-haspopup="dialog"
            onClick={() => { if (gridShown) setWidthsOpen(true); }}>
            <Columns3 size={15} aria-hidden="true" />
            <span className="sr-only">Columns</span>
            <span className="icon-button__label" aria-hidden="true">Columns</span>
            <ControlTip align="end" text={gridShown ? "Columns" : "Columns · no columns to show or size"} />
          </button>
          {/* aria-disabled, not disabled, while refreshing: a disabled button would drop keyboard focus to the page. */}
          <button type="button" className="tool-button icon-button has-tip labelled-icon-button" aria-disabled={refreshing}
            onClick={() => { if (!refreshing) refresh(); }}>
            <RefreshCw size={15} className={refreshing ? "spin" : ""} aria-hidden="true" />
            <span className="sr-only">Refresh</span>
            <span className="icon-button__label" aria-hidden="true">Refresh</span>
            <ControlTip align="end" text="Refresh" />
          </button>
          {editMode ? <WorkspaceImportMenu status={editorsReady ? "ready" : editingError ? "error" : "loading"}
            onImport={() => onEdit({ kind: "jira-logged-effort" })} /> : null}
          <ExportMenu projectId={workspace.project.id} onNotice={setExportNotice} rows={reviewing ? { disabled: !profile || !derived.rows.length || filters !== view.filters, onSelect: exportReview } : undefined} />
          {/* Opens or closes the docked details pane; closing keeps the selection (ADR-075 §3.5). */}
          <button type="button" ref={toggleRef} className="tool-button details-toggle" aria-pressed={pane.visible} aria-controls={pane.visible ? "details-pane" : undefined}
            onClick={() => { if (pane.visible) closePane(true); else pane.show(true); }}><PanelRight size={15} aria-hidden="true" />Details</button>
        </div>
      </div>
      {/* The guided tour outlines the grid region (ADR-075 §2: the h1 is sr-only, so it cannot be outlined). */}
      <div className="grid-frame" data-tour="practice-scope" data-region="grid" aria-busy={filters !== view.filters}>
        {!workspace.items.length ? <EmptyProject editMode={editMode} editorsReady={editorsReady} active={workspace.project.status === "ACTIVE"} onEdit={onEdit} onStartEditing={onStartEditing} onNewProject={onNewProject} onImportProject={onImportProject} />
          : reviewing && !profiles.length ? <StatePanel title="No stored calculations" message="This project has no estimates yet. Open the Scope tab to view work packages and add estimates." />
          : !gridShown ? <StatePanel title="No matching work packages" message="Change the search or clear filters to see the project scope." />
          : <DailyGrid widthsOpen={gridShown && widthsOpen} returnWidthsFocus={returnWidthsFocus} onWidthsClose={() => setWidthsOpen(false)} navigationCursor={navigationCursor} key={`${view.mode}/${profile}/${view.reviewMode}`} rows={derived.rows} expanded={expanded} selectedId={view.selectedId} onToggle={toggle} onOpen={onOpen} restoreScroll={restoreScroll} saveScroll={saveScroll} review={reviewing ? columns : undefined} phaseFilter={phaseFilter} sizingColumnIds={reviewing ? sizingColumnIds : undefined} onColumnsInView={setColumnsInView}
            columnFilters={reviewing ? undefined : { selected: key => view.filters[key].length, openKey: openFilter?.key ?? null, onOpen: openChecklist }} />}
      </div>
      {openFilter ? <FilterPanel key={openFilter.seq} open={openFilter} options={options[openFilter.key]} selected={view.filters[openFilter.key]}
        label={tokenLabel} onApply={tokens => applyFilter(openFilter.key, tokens)} onClose={closeChecklist} /> : null}
    </div>
    {paneEditor ? null : <DetailsPanePortal>
      <DetailsPaneFrame onClose={() => closePane(true)} onEscape={() => closePane(false)} onBack={() => guard(() => { pane.back(); restoreFocus(); })}>
        {selectedRow ? <ItemDetails key={selectedRow.item.id} workspace={workspace} itemId={selectedRow.item.id} path={index.paths.get(selectedRow.item.id)!} fullRow={selectedRow}
          hidden={!!shownIds && !shownIds.has(selectedRow.item.id)} phaseFiltered={!!phaseFilter} request={requestFor} onConsumed={onPaneRequestConsumed} onClose={() => closePane(false)}
          initialTab={(reviewing && selectedRow.item.estimate ? "Calculation" : "Overview") satisfies DetailsTab} onTabChange={(id,tab)=>{recordAction("pane.tab_opened",{projectId:workspace.project.id});onTabChange(id,tab);}}
          onCopy={(editMode || copyFromViewer) && !workspace.project.hidden ? () => onEdit({ kind: "copy", id: selectedRow.item.id,
            projectId: workspace.project.id, title: selectedRow.item.title, nodeType: selectedRow.item.nodeType }) : undefined}
          copyDisabled={(!editorsReady && !copyFromViewer) || workspace.project.status !== "ACTIVE"}
          editingDisabled={!editorsReady || workspace.project.status !== "ACTIVE"} onEdit={editMode ? kind => onEdit({ kind, id: selectedRow.item.id }) : undefined} />
          : selectedId && workspace.sequence < savedSequence ? <DetailsPaneMessage busy title="Loading item details…"><p>Loading saved project scope.</p></DetailsPaneMessage>
          : selectedId ? <DetailsPaneMessage title="Item no longer available" onClose={() => { updateView(current => ({ ...current, selectedId: null })); closePane(false); }}>
            <p>This item is no longer in the project because another save retired or removed it.</p></DetailsPaneMessage>
          : <DetailsPaneMessage title="No item selected"><p>Click any row in the table (or press Enter on a focused row) to view its details here.</p></DetailsPaneMessage>}
      </DetailsPaneFrame>
    </DetailsPanePortal>}
  </>;
}

