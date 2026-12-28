"use client";
import { SavedState } from "@/features/shell/saved-state";
import { LocalTimestamp } from "@/shared/local-timestamp";
import { recordAction } from "@/features/diagnostics/capture";
import { RequiredMarker } from "@/features/editing/editor-modal";
import { countLabel } from "@/shared/display-text";
import { customerMetrics } from "@/shared/plain-language";
import { plainFieldValue, reasonLabel, metricTotalLabel, plainError, plainMessage } from "@/shared/plain-language";

import { FieldHelp } from "@/features/help/field-help-trigger";
import { phaseResolutionText as phaseResolutionLabel } from "@/shared/plain-language";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, ChevronDown, Download, ExternalLink, Plus, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { comparisonMetrics, type BaselineComparison, type BaselineSnapshot, type BaselineSummary, type ComparisonMetric } from "@/contracts/baseline-delta";
import { readWorkspace } from "@/features/scope/api";
import { formatBaselineHours as formatHours } from "@/features/baselines/format-baseline";
import { ComparisonView, customerReportHref, downloadComparisonReport, downloadResourceCsv } from "@/features/baselines/comparison-view";
import { ContributionsPane, type LedgerSelection } from "@/features/baselines/comparison-ledger";
import { ComparisonSummary, ComparisonWarnings, IdentifierWarningList, ReconciliationError, identifierWarnings } from "@/features/baselines/comparison-summary";
import { focusableShown, focusAfterLayout } from "@/features/shell/focus-after-layout";
import { usePaneActivityHeader } from "@/features/baselines/pane-activity-header";
import { browserActorHeaders } from "@/features/attribution/browser-actor";
import { MessageAction, MessageBar } from "@/features/shell/message-bar";
import { ViewMessages, ViewStatus } from "@/features/shell/shell-slots";
import { AppMenu, MenuItem, MenuLink } from "@/features/shell/app-menu";
import { DetailsPaneFrame, DetailsPanePortal } from "@/features/scope/details-pane";
import type { PaneActivity } from "@/features/scope/details-pane-layout";
import { useWorkspaceDraft, useWorkspaceSaveCompletion } from "@/features/editing/editor-session";

