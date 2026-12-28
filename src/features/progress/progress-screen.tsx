"use client";
import { useQuery } from "@tanstack/react-query";
import { CircleCheck, CircleMinus, Info, RefreshCw, TriangleAlert } from "lucide-react";
import { useRef, useState } from "react";
import {
  PROGRESS_WORDING, progressContractLabels, progressContractTypes, type ProgressContractType, type ProgressResponse,
} from "@/contracts/progress";
import { decimal } from "@/domain/decimal";
import { defaultTimelineResolution } from "@/domain/workspace/timeline-axis";
import { readWorkspace } from "@/features/scope/api";
import { StatePanel } from "@/features/scope/state-panel";
import { MessageBar } from "@/features/shell/message-bar";
import { ViewMessages, ViewStatus } from "@/features/shell/shell-slots";
import { ControlTip } from "@/features/shell/control-tip";
import { useTimelineResolution } from "@/features/timeline/timeline-resolution";
import { formatCalendarDate } from "@/shared/calendar-date";
import { ProgressGantt } from "@/features/progress/progress-gantt";
import { ProgressTrend } from "@/features/progress/progress-trend";
import { BillingPackagesView } from "@/features/progress/progress-billing-packages";
import { WeekActions, WeeklyHoursView, weekSpan, type WeeklyRange } from "@/features/progress/progress-weekly-hours";
import type { WeeklyHoursLevel, WeeklyHoursResponse } from "@/contracts/weekly-hours";
import {
  baselineLabel, completeTile, forecastTile, hoursText, missingNotice, percentText, spentTile, timelineRange, timelineTile, type Flag, type Tile,
} from "@/features/progress/progress-presentation";

type Ready = Extract<ProgressResponse, { status: "READY" }>;
type ContractFilter = ProgressContractType | "ALL";
type View = "plan" | "hours" | "trend" | "billing";

/** The user's calendar date, as in Plan. */
function localToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
function localTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
}

export function FlagText({ flag }: { flag: Flag }) {
  const Icon = flag.tone === "warning" ? TriangleAlert : flag.tone === "success" ? CircleCheck : flag.icon === "minus" ? CircleMinus : null;
  return <span className={`progress-flag progress-flag--${flag.tone}`}>{Icon ? <Icon size={14} aria-hidden="true" /> : null}<span>{flag.text}</span></span>;
}

