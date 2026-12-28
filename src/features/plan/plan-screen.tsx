"use client";
import { formatCalendarDate } from "@/shared/calendar-date";
import { significantDecimal } from "@/shared/decimal-text";
import { countLabel } from "@/shared/display-text";

import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, CalendarDays, RefreshCw } from "lucide-react";
import type { CSSProperties } from "react";
import type { ProjectPlan } from "@/contracts/project-plan";
import { buildProjectPlan } from "@/domain/workspace/project-plan";
import { spacedTimelineLabels } from "@/domain/workspace/timeline-axis";
import { formatPhaseWorkingDays } from "@/features/editing/phase-duration";
import { readWorkspace } from "@/features/scope/api";
import { StatePanel } from "@/features/scope/state-panel";
import { MessageBar } from "@/features/shell/message-bar";
import { ViewMessages, ViewStatus } from "@/features/shell/shell-slots";
import { TimelineResolutionSelect, useTimelineResolution } from "@/features/timeline/timeline-resolution";

/** The user's calendar date; the domain module then works in whole UTC days. */
function localToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** "Starts in 3 days" / "Finished 12 days ago": today before the plan's start or after its finish (#767). */
export function todayOffsetText(offset: NonNullable<ReturnType<typeof buildProjectPlan>["todayOffset"]>): string {
  const days = countLabel(offset.days, "day", "days");
  return offset.relation === "starts-in" ? `Starts in ${days}` : `Finished ${days} ago`;
}

/**
 * The Plan view. `onSetPhaseDates` (absent for people who cannot edit) opens the phase list in Scope in Editing, the
 * next step from "No scheduled phases" and the Not scheduled list (#767).
 */