interface BaselineList { project: { id: string; code: string; name: string; changeSequence: number }; baselines: BaselineSummary[] }
interface Preflight { snapshotSequence: number; scopeRevisionIds: string[]; estimateRevisionIds: string[]; phaseRevisionIds: string[]; valid: boolean; issues: Array<{ code: string; message: string; subjectId?: string }> }
const metricNames = customerMetrics;
async function post<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...browserActorHeaders() }, body: JSON.stringify(body) });
  const value = await response.json();
  if (!response.ok) throw new Error(plainError(value.error, response.status));
  return value;
}
/** The retained Create baseline modal (ADR-075 §2: a bounded task with an explicit confirmation stays a modal). */
function Modal({ title, onClose, children, actions }: { title: string; onClose: () => void; children: ReactNode; actions?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialog && !dialog.open) {dialog.showModal();recordAction("dialog.opened");}
    return () => { dialog?.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={ref} className="baseline-dialog" aria-label={title} onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><h2>{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={onClose}><X size={19} /></button></header><div className="baseline-dialog-body">{children}</div><footer role="none" className="dialog-workflow-footer">{actions ?? <button type="button" className="tool-button" onClick={onClose}>Close</button>}</footer>
  </dialog>;
}
function ErrorMessage({ error }: { error: Error | null }) { return error ? <p className="baseline-error" role="alert">{error.message}</p> : null; }

/**
 * What the details pane shows on the Baselines tab (D-137 / ADR-075 §2, §3.5): Baseline details or the
 * Contributions ledger, nothing else. `opener` receives focus back when the activity is closed.
 */
type BaselinePane =
  | { kind: "details"; id: string; opener: HTMLElement | null }
  | { kind: "contributions"; key: string; seq: number; selection: LedgerSelection; opener: HTMLElement | null };

/** The control that launched a pane activity; focus returns to it when the activity closes. */
const launcher = () => document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
const optionLabel = (item: BaselineSummary) => `${item.versionLabel ? `${item.versionLabel} · ` : ""}${item.name} · Saved state ${item.snapshotSequence}`;

export function BaselinesScreen({ projectId, canCreate = true, editing, archived = false, onPaneActivity }: { projectId: string; canCreate?: boolean; editing: boolean; archived?: boolean; onPaneActivity?: (activity: PaneActivity | null) => void }) {
  const client = useQueryClient();
  const base = `/api/projects/${projectId}/baselines`;
  const list = useQuery({ queryKey: ["baselines", projectId], queryFn: ({ signal }) => readWorkspace<BaselineList>(base, signal) });
  const [creating, setCreating] = useState(false);
  const [saved, setSaved] = useState(false);
  const [pane, setPane] = useState<BaselinePane | null>(null);
  const paneSeq = useRef(0);
  const [a, setA] = useState(""); const [b, setB] = useState("");
  const [metric, setMetric] = useState<ComparisonMetric>("EXPECTED_EFFORT");
  const baselines = list.data?.baselines ?? [];
  const empty = baselines.length === 0;
  const canStartCreate = canCreate && editing && !archived;
  const createHint = archived ? "Archived projects cannot have new baselines."
    : canCreate && !editing ? "Switch to Editing to create a baseline." : null;
  const ordered = [...baselines].sort((x, y) => x.snapshotSequence - y.snapshotSequence);
  const baselineA = baselines.some(item => item.id === a) ? a : ordered[0]?.id ?? "";
  const baselineB = baselines.some(item => item.id === b) ? b : ordered.at(-1)?.id ?? "";
  const comparing = baselines.length >= 2;
  const comparison = useQuery({ queryKey: ["comparison", projectId, baselineA, baselineB, metric], enabled: comparing,
    queryFn: ({ signal }) => readWorkspace<BaselineComparison>(`${base}/compare?a=${baselineA}&b=${baselineB}&metric=${metric}`, signal) });
  const comparisonKey = `${baselineA}/${baselineB}/${metric}`;
  const loaded = comparing && comparison.data && !comparison.isError ? comparison.data : undefined;
  // The status bar names the pair and metric only for a comparison that loaded successfully (its
  // query is keyed by the selection, so data always matches what is shown), never while pending or failed.
  const comparedA = loaded ? baselines.find(item => item.id === baselineA) : undefined;
  const comparedB = loaded ? baselines.find(item => item.id === baselineB) : undefined;
  // An open Contributions pane is bound to project + A + B + metric + selection: a change to any of them clears it
  // (ADR-075 §2). The project binding is the screen's key; the selection is replaced by the next drill-down.
  const shown = pane?.kind === "contributions" && (pane.key !== comparisonKey || !loaded) ? null : pane;
  // Cleared, not hidden: returning to the same pair does not bring the stale selection back.
  if (pane && !shown) setPane(null);
  const activity: PaneActivity | null = shown ? shown.kind === "contributions" ? "wide" : "view" : null;
  useLayoutEffect(() => { onPaneActivity?.(activity); }, [activity, onPaneActivity]);
  useLayoutEffect(() => () => onPaneActivity?.(null), [onPaneActivity]);
  const openContributions = useCallback((selection: LedgerSelection) => {
    setPane({ kind: "contributions", key: comparisonKey, seq: ++paneSeq.current, selection, opener: launcher() });
  }, [comparisonKey]);
  const closePane = () => setPane(null);
  // Every way the activity ends (Close, ×, Escape, Back to grid, a binding change) restores focus after the pane
  // has unmounted and the layout has updated: the launcher when it is still shown (it reappears after the full-width
  // view), otherwise a visible comparison control. Focus the user already moved elsewhere is left alone.
  const lastShown = useRef<BaselinePane | null>(null);
  useEffect(() => {
    const previous = lastShown.current;
    lastShown.current = shown;
    if (!previous || shown) return;
    const opener = previous.opener;
    focusAfterLayout(() => [opener, document.querySelector(".baseline-contributions .delta-total-drill"), document.querySelector(".baseline-library > summary"),
      document.querySelector(".baseline-toolbar .primary-action")], { wait: () => !!opener?.isConnected && !focusableShown(opener) });
  }, [shown]);
  // Identifier warnings: the counted bar sits in the message stack; Show details reveals the list in the card body.
  const [warningDetails, setWarningDetails] = useState<string | null>(null);
  const warningsOpen = warningDetails === comparisonKey;
  const warningListId = useId();
  const createButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (saved && !empty) focusAfterLayout(() => [createButtonRef.current]);
  }, [saved, empty]);
  if (list.isPending) return <div className="workspace-state" role="status"><h1>Loading baselines…</h1></div>;
  if (list.isError) return <div className="workspace-state"><h1 className="sr-only">Baselines</h1><ErrorMessage error={list.error} /><button className="tool-button" onClick={() => void list.refetch()}>Retry baselines</button></div>;
  const createButton = <button ref={createButtonRef} type="button" className="tool-button primary-action" onClick={() => {
    setSaved(false);
    setCreating(true);
  }}><Plus size={14} aria-hidden="true" />Create baseline</button>;
  // The page-title row is gone (D-137 / ADR-075 §2): the tab names the page (sr-only h1), the project switcher the
  // project; message stack, summary bar, then one card with the toolbar and the comparison.
  return <>
    <h1 className="sr-only">Baselines</h1>
    <ViewMessages><MessageBar live shown={saved} tone="info" success onDismiss={() => setSaved(false)}>{saved ? "Saved." : null}</MessageBar></ViewMessages>
    {comparing && comparison.isError ? <ViewMessages errors><MessageBar tone="error" role="alert" actions={<MessageAction disabled={comparison.isFetching} onClick={() => void comparison.refetch()}>Retry comparison</MessageAction>}>{comparison.error.message}</MessageBar></ViewMessages> : null}
    {loaded ? <>
      <ViewMessages errors><ReconciliationError comparison={loaded} /></ViewMessages>
      <ViewMessages><ComparisonWarnings comparison={loaded} expanded={warningsOpen} listId={warningListId} onToggle={() => setWarningDetails(warningsOpen ? null : comparisonKey)} /></ViewMessages>
    </> : null}
    <ViewStatus>{countLabel(baselines.length, "baseline", "baselines")}{comparedA && comparedB ? ` · Comparing A to B · ${metricNames[metric]}` : ""}</ViewStatus>
    {loaded ? <ComparisonSummary comparison={loaded} onContributions={() => openContributions({ kind: "effort", title: "All project contributions", legIds: loaded.legs.map(leg => leg.id), expected: loaded.delta })} /> : null}
    <div className="grid-card baseline-card">
      <div className="grid-toolbar baseline-toolbar" data-region="toolbar">
        {comparing ? <div className="baseline-pair" role="group" aria-label="Compared baselines">
          <div className="baseline-pick"><label><span>Baseline A</span><select aria-label="Baseline A" value={baselineA} onChange={event => setA(event.target.value)}>{ordered.map(item => <option key={item.id} value={item.id}>{optionLabel(item)}</option>)}</select></label><FieldHelp id="baselineA" /></div>
          <ArrowRight size={14} className="baseline-pair__arrow" aria-hidden="true" />
          <div className="baseline-pick"><label><span>Baseline B</span><select aria-label="Baseline B" value={baselineB} onChange={event => setB(event.target.value)}>{ordered.map(item => <option key={item.id} value={item.id}>{optionLabel(item)}</option>)}</select></label><FieldHelp id="baselineB" /></div>
          <SavedState />
        </div> : null}
        {comparing ? <>
          <span className="grid-toolbar__divider baseline-toolbar__divider" aria-hidden="true" />
          <div className="baseline-pick baseline-pick--metric"><label><span>Metric</span><select aria-label="Comparison metric" value={metric} onChange={event => setMetric(event.target.value as ComparisonMetric)}>{comparisonMetrics.map(value => <option key={value} value={value}>{metricNames[value]}</option>)}</select></label><FieldHelp id="metric" /></div>
        </> : null}
        <div className="grid-toolbar__end">
          {/* aria-disabled, not disabled, while refreshing: a disabled button would drop keyboard focus to the page. */}
          <button type="button" className="tool-button icon-button" aria-label="Refresh" title="Refresh" aria-disabled={list.isFetching} onClick={() => { if (!list.isFetching) void list.refetch(); }}><RefreshCw size={15} className={list.isFetching ? "spin" : ""} aria-hidden="true" /></button>
          <BaselineExportMenu comparison={loaded} />
          {canStartCreate && !empty ? createButton : null}
        </div>
      </div>
      {/* F6 treats the comparison body as the grid region (ADR-075 §3.3): it lands on the selected sub-tab. */}
      <div className="baseline-card__body" data-region="grid">
        {!empty && createHint ? <p className="baseline-state">{createHint}</p> : null}
        {empty ? <div className="workspace-state">
          <h2>No baselines yet.</h2>
          {canStartCreate ? <><p>Click Create baseline to check the project and save a snapshot.</p>{createButton}</>
            : createHint ? <p>{createHint}</p> : null}
        </div> : <details className="baseline-library" open={baselines.length < 2 || undefined}><summary><ChevronDown size={14} className="baseline-library__chevron" aria-hidden="true" />Baseline library <span>{countLabel(baselines.length, "baseline", "baselines")} · inspect saved states and stored metrics</span></summary>
          <div className="baseline-table-scroll" role="region" aria-label="Baseline library table, scroll horizontally to see all columns" tabIndex={0}><table className="detail-table"><thead><tr><th>Name / version</th><th>Saved state</th><th className="numeric">Expected · h</th><th className="numeric">Quoted · h</th><th>Created / actor</th><th>Details</th></tr></thead><tbody>{ordered.map(item => <tr key={item.id} data-selected={shown?.kind === "details" && shown.id === item.id || undefined}>
            <td>{item.name}<small>{item.versionLabel ?? "No version label"}</small></td><td><SavedState sequence={item.snapshotSequence} /></td><td className="numeric">{formatHours(item.totals.expectedEffortHours)}</td><td className="numeric">{formatHours(item.totals.quotedEffortHours)}</td>
            <td><LocalTimestamp iso={item.createdAt} /><small>{item.actorName}</small></td><td><button className="text-action" onClick={() => setPane({ kind: "details", id: item.id, opener: launcher() })}>Inspect {item.versionLabel ?? item.name}</button></td>
          </tr>)}</tbody></table></div>
        </details>}
        {comparing ? comparison.isPending ? <p className="baseline-state" role="status">Comparing baselines…</p>
          : loaded ? <>
            {warningsOpen && identifierWarnings(loaded).length ? <IdentifierWarningList comparison={loaded} id={warningListId} /> : null}
            <ComparisonView key={comparisonKey} comparison={loaded} onContributions={openContributions} />
          </>
          : <p className="baseline-state">Could not load the comparison. Click Retry comparison above.</p>
          : empty ? null : <p className="baseline-empty">You need two baselines taken at different saved states to compare them. Save a change to the project, then create a second baseline.</p>}
      </div>
    </div>
    {shown ? <DetailsPanePortal explicit>
      <DetailsPaneFrame closeLabel={shown.kind === "contributions" ? "Close contributions" : "Close details"} onClose={closePane} onBack={closePane} onEscape={closePane}>
        {shown.kind === "details" ? <BaselineDetails key={shown.id} base={base} id={shown.id} onClose={closePane} />
          : loaded ? <ContributionsPane key={shown.seq} comparison={loaded} selection={shown.selection} onClose={closePane} /> : null}
      </DetailsPaneFrame>
    </DetailsPanePortal> : null}
    {canStartCreate && creating && <CreateBaseline base={base} onClose={() => setCreating(false)} onCreated={id => { setCreating(false); setSaved(true); setB(id); void client.invalidateQueries({ queryKey: ["baselines", projectId] }); }} />}
  </>;
}