export function ProgressScreen({ projectId, baselineId, onBaseline, onOpenBaselines, onImportHours, onCloseWeek, onCloseWeekAgain, canEdit, onOpenItem }: {
  projectId: string; baselineId: string | null; onBaseline: (baselineId: string | null) => void; onOpenBaselines: () => void;
  /** Opens the Jira logged-effort import in Scope (Edit mode); absent when the user cannot edit this project. */
  onImportHours?: (opener: HTMLButtonElement) => void;
  /** Opens "Close a week by hand" (D-223, #1042) in Scope (Edit mode); absent when the user cannot edit this project. */
  onCloseWeek?: (opener: HTMLButtonElement) => void;
  onCloseWeekAgain?: (opener: HTMLButtonElement) => void;
  canEdit: boolean; onOpenItem: (id: string) => void;
}) {
  const [contract, setContract] = useState<ContractFilter>("ALL");
  const [view, setView] = useState<View>("plan");
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [range, setRange] = useState<WeeklyRange>({});
  const [level, setLevel] = useState<WeeklyHoursLevel>(2);
  const today = localToday();
  // Hours by week (D-219 / ADR-116): independent of the baseline; also tells the page whether last week is missing.
  const weekly = useQuery<WeeklyHoursResponse>({
    staleTime: 0,
    queryKey: ["weekly-hours", projectId, today, contract, range.from ?? "", range.to ?? "", level],
    placeholderData: (previous, previousQuery) => previousQuery?.queryKey[1] === projectId && previousQuery.queryKey[2] === today ? previous : undefined,
    queryFn: ({ signal }) => {
      const parameters = new URLSearchParams({ today, level: String(level) });
      if (range.from) parameters.set("from", range.from);
      if (range.to) parameters.set("to", range.to);
      if (contract !== "ALL") parameters.set("contract", contract);
      return readWorkspace<WeeklyHoursResponse>(`/api/projects/${projectId}/weekly-hours?${parameters}`, signal);
    },
  });
  // Always re-read on opening: hours spent, completion and baselines change in the other tabs.
  const query = useQuery<ProgressResponse>({
    staleTime: 0,
    queryKey: ["progress", projectId, baselineId ?? "latest", today, contract],
    // While another baseline or filter of the same project loads, keep the current view (and the focused control)
    // mounted instead of swapping in the loading panel; never carry figures over to another project or day.
    placeholderData: (previous, previousQuery) => previousQuery?.queryKey[1] === projectId && previousQuery.queryKey[3] === today ? previous : undefined,
    queryFn: ({ signal }) => {
      const parameters = new URLSearchParams({ today, timeZone: localTimeZone() });
      if (baselineId) parameters.set("baselineId", baselineId);
      if (contract !== "ALL") parameters.set("contract", contract);
      return readWorkspace<ProgressResponse>(`/api/projects/${projectId}/progress?${parameters}`, signal);
    },
  });
  const data = query.data;
  // "Not set" disappears when a baseline has no such work packages: fall back to all work.
  // The Billing packages view reads current work (ADR-118 decision 7), so a type missing from the baseline stays chosen there.
  const unavailable = view !== "billing" && contract !== "ALL" && data?.status === "READY" && !query.isPlaceholderData && data.figures.contractCounts[contract] === 0;
  // Adjusting state while rendering (React's documented pattern), not in an effect.
  if (unavailable) setContract("ALL");
  if (query.isPending) return <div role="status"><StatePanel headingLevel={1} title="Loading progress…" message="Loading the chosen baseline, hours spent and completion." /></div>;
  if (query.isError) {
    return <div role="alert"><StatePanel headingLevel={1} title="Progress could not be loaded" message={query.error.message} retry={() => void query.refetch()}
      action={baselineId ? <button type="button" className="tool-button" onClick={() => onBaseline(null)}>Show the latest baseline</button> : undefined} /></div>;
  }
  if (data!.status === "NO_BASELINE") {
    return <div className="progress-workspace">
      <h1 className="sr-only">Progress</h1>
      <ViewStatus>No baseline</ViewStatus>
      <StatePanel title="No baseline yet" message="Progress compares recorded work against a saved baseline. Create a baseline on the Baselines tab, then come back here."
        action={<button type="button" className="tool-button" onClick={onOpenBaselines}>Go to Baselines</button>} />
    </div>;
  }
  const ready = data as Ready;
  const switching = query.isPlaceholderData;
  const chosen = baselineId ?? ready.baselines[0]!.id;
  return <ReadyView projectId={projectId} data={ready} chosen={switching ? chosen : ready.baseline.id} switching={switching} refreshing={query.isFetching}
    refresh={() => { void query.refetch(); void weekly.refetch(); }} onBaseline={onBaseline} contract={contract} onContract={setContract} view={view} onView={setView}
    open={open} onOpen={setOpen} weekly={weekly.data} weeklyLoading={weekly.isFetching} onRange={setRange} level={level} onLevel={setLevel}
    onImportHours={onImportHours} onCloseWeek={onCloseWeek} onCloseWeekAgain={onCloseWeekAgain}
    selectionKey={`${contract}/${range.from ?? ""}/${range.to ?? ""}/${level}`} canEdit={canEdit} onOpenItem={onOpenItem} />;
}

function TileView({ label, tile }: { label: string; tile: Tile }) {
  return <div className="progress-tile">
    <dt>{label}</dt>
    <dd className="progress-tile__value">{tile.value ?? <span aria-label="None">–</span>}{tile.detail ? <>{" "}<small title={tile.detailTitle}>{tile.detail}{tile.detailTitle ? <span className="sr-only">. {tile.detailTitle}</span> : null}</small></> : null}</dd>
    <dd className="progress-tile__flag"><FlagText flag={tile.flag} /></dd>
  </div>;
}