export function PlanScreen({ projectId, onSetPhaseDates }: { projectId: string; onSetPhaseDates?: (opener: HTMLButtonElement) => void }) {
  const [preferredResolution, setResolution] = useTimelineResolution(projectId);
  const query = useQuery({ queryKey: ["plan", projectId],
    queryFn: ({ signal }) => readWorkspace<ProjectPlan>(`/api/projects/${projectId}/plan`, signal) });
  if (query.isPending) return <div role="status"><StatePanel headingLevel={1} title="Loading phase plan…" message="Loading saved phase dates." /></div>;
  if (query.isError) return <div role="alert"><StatePanel headingLevel={1} title="Plan could not be loaded" message={query.error.message} retry={() => void query.refetch()} /></div>;
  const today = localToday();
  const plan = buildProjectPlan(query.data.phases, today, preferredResolution);
  const setDates = () => onSetPhaseDates ? <button type="button" className="tool-button" data-launcher="phases" onClick={event => onSetPhaseDates(event.currentTarget)}><CalendarDays size={14} aria-hidden="true" />Set phase dates</button> : null;
  const axisWidth = Math.max(620, plan.ticks.length * (plan.resolution === "weeks" ? 104 : 88));
  const axisLabels = spacedTimelineLabels(plan.ticks, axisWidth);
  const notScheduled = plan.rows.filter(row => row.missing.length > 0);
  const refreshing = query.isFetching;
  // Shared workspace frame (D-137 / ADR-075 §2, Plan row): sr-only h1, info bar in the message stack,
  // slim summary bar, then one card with the timeline toolbar and the timeline. No details pane.
  return <div className="plan-workspace">
    <h1 className="sr-only">Plan</h1>
    <ViewMessages><MessageBar tone="info" role="note">Shows saved phase dates only. Dependencies and automatic scheduling are not calculated.</MessageBar></ViewMessages>
    <ViewStatus>{countLabel(plan.rows.length, "phase", "phases")} · {notScheduled.length} not scheduled</ViewStatus>
    <dl className="summary-bar plan-summary" aria-label="Project plan summary">
      <div className="summary-tile"><dt>Start</dt><dd>{plan.startDate ? formatCalendarDate(plan.startDate) : <span className="plan-summary__empty">Not scheduled</span>}</dd></div>
      <div className="summary-tile"><dt>Finish</dt><dd>{plan.finishDate ? formatCalendarDate(plan.finishDate) : <span className="plan-summary__empty">Not scheduled</span>}</dd></div>
      <div className="summary-tile"><dt>Length</dt><dd>{plan.calendarDays === null ? <span className="plan-summary__empty">Not scheduled</span>
        : <>{plan.calendarDays}<small> {plan.calendarDays === 1 ? "calendar day" : "calendar days"}, ~{significantDecimal((plan.calendarDays / 7).toFixed(1))} {plan.calendarDays === 7 ? "week" : "weeks"}</small></>}</dd></div>
      <div className="summary-tile"><dt>Scheduled</dt><dd>{plan.scheduledCount}<small> of {plan.rows.length}</small></dd></div>
      {plan.todayOffset ? <div className="summary-tile" data-testid="plan-today-offset"><dt>Today</dt><dd>{todayOffsetText(plan.todayOffset)}<small> · {formatCalendarDate(today)}</small></dd></div> : null}
    </dl>
    <div className="plan-card">
      <div className="grid-toolbar" data-region="toolbar">
        <span className="plan-card__title">Phase timeline</span>
        <div className="grid-toolbar__end">
          <TimelineResolutionSelect value={plan.resolution} onChange={setResolution} />
          {/* aria-disabled, not disabled, while refreshing: a disabled button would drop keyboard focus to the page. */}
          <button type="button" className="tool-button icon-button" aria-label="Refresh plan" title="Refresh plan" aria-disabled={refreshing}
            onClick={() => { if (!refreshing) void query.refetch(); }}><RefreshCw size={15} className={refreshing ? "spin" : ""} aria-hidden="true" /></button>
        </div>
      </div>
      {/* The F6 "grid" stop of the shell region cycle (ADR-075 §3.3) is the timeline. */}
      <div className="plan-card__body" data-region="grid">{!plan.rows.length ? <StatePanel title="No phases yet" message="No phases yet. Add them with Phases in the Scope toolbar while Editing." />
        : plan.range ? <div className="plan-chart-scroll" role="region" aria-label={`Phase timeline, scroll horizontally to see all ${plan.resolution}`} tabIndex={0}>
        <div className="plan-chart" style={{ "--plan-axis-width": `${axisWidth}px` } as CSSProperties}>
          <div className="plan-chart-heading">Phase <small>Heavy brackets mark parent phases</small></div>
          <div className="plan-grid-lines" aria-hidden="true">
            {plan.ticks.map(tick => <span key={tick.startDay} style={{ left: `${tick.at * 100}%` }} />)}
          </div>
          <div className="plan-axis">
            {axisLabels.map(tick => <span key={tick.startDay} className="plan-tick" style={{ left: `${tick.at * 100}%` }}>{tick.label}</span>)}
            {plan.todayPosition !== null && <span className="plan-today-label" style={{ left: `min(${plan.todayPosition * 100}%, calc(100% - 48px))` }}>Today</span>}
            {/* Today outside the shown periods: pinned to the nearer edge with an arrow toward it (#767). */}
            {plan.todayEdge === "start" && <span className="plan-today-label plan-today-label--edge plan-today-label--start" data-testid="plan-today-edge"><ArrowLeft size={12} aria-hidden="true" />Today · {formatCalendarDate(today)}<span className="sr-only">, before the shown {plan.resolution}</span></span>}
            {plan.todayEdge === "end" && <span className="plan-today-label plan-today-label--edge plan-today-label--end" data-testid="plan-today-edge">Today · {formatCalendarDate(today)}<span className="sr-only">, after the shown {plan.resolution}</span><ArrowRight size={12} aria-hidden="true" /></span>}</div>
          {plan.rows.map(row => <div className={`plan-chart-row${row.isParent ? " is-parent" : ""}`} key={row.phase.id}>
            <div className="plan-phase-label" style={{ paddingLeft: 12 + row.depth * 18 }}>{row.phase.code && <span>{row.phase.code} · </span>}{row.phase.name}{row.isParent && <small>Parent phase</small>}</div>
            <div className="plan-track">
              {row.bar && row.phase.startDate && row.phase.finishDate ? <div className={`plan-bar${row.isParent ? " plan-bar-parent" : ""}`} data-testid="plan-bar"
                style={{ left: `${row.bar.offset * 100}%`, width: `${row.bar.width * 100}%` }}
                title={`${row.phase.code ?? ""} ${row.phase.name}: ${formatCalendarDate(row.phase.startDate)} to ${formatCalendarDate(row.phase.finishDate)} (${countLabel(row.calendarDays!, "calendar day", "calendar days")})`}>
                <span>{formatCalendarDate(row.phase.startDate)} → {formatCalendarDate(row.phase.finishDate)}</span></div> : <span className="plan-track-empty">Not scheduled</span>}
              {plan.todayPosition !== null && <span className="plan-today-line" aria-hidden="true" style={{ left: `${plan.todayPosition * 100}%` }} />}
            </div>
          </div>)}
        </div>
      </div> : <StatePanel title="No scheduled phases" message="Add both a start date and an end date to each phase so it appears on the timeline." action={setDates()} />}</div>
    </div>
    {plan.rows.length ? <>
      <section className="plan-unscheduled" aria-labelledby="plan-unscheduled-heading"><h2 id="plan-unscheduled-heading">Not scheduled ({notScheduled.length})</h2>
        {notScheduled.length ? <><ul>{notScheduled.map(({ phase, missing }) => <li key={phase.id}><strong>{phase.code ? `${phase.code} · ` : ""}{phase.name}</strong> — Missing {missing.join(" and ")}</li>)}</ul>
          {plan.range ? <div className="plan-unscheduled__action">{setDates()}</div> : null}</> : <p>Every phase has a start date and an end date.</p>}
      </section>
      <details className="plan-records"><summary>Recorded phase dates and durations</summary>
        <div className="plan-table-scroll" role="region" aria-label="Recorded phase table, scroll horizontally" tabIndex={0}>
          <table className="detail-table"><caption>Recorded phase plan · calendar days are inclusive</caption><thead><tr><th scope="col">Phase</th><th scope="col">Start date</th><th scope="col">End date</th><th scope="col">Calendar days</th><th scope="col">Phase duration</th><th scope="col">Calendar name</th></tr></thead>
            <tbody>{plan.rows.map(({ phase, depth, isParent, calendarDays }) => <tr key={phase.id}>
              <th scope="row" style={{ paddingLeft: 8 + depth * 18 }}>{phase.code ? `${phase.code} · ` : ""}{phase.name}{isParent && <small>Parent phase</small>}</th>
              <td>{phase.startDate ?? "Missing start date"}</td><td>{phase.finishDate ?? "Missing end date"}</td><td>{calendarDays ?? "Not scheduled"}</td>
              <td>{formatPhaseWorkingDays(phase.startDate, phase.finishDate)}</td><td>{phase.calendarName ?? "Not recorded"}</td>
            </tr>)}</tbody></table>
        </div>
      </details>
    </> : null}
  </div>;
}