/**
 * Export ▾ on the Baselines toolbar (ADR-075 §2): read-only exports of the loaded comparison. The customer
 * report opens in a new tab (ADR-055); the Markdown evidence and the resource CSV are unchanged.
 */
function BaselineExportMenu({ comparison }: { comparison: BaselineComparison | undefined }) {
  const reasonId = useId();
  return <span className="project-export-action" title={comparison ? undefined : "Load a comparison of two baselines before exporting."}><AppMenu label="Export" triggerLabel="Export" disabled={!comparison} className="export-menu" triggerClassName="tool-button"
    describedBy={comparison ? undefined : reasonId}
    triggerContent={<><Download size={14} aria-hidden="true" />Export<ChevronDown size={13} aria-hidden="true" /></>}>
    {comparison ? <>
      <MenuLink href={customerReportHref(comparison)} target="_blank" rel="noopener"><span className="app-menu__icon"><ExternalLink size={14} aria-hidden="true" /></span>Open customer report (new tab)</MenuLink>
      <MenuItem onSelect={() => downloadComparisonReport(comparison)}><span className="app-menu__icon"><Download size={14} aria-hidden="true" /></span>Download comparison report (.md)</MenuItem>
      <MenuItem onSelect={() => downloadResourceCsv(comparison)}><span className="app-menu__icon"><Download size={14} aria-hidden="true" /></span>Download resource CSV</MenuItem>
    </> : null}
  </AppMenu>{comparison ? null : <span id={reasonId} className="sr-only">Load a comparison of two baselines before exporting.</span>}</span>;
}