function ReadyView({ projectId, data, chosen, switching, refreshing, refresh, onBaseline, contract, onContract, view, onView, open, onOpen,
  weekly, weeklyLoading, onRange, level, onLevel, onImportHours, onCloseWeek, onCloseWeekAgain, selectionKey, canEdit, onOpenItem }: {
  projectId: string; data: Ready; chosen: string; switching: boolean; refreshing: boolean; refresh: () => void; onBaseline: (baselineId: string | null) => void;
  contract: ContractFilter; onContract: (contract: ContractFilter) => void; view: View; onView: (view: View) => void;
  open: ReadonlySet<string>; onOpen: (open: ReadonlySet<string>) => void;
  weekly: WeeklyHoursResponse | undefined; weeklyLoading: boolean; onRange: (range: WeeklyRange) => void;
  level: WeeklyHoursLevel; onLevel: (level: WeeklyHoursLevel) => void; onImportHours?: (opener: HTMLButtonElement) => void;
  onCloseWeek?: (opener: HTMLButtonElement) => void;
  onCloseWeekAgain?: (opener: HTMLButtonElement) => void;
  selectionKey: string; canEdit: boolean; onOpenItem: (id: string) => void;
}) {
  const { figures, baseline } = data;
  const { totals, statusDate } = figures;
  const baselineRef = useRef<HTMLSelectElement>(null);
  const range = timelineRange(figures.phases);
  const [preferredResolution, setResolution] = useTimelineResolution(projectId);
  const resolution = preferredResolution ?? defaultTimelineResolution(range);
  const notScheduled = figures.phases.filter(phase => !phase.scheduled).length;
  const hoursEmpty = view === "hours" && weekly?.hasImports === false;
  const missing = figures.nothingRecorded ? null : missingNotice(totals);
  const loadingChoice = switching ? data.baselines.find(choice => choice.id === chosen) : undefined;
  const counts = figures.contractCounts;
  const filters: ContractFilter[] = ["ALL", ...progressContractTypes.filter(type => type !== "NOT_SET" || counts.NOT_SET > 0 || contract === "NOT_SET")];
  const allCount = progressContractTypes.reduce((sum, type) => sum + counts[type], 0);
  const spentOutside = figures.withoutPlanned.reduce((sum, item) => item.actualHours === null ? sum : sum.plus(item.actualHours), decimal("0")).toFixed();
  // Shared workspace frame (Plan row of ADR-075 §2) laid out per ADR-115: toolbar, notes, four tiles, one card with
  // the Plan and Trend views, collapsed lists at the bottom. Read-only: nothing here writes.
  return <div className="progress-workspace" aria-busy={switching || undefined}>
    <ViewMessages>
      {data.baselineIncludesRemovedPhases && <MessageBar tone="info" role="note">
        Totals include phases that were removed after this baseline was saved. The trend uses the phases that had dates in the baseline.
      </MessageBar>}
    </ViewMessages>
    <ViewStatus><span title={`Saved ${baseline.createdAt}`}>{baselineLabel(baseline)}</span> · {figures.phases.length} phase{figures.phases.length === 1 ? "" : "s"} · {notScheduled} not scheduled · status date {formatCalendarDate(statusDate)}</ViewStatus>
    <h1 className="sr-only">Progress</h1>

    <div className="progress-card progress-toolbar" data-region="toolbar">
      <div className="progress-baseline">
        <label htmlFor="progress-baseline">Baseline</label>
        <select ref={baselineRef} id="progress-baseline" value={chosen} onChange={event => onBaseline(event.target.value === data.baselines[0]?.id ? null : event.target.value)}>
          {data.baselines.map((choice, index) => <option key={choice.id} value={choice.id} title={`Saved ${choice.createdAt}`}>{baselineLabel(choice)}{index === 0 ? " · latest" : ""}</option>)}
        </select>
      </div>
      <span className="progress-divider" aria-hidden="true" />
      <span className="progress-toolbar__label" id="progress-contract-label">Show</span>
      <div className="review-modes progress-modes" role="group" aria-labelledby="progress-contract-label">
        {filters.map(type => <button key={type} type="button" aria-pressed={contract === type} onClick={() => onContract(type)}>
          {type === "ALL" ? PROGRESS_WORDING.allWork : progressContractLabels[type]} <span className="progress-count">{type === "ALL" ? allCount : counts[type]}</span>
        </button>)}
      </div>
      <span className="progress-toolbar__loading" role="status">{loadingChoice ? `Loading ${baselineLabel(loadingChoice)}… The figures below still show ${baselineLabel(baseline)}.` : switching ? "Loading…" : ""}</span>
      {/* The status date and Refresh wrap together, never Refresh alone. */}
      <span className="progress-toolbar__end">
        <span className="progress-status-date" data-testid="progress-status-date">
          <span>Status date</span><strong>{formatCalendarDate(statusDate)}</strong><span>· end of last week</span>
        </span>
        {/* aria-disabled, not disabled, while refreshing: a disabled button would drop keyboard focus to the page. */}
        <button type="button" className="tool-button icon-button has-tip" aria-label="Refresh progress" aria-disabled={refreshing}
          onClick={() => { if (!refreshing) refresh(); }}><RefreshCw size={15} className={refreshing ? "spin" : ""} aria-hidden="true" /><ControlTip align="end" text="Refresh progress" /></button>
      </span>
    </div>

    {weekly?.missingLastWeek && !hoursEmpty ? <p className="progress-note" role="note" data-testid="progress-weekly-missing"><TriangleAlert size={14} aria-hidden="true" /><span>
      <strong>Hours for week {weekly.lastWeek.label.replace(/^W0?/, "")} ({weekSpan(weekly.lastWeek.weekStart)}) are not imported yet</strong> (due Tuesday {formatCalendarDate(weekly.lastWeek.dueDate)}). Hours by week and its export are blocked for that week.</span>
      <WeekActions week={weekly.lastWeek.label} onImportHours={onImportHours} onCloseWeek={onCloseWeek} /></p> : null}
    {figures.nothingRecorded && !hoursEmpty ? <p className="progress-note" role="note"><Info size={14} aria-hidden="true" /><span><strong>Nothing recorded yet.</strong> Switch to Editing in Scope and enter Actual effort and Completion on your work packages, or import logged hours from a Jira file.</span></p>
      : missing ? <p className="progress-note" role="note"><TriangleAlert size={14} aria-hidden="true" /><span>{missing}</span></p> : null}

    <dl className="progress-card progress-tiles" aria-label="Progress summary">
      <TileView label="Complete" tile={completeTile(totals, statusDate)} />
      <TileView label="Hours spent" tile={spentTile(totals)} />
      <TileView label="Forecast at finish" tile={forecastTile(totals)} />
      <TileView label="Timeline" tile={timelineTile(totals)} />
    </dl>

    <section className="progress-card progress-view" aria-label={viewLabels[view]}>
      {view === "plan"
        ? <ProgressGantt figures={figures} viewSwitch={<ViewSwitch view={view} onView={onView} />} resolution={resolution} onResolution={setResolution}
          open={open} onOpen={onOpen} />
        : view === "hours"
          ? <WeeklyHoursView data={weekly} loading={weeklyLoading} viewSwitch={<ViewSwitch view={view} onView={onView} />} contract={contract}
            onRange={onRange} level={level} onLevel={onLevel} projectCode={data.project.code} onImportHours={onImportHours}
            onCloseWeek={onCloseWeek} onCloseWeekAgain={onCloseWeekAgain}
            billing={switching ? undefined : data.billingPackages} billingLoading={switching}
            selectionKey={selectionKey} canEdit={canEdit} onOpenItem={onOpenItem} />
          : view === "billing"
            ? <BillingPackagesView data={data.billingPackages} viewSwitch={<ViewSwitch view={view} onView={onView} />} />
            : <ProgressTrend figures={figures} viewSwitch={<ViewSwitch view={view} onView={onView} />} resolution={resolution} />}
    </section>

    <div className="progress-card progress-footer">
      {figures.withoutPlanned.length ? <details className="progress-details" data-testid="progress-without-planned">
        <summary>{figures.withoutPlanned.length} work package{figures.withoutPlanned.length === 1 ? "" : "s"} without planned hours in this baseline ({hoursText(spentOutside)} h spent, not in the figures above)</summary>
        <div className="progress-table-scroll" role="region" aria-label={`${PROGRESS_WORDING.withoutPlannedHeading}, scroll horizontally`} tabIndex={0}>
          <table className="detail-table progress-plain-table"><caption className="sr-only">{PROGRESS_WORDING.withoutPlannedHeading}</caption>
            <thead><tr><th scope="col">Work package</th><th scope="col">Reason</th><th scope="col">Spent h</th><th scope="col">Complete</th></tr></thead>
            <tbody>{figures.withoutPlanned.map(item => <tr key={item.scopeItemId}>
              <th scope="row">{item.code ? <span className="progress-code">{item.code}</span> : null}{item.title}{item.lifecycleState === "RETIRED" ? <small> · Retired</small> : null}</th>
              <td>{PROGRESS_WORDING.withoutPlannedReason[item.reason]}</td>
              <td className="numeric">{item.actualHours === null ? "Not recorded" : hoursText(item.actualHours)}</td>
              <td className="numeric">{item.completionPercent === null ? "Not recorded" : percentText(item.completionPercent)}</td>
            </tr>)}</tbody></table></div>
      </details> : null}
      <details className="progress-details">
        <summary>How these figures are calculated</summary>
        <ul>
          <li><strong>Planned hours</strong> and phase dates come from the chosen baseline. <strong>Hours spent</strong> and <strong>Complete</strong> come from what is recorded on each work package (Actual effort and Completion in Scope). Status and “planned by” are judged at the <strong>status date</strong>, the end of last week, because hours are reported one week behind.</li>
          <li><strong>Complete</strong> uses the Completion entered on a work package. Where none is entered, it is calculated as hours spent ÷ planned hours, up to 100 %, and marked <strong>calc.</strong>; nothing calculated is saved. A work package that has used all its planned hours reads 100 % until you enter its completion. <strong>Behind</strong> and <strong>On track</strong> are shown on phases and level 1 rows only; deeper rows show “–” instead.</li>
          <li>A work package’s hours and completion are spread over its phases in the same ratio as its planned hours. If its phase allocations add up to less than its expected hours, only the matching share of its hours spent is counted.</li>
          <li><strong>Forecast at finish</strong> is hours spent + remaining effort over all current work packages, also those added after the baseline, so it equals the total of the Billing packages view; “vs. plan” compares it with the baseline’s planned hours. A current work package’s <strong>remaining effort</strong> is its planned hours (the expected effort of its current estimate) minus its hours spent, or planned hours × (100% − Complete) when completion is recorded; it is never below 0, and retired work has none. Remaining effort uses the current work packages, whatever baseline is chosen. The Spent and Completed lines are only as up to date as your recorded entries.</li>
          <li><strong>Billing packages</strong> add up current work by the billing package it is assigned to, or inherits from the nearest assigned group above it. Work with none is listed as Unassigned work.</li>
          <li><strong>Hours by week</strong> come from the weekly import. Each import is confirmed for one week; that week’s hours are the difference from the import before. The first import is the opening balance. Late bookings and corrections appear in the week they are imported; a figure marked * includes a correction: a work package’s total was lower than at the import before.</li>
          <li>Hours spent and completion never change estimates or calculations.</li>
        </ul>
      </details>
    </div>
  </div>;
}

const viewLabels: Record<View, string> = { plan: "Plan", hours: "Hours by week", trend: "Trend", billing: "Billing packages" };

function ViewSwitch({ view, onView }: { view: View; onView: (view: View) => void }) {
  return <div className="review-modes progress-modes" role="group" aria-label="View">
    {(["plan", "hours", "trend", "billing"] as const).map(key =>
      <button key={key} type="button" aria-pressed={view === key} onClick={() => onView(key)}>{viewLabels[key]}</button>)}
  </div>;
}