function CreateBaseline({ base, onClose, onCreated }: { base: string; onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState(""); const [version, setVersion] = useState("");
  const preflight = useMutation({ mutationFn: () => post<Preflight>(`${base}/preflight`, {}) });
  const counts = preflight.data ? [
    countLabel(preflight.data.scopeRevisionIds.length, "scope item", "scope items"),
    countLabel(preflight.data.estimateRevisionIds.length, "estimate", "estimates"),
    countLabel(preflight.data.phaseRevisionIds.length, "phase", "phases"),
  ] : [];
  const resumeAfterSave = useWorkspaceSaveCompletion();
  const create = useMutation({ mutationFn: () => post<{ baselineId: string }>(base, { name, versionLabel: version || null, observedSequence: preflight.data!.snapshotSequence }), onSuccess: result => { recordAction("baseline.created",{projectId:base.split("/")[3]}); resumeAfterSave?.(); onCreated(result.baselineId); } });
  useWorkspaceDraft({ dirty: !!(name || version), busy: create.isPending, busyReason: "Creating baseline…", discard: onClose });
  return <Modal actions={<><button className="tool-button" disabled={preflight.isPending || create.isPending} onClick={() => { create.reset(); preflight.mutate(); }}>{preflight.isPending ? "Validating…" : "Validate project"}</button><button className="tool-button" disabled={create.isPending} onClick={onClose}>Cancel</button><button className="tool-button primary-action" disabled={!name.trim() || !preflight.data?.valid || preflight.isPending || create.isPending || create.isError} onClick={() => create.mutate()}>{create.isPending ? "Creating…" : "Confirm creation"}</button></>} title="Create whole-project baseline" onClose={() => { if (!create.isPending) onClose(); }}><div className="baseline-form">
    <p>This saves a locked snapshot of every active work package, estimate and phase. Your working scope stays unchanged.</p>
    <div className="baseline-help-field"><label>Baseline name<RequiredMarker /><input required aria-label="Baseline name" value={name} maxLength={300} onChange={event => setName(event.target.value)} /></label><FieldHelp id="baselineName" /></div>
    <div className="baseline-help-field"><label>Version label (optional)<input aria-label="Version label" value={version} maxLength={100} onChange={event => setVersion(event.target.value)} /></label><FieldHelp id="versionLabel" /></div>

    <ErrorMessage error={preflight.error} /><ErrorMessage error={create.error} />
    <div className="sr-only" role="status" aria-atomic="true">{preflight.data && <>
      {preflight.data.valid ? "Project validation passed." : "Validation found issues that block creating a baseline. Fix the listed issues, then validate again."} {counts.join(", ")}.
    </>}</div>
    {preflight.data && <div><strong>{preflight.data.valid ? <>Ready at <SavedState sequence={preflight.data.snapshotSequence} /></> : "Baseline blocked"}</strong>
      <p>{counts.join(" · ")}</p>
      {preflight.data.issues.length > 0 && <ul>{preflight.data.issues.map((issue, index) => <li key={`${issue.code}/${index}`}>{plainMessage(issue.message)}{issue.subjectId && <details><summary>Technical details</summary><small className="stable-id">Reference {issue.subjectId}</small></details>}</li>)}</ul>}
    </div>}
    <p className="detail-note">Fix any blocking issues before creating the baseline. If you edit the project afterwards, click Validate project again.</p>

  </div></Modal>;
}

/**
 * Baseline details as a viewing activity in the details pane (D-137 / ADR-075 §2; previously a modal): exact
 * membership, stored totals, source context and the pinned revision of every member.
 */
function BaselineDetails({ base, id, onClose }: { base: string; id: string; onClose: () => void }) {
  const detail = useQuery({ queryKey: ["baseline", base, id], queryFn: ({ signal }) => readWorkspace<BaselineSnapshot>(`${base}/${id}`, signal) });
  const snapshot = detail.data;
  // Opening moves focus to the activity heading, as the modal did; closing returns it to the Inspect button.
  const title = snapshot ? <>{snapshot.baseline.name}{snapshot.baseline.versionLabel ? ` · ${snapshot.baseline.versionLabel}` : ""}</> : "Baseline details";
  const { header, fullTitle } = usePaneActivityHeader({ eyebrow: "Baseline details", id: "baseline-details-title", title });
  const sources = [...new Map(snapshot?.changes.filter(change => change.sourceReference).map(change => [change.changeSetId, change]) ?? []).values()];
  return <section className="pane-activity baseline-details" aria-labelledby="baseline-details-title">
    {header}
    <div className="details-pane__scroll pane-activity__body">{fullTitle}
      {detail.isPending ? <p role="status" aria-busy="true">Loading baseline details…</p> : detail.isError ? <><ErrorMessage error={detail.error} /><button type="button" className="tool-button" onClick={() => void detail.refetch()}>Retry</button></> : snapshot && <>
        <p className="baseline-details__meta"><SavedState sequence={snapshot.baseline.snapshotSequence} /> · {phaseResolutionLabel(snapshot.baseline.phaseResolutionMode)} · {snapshot.baseline.actorName}</p>
        <p className="baseline-details__meta">{countLabel(snapshot.baseline.workPackageCount, "work package", "work packages")} · {countLabel(snapshot.baseline.estimateCount, "estimate", "estimates")} · {countLabel(snapshot.baseline.phaseCount, "phase", "phases")}</p>
        <section className="details-section"><h3>Stored totals</h3>
          <table className="detail-table"><tbody>{Object.entries(snapshot.baseline.totals).map(([key, value]) => <tr key={key}><th scope="row">{metricTotalLabel(key)}</th><td className="numeric">{formatHours(value)}</td></tr>)}</tbody></table></section>
        <section className="details-section"><h3>Source / Change Set context</h3>{sources.length ? sources.map(change => <div className="baseline-source" key={change.changeSetId}>{change.code ?? reasonLabel(change.reasonCode)}<small>{plainFieldValue("sourceType", change.sourceType)}</small><details><summary>Technical details</summary><small className="stable-id">{change.sourceReference}</small></details></div>) : <p className="muted">No source reference was recorded.</p>}</section>
        <details className="baseline-membership"><summary>Technical details</summary><p>Exact revision membership</p><div className="detail-table-wrap"><table className="detail-table"><thead><tr><th scope="col">Scope / phase</th><th scope="col">Pinned revisions</th></tr></thead><tbody>
          {snapshot.items.map(item => <tr key={item.id}><td>{item.code} {item.title}</td><td className="stable-id">Scope: {item.revisionId}{item.estimate && <small>Estimate: {item.estimate.revisionId}</small>}</td></tr>)}
          {snapshot.phases.map(phase => <tr key={phase.id}><td>{phase.name}{phase.lifecycleState === "RETIRED" && " (Removed)"}</td><td className="stable-id">{phase.revisionId}</td></tr>)}
        </tbody></table></div></details>
      </>}
    </div>
    <footer className="details-pane__footer dialog-workflow-footer pane-activity__footer"><span className="pane-activity__note">Locked baseline snapshot</span><button type="button" className="tool-button" onClick={onClose}>Close</button></footer>
  </section>;
}
